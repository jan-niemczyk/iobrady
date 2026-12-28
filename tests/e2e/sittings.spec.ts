import { test, expect, type Browser, type APIResponse } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Posiedzenie w kilku częściach (rozdz. 5): odroczenie, blokady między częściami, wznowienie,
 * obecność liczona osobno w każdej części, ciągła numeracja głosowań, raporty części, kalendarz.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/sittings.spec.ts
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP_EMAIL = `sit-op-${RUN}@test.local`;
const P_EMAIL = `sit-p-${RUN}@test.local`;
const MID = `sit${RUN}`.slice(0, 16);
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
  await prisma.user.create({ data: { email: OP_EMAIL, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Części", role: "OPERATOR" } });
  const p = await prisma.user.create({ data: { email: P_EMAIL, passwordHash: await bcrypt.hash("radny12345", 10), firstName: "Radny", lastName: "Części", role: "PARTICIPANT" } });
  await prisma.meeting.create({ data: { id: MID, number: `C/${RUN}`, name: "Posiedzenie w częściach", scheduledAt: new Date(Date.now() + 3600_000), status: "PREPARED", location: "Sala A" } });
  await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: p.id, hasVotingRight: true } });
  itemId = (await prisma.agendaItem.create({ data: { meetingId: MID, order: 1, number: "1", title: "Sprawy różne" } })).id;
});

test.afterAll(async () => {
  await prisma.meeting.deleteMany({ where: { id: MID } });
  await prisma.user.deleteMany({ where: { email: { in: [OP_EMAIL, P_EMAIL] } } });
  await prisma.$disconnect();
});

