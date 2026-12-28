import { test, expect, type Browser, type APIResponse } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Seria głosowań i wybory w turach (rozdz. 15): kolejność, brak automatycznego przejścia do
 * następnego głosowania, dogrywka przy remisie, kolejna tura tylko przygotowana, koniec po obsadzeniu.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/vote-series.spec.ts
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP_EMAIL = `vs-op-${RUN}@test.local`;
const P_EMAILS = [1, 2, 3].map((i) => `vs-p${i}-${RUN}@test.local`);
const MID = `vs${RUN}`.slice(0, 16);
let itemId = "";

test.describe.configure({ mode: "serial" });
test.use({ launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH, args: ["--no-sandbox"] } : {} });

async function login(browser: Browser, email: string, password: string) {
  const ctx = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000" });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  const req = async (method: string, url: string, data?: unknown) => {
    const r: APIResponse = await ctx.request.fetch(url, { method, data, failOnStatusCode: false });
    const text = await r.text();
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* tekst */ }
    return { status: r.status(), text, json };
  };
  return { ctx, req };
}

test.beforeAll(async () => {
  await prisma.user.create({ data: { email: OP_EMAIL, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Serii", role: "OPERATOR" } });
  await prisma.meeting.create({ data: { id: MID, number: `S/${RUN}`, name: "Posiedzenie z wyborami", scheduledAt: new Date(Date.now() + 3600_000), status: "PREPARED" } });
  for (const [i, email] of P_EMAILS.entries()) {
    const p = await prisma.user.create({ data: { email, passwordHash: await bcrypt.hash("radny12345", 10), firstName: `Radny${i + 1}`, lastName: "Serii", role: "PARTICIPANT" } });
    await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: p.id, hasVotingRight: true } });
  }
  itemId = (await prisma.agendaItem.create({ data: { meetingId: MID, order: 1, number: "1", title: "Wybory" } })).id;
});

test.afterAll(async () => {
  await prisma.meeting.deleteMany({ where: { id: MID } });
  await prisma.user.deleteMany({ where: { email: { in: [OP_EMAIL, ...P_EMAILS] } } });
  await prisma.$disconnect();
});

test("seria: kolejność, bez automatycznego otwarcia następnego; wybory z dogrywką", async ({ browser }) => {
  const op = await login(browser, OP_EMAIL, "operator12345");
  const radni = await Promise.all(P_EMAILS.map((e) => login(browser, e, "radny12345")));
  const std = async (title: string) => (await op.req("POST", `/api/meetings/${MID}/votes`, { title, type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", agendaItemId: itemId })).json.voteId as string;

  expect((await op.req("POST", `/api/meetings/${MID}/open`)).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status: "PRESENT", allEligible: true })).status).toBe(200);
  expect((await op.req("POST", `/api/agenda/${itemId}/start`)).status).toBe(200);

  // Seria dwóch głosowań, kolejność zmieniona przed rozpoczęciem.
  const v1 = await std("Poprawka 1"), v2 = await std("Poprawka 2");
  const created = await op.req("POST", `/api/meetings/${MID}/vote-series`, { title: "Poprawki", voteIds: [v1, v2] });
  expect(created.status, created.text).toBe(200);
  const sid = created.json.seriesId;
  expect((await op.req("POST", `/api/meetings/${MID}/vote-series`, { title: "Druga", voteIds: [v1] })).status).toBe(409);
  expect((await op.req("PATCH", `/api/vote-series/${sid}`, { voteIds: [v2, v1] })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${v2}/open`)).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${v2}/close`)).status).toBe(200);
  // Zamknięcie nie otwiera następnego głosowania serii.
  expect((await prisma.vote.findUniqueOrThrow({ where: { id: v1 } })).status).toBe("READY");
  // Przeprowadzone głosowanie zostaje w serii na swoim miejscu.
  expect((await op.req("PATCH", `/api/vote-series/${sid}`, { voteIds: [v1] })).status).toBe(409);
  expect((await op.req("PATCH", `/api/vote-series/${sid}`, { voteIds: [v1, v2] })).status).toBe(409);
  let s = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  expect(s.votes.filter((v: { seriesId: string }) => v.seriesId === sid).sort((a: { seriesPos: number }, b: { seriesPos: number }) => a.seriesPos - b.seriesPos).map((v: { id: string }) => v.id)).toEqual([v2, v1]);
  expect((await op.req("DELETE", `/api/vote-series/${sid}`)).status).toBe(200);
  expect((await prisma.vote.findUniqueOrThrow({ where: { id: v1 } })).seriesId).toBeNull();
  expect((await op.req("DELETE", `/api/votes/${v1}`)).status).toBe(200);

  // Wybory na 1 miejsce, większość zwykła. Tura 1: A 1, B 1, C 0 -> remis, dogrywka A/B.
  const list = await op.req("POST", `/api/meetings/${MID}/votes`, { title: "Wybór przewodniczącego - tura 1", type: "LIST", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", agendaItemId: itemId, minSelections: 1, maxSelections: 1, options: [{ label: "Adamska Anna" }, { label: "Bielski Jan" }, { label: "Cichy Piotr" }], openImmediately: true });
  expect(list.status, list.text).toBe(200);
  const r1 = await prisma.vote.findUniqueOrThrow({ where: { id: list.json.voteId }, include: { options: { orderBy: { order: "asc" } } } });
  const opt = (v: typeof r1, label: string) => v.options.find((o) => o.label === label)!.id;
  expect((await radni[0].req("POST", `/api/votes/${r1.id}/cast`, { selectedOptionIds: [opt(r1, "Adamska Anna")] })).status).toBe(200);
  expect((await radni[1].req("POST", `/api/votes/${r1.id}/cast`, { selectedOptionIds: [opt(r1, "Bielski Jan")] })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${r1.id}/close`)).status).toBe(200);

  const el = await op.req("POST", `/api/meetings/${MID}/vote-series`, { title: "Wybór przewodniczącego", kind: "ELECTION", seats: 1, voteIds: [r1.id] });
  expect(el.status, el.text).toBe(200);
  const eid = el.json.seriesId;
  let st = (await op.req("GET", `/api/vote-series/${eid}`)).json.election;
  expect(st.proposal).toMatchObject({ kind: "RUNOFF", candidates: ["Adamska Anna", "Bielski Jan"], maxSelections: 1 });
  expect(st.remainingSeats).toBe(1);

  // Kandydat już wybrany albo zbyt wiele wskazań - odmowa; dogrywka tylko przygotowana.
  expect((await op.req("POST", `/api/vote-series/${eid}/next-round`, { title: "Dogrywka", candidates: ["Adamska Anna"], maxSelections: 2 })).status).toBe(400);
  const runoff = await op.req("POST", `/api/vote-series/${eid}/next-round`, { title: "Wybór przewodniczącego - dogrywka", candidates: st.proposal.candidates, maxSelections: 1 });
  expect(runoff.status, runoff.text).toBe(200);
  const r2 = await prisma.vote.findUniqueOrThrow({ where: { id: runoff.json.voteId }, include: { options: true } });
  expect([r2.status, r2.roundKind, r2.seriesPos, r2.type]).toEqual(["READY", "RUNOFF", 2, "LIST"]);
  expect(r2.options.map((o) => o.label).sort()).toEqual(["Adamska Anna", "Bielski Jan"]);
  expect((await op.req("POST", `/api/vote-series/${eid}/next-round`, { title: "x", candidates: ["Bielski Jan"], maxSelections: 1 })).status).toBe(409);

  expect((await op.req("POST", `/api/votes/${r2.id}/open`)).status).toBe(200);
  for (const r of radni.slice(0, 2)) expect((await r.req("POST", `/api/votes/${r2.id}/cast`, { selectedOptionIds: [opt(r2, "Adamska Anna")] })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${r2.id}/close`)).status).toBe(200);
  st = (await op.req("GET", `/api/vote-series/${eid}`)).json.election;
  expect(st.elected).toEqual(["Adamska Anna"]);
  expect(st.proposal.kind).toBe("DONE");
  expect((await op.req("POST", `/api/vote-series/${eid}/next-round`, { title: "x", candidates: ["Bielski Jan"], maxSelections: 1 })).status).toBe(409);

  s = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  expect(s.voteSeries.find((x: { id: string }) => x.id === eid).election.elected).toEqual(["Adamska Anna"]);
});