test("odroczenie, blokady między częściami, wznowienie, obecność i raporty części", async ({ browser }) => {
  const op = await login(browser, OP_EMAIL, "operator12345");
  const radny = await login(browser, P_EMAIL, "radny12345");
  const vote = async (title: string) => op.req("POST", `/api/meetings/${MID}/votes`, { title, type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", agendaItemId: itemId, openImmediately: true });

  expect((await op.req("POST", `/api/meetings/${MID}/open`)).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status: "PRESENT", allEligible: true })).status).toBe(200);
  expect((await op.req("POST", `/api/agenda/${itemId}/start`)).status).toBe(200);
  const v1 = await vote("Głosowanie w części 1");
  expect(v1.status, v1.text).toBe(200);
  expect((await radny.req("POST", `/api/votes/${v1.json.voteId}/cast`, { choice: "YES" })).status).toBe(200);
  // W trakcie głosowania nie odraczamy.
  expect((await op.req("POST", `/api/meetings/${MID}/adjourn`, {})).status).toBe(409);
  expect((await op.req("POST", `/api/votes/${v1.json.voteId}/close`)).status).toBe(200);

  const nextAt = new Date(Date.now() + 7 * 86400_000).toISOString();
  const adj = await op.req("POST", `/api/meetings/${MID}/adjourn`, { nextAt, note: "wniosek o odroczenie" });
  expect(adj.status, adj.text).toBe(200);
  expect(adj.json).toMatchObject({ ended: 1, next: 2 });

  let s = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  expect(s.status).toBe("PAUSED");
  expect(s.counts.present).toBe(0);
  expect(s.agenda[0].status).toBe("PAUSED");
  expect(s.sittings.map((x: { seq: number; endKind: string | null }) => [x.seq, x.endKind])).toEqual([[1, "ADJOURNED"], [2, null]]);

  // Między częściami: bez głosowań, punktów i sprawdzania obecności.
  expect((await vote("Nie powinno się otworzyć")).status).toBe(400);
  expect((await op.req("POST", `/api/agenda/${itemId}/start`)).status).toBe(409);
  expect((await op.req("POST", `/api/meetings/${MID}/attendance-check/start`, {})).status).toBe(409);
  // Termin zaplanowanej części można zmienić; odbytej - nie.
  expect((await op.req("PATCH", `/api/meetings/${MID}/sittings`, { seq: 2, location: "Sala B" })).status).toBe(200);
  expect((await op.req("PATCH", `/api/meetings/${MID}/sittings`, { seq: 1, location: "Sala B" })).status).toBe(409);

  // Subskrypcja kalendarza uczestnika: osobne wydarzenie dla każdej części, bez sesji (sam adres).
  expect((await radny.req("POST", "/api/account/calendar-feeds", { scope: "MINE" })).status).toBe(200);
  const feedUrl = new URL((await radny.req("GET", "/api/account/calendar-feeds")).json.feeds[0].url as string);
  const anon = await fetch(new URL(feedUrl.pathname, process.env.E2E_BASE_URL ?? "http://localhost:3000"));
  const ics = { status: anon.status, text: await anon.text() };
  expect(ics.status).toBe(200);
  expect((await fetch(new URL("/api/calendar/zly-token-abcdefghijklmnop.ics", process.env.E2E_BASE_URL ?? "http://localhost:3000"))).status).toBe(404);
  expect(ics.text).toContain(`UID:${MID}-1@iobrady`);
  expect(ics.text).toContain(`UID:${MID}-2@iobrady`);
  expect(ics.text).toContain("LOCATION:Sala B");

  expect((await op.req("POST", `/api/meetings/${MID}/resume`)).status).toBe(200);
  s = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  expect(s.status).toBe("IN_PROGRESS");
  expect(s.counts.present).toBe(0); // obecność nowej części ustala się od nowa
  expect((await op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status: "PRESENT", allEligible: true })).status).toBe(200);
  expect((await op.req("POST", `/api/agenda/${itemId}/start`)).status).toBe(200);
  const v2 = await vote("Głosowanie w części 2");
  expect(v2.status, v2.text).toBe(200);
  expect(v2.json.number).toBe(2); // numeracja głosowań ciągła w całym posiedzeniu
  expect((await radny.req("POST", `/api/votes/${v2.json.voteId}/cast`, { choice: "NO" })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${v2.json.voteId}/close`)).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/close`)).status).toBe(200);

  s = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  expect(s.sittings.map((x: { seq: number; endKind: string | null }) => [x.seq, x.endKind])).toEqual([[1, "ADJOURNED"], [2, "CLOSED"]]);

  // Obecność: całość z podziałem na części, każda część osobno; przerwa między częściami nie jest "obecnością przez część".
  const whole = (await op.req("GET", `/api/meetings/${MID}/attendance-report`)).json;
  expect(whole.sittings).toHaveLength(2);
  expect(whole.people[0].perSitting.map((x: { status: string }) => x.status)).toEqual(["PRESENT", "PRESENT"]);
  expect(whole.people[0].partial).toBe(false);
  const part2 = (await op.req("GET", `/api/meetings/${MID}/attendance-report?czesc=2`)).json;
  expect(part2.sitting.seq).toBe(2);
  expect(part2.counts.present).toBe(1);
  expect((await op.req("GET", `/api/meetings/${MID}/attendance-report?czesc=5`)).status).toBe(404);
  for (const f of ["pdf", "docx", "xlsx"]) expect((await op.req("GET", `/api/meetings/${MID}/attendance-report/export?format=${f}&czesc=1`)).status).toBe(200);

  // Raport z głosowań części i protokół z podziałem na części.
  expect((await op.req("GET", `/api/meetings/${MID}/votes-report?czesc=2`)).status).toBe(200);
  expect((await op.req("GET", `/api/meetings/${MID}/votes-report?czesc=9`)).status).toBe(404);
  const pd = (await op.req("GET", `/api/meetings/${MID}/protocol-data`)).json;
  const sits = pd.sittings ?? pd.data?.sittings;
  expect(sits.map((x: { seq: number }) => x.seq)).toEqual([1, 2]);

  // Cofnięcie zamknięcia: ostatnia część trwa dalej.
  expect((await op.req("POST", `/api/meetings/${MID}/reopen`)).status).toBe(200);
  s = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  expect(s.sittings[1].endedAt).toBeNull();
  expect((await op.req("POST", `/api/meetings/${MID}/close`)).status).toBe(200);

  // Uczestnik nie odracza posiedzenia.
  expect([401, 403]).toContain((await radny.req("POST", `/api/meetings/${MID}/adjourn`, {})).status);
  await op.ctx.close();
  await radny.ctx.close();
});