test("ankieta: własne odpowiedzi bez rozstrzygnięcia, poza wyborami", async ({ browser }) => {
  const op = await login(browser, OP_EMAIL, "operator12345");
  const radny = await login(browser, P_EMAILS[0], "radny12345");
  const poll = await op.req("POST", `/api/meetings/${MID}/votes`, { title: "Termin kolejnej sesji", type: "LIST", visibility: "OPEN", majorityKind: "ABSOLUTE", majorityBase: "OF_VOTERS", agendaItemId: itemId, pollMode: true, minSelections: 1, maxSelections: 1, options: [{ label: "wtorek" }, { label: "czwartek" }], openImmediately: true });
  expect(poll.status, poll.text).toBe(200);
  const v = await prisma.vote.findUniqueOrThrow({ where: { id: poll.json.voteId }, include: { options: true } });
  expect(v.pollMode).toBe(true);
  expect((await radny.req("POST", `/api/votes/${v.id}/cast`, { selectedOptionIds: [v.options.find((o) => o.label === "czwartek")!.id] })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${v.id}/close`)).status).toBe(200);
  const closed = await prisma.vote.findUniqueOrThrow({ where: { id: v.id }, include: { options: true } });
  expect(closed.resultPassed).toBeNull();
  expect(closed.options.find((o) => o.label === "czwartek")!.resultCount).toBe(1);
  // Raport: liczba wskazań, bez progu większości.
  const rep = await op.req("GET", `/api/meetings/${MID}/report-data?vote=${v.id}`);
  expect(rep.status).toBe(200);
  expect(rep.json.reports[0].isPoll).toBe(true);
  expect(rep.json.reports[0].majorityPart ?? null).toBeNull();
  expect(rep.json.reports[0].againstAllCount ?? null).toBeNull();
  // Ankieta nie jest turą wyborów.
  expect((await op.req("POST", `/api/meetings/${MID}/vote-series`, { title: "x", kind: "ELECTION", seats: 1, voteIds: [v.id] })).status).toBe(400);
  // Poza listą ankiety nie ma.
  const std = await op.req("POST", `/api/meetings/${MID}/votes`, { title: "Zwykłe", type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", agendaItemId: itemId, pollMode: true });
  expect((await prisma.vote.findUniqueOrThrow({ where: { id: std.json.voteId } })).pollMode).toBe(false);
});
