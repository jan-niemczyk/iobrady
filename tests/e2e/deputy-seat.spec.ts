import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Rozdz. 4: członek i zastępca przypisani do jednego miejsca - jeden głos z miejsca, kworum liczy
 * miejsce raz, przekazanie głosu od następnego głosowania, automatyczne zastępstwo, raport.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/deputy-seat.spec.ts
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP = `ds-op-${RUN}@test.local`;
const M = `ds-m-${RUN}@test.local`;
const D = `ds-d-${RUN}@test.local`;
const O = `ds-o-${RUN}@test.local`;
const MID = `ds${RUN}`.slice(0, 16);
let prevAuto: number | null = null;
const ids: Record<string, string> = {};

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
    const r = await ctx.request.fetch(url, { method, data, failOnStatusCode: false });
    const text = await r.text();
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* tekst */ }
    return { status: r.status(), json, text };
  };
  return { ctx, page, req };
}

test.beforeAll(async () => {
  prevAuto = (await prisma.settings.findUnique({ where: { id: "singleton" } }))?.deputyAutoMinutes ?? null;
  await prisma.settings.update({ where: { id: "singleton" }, data: { deputyAutoMinutes: null } });
  await prisma.user.create({ data: { email: OP, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Miejsca", role: "OPERATOR" } });
  await prisma.meeting.create({ data: { id: MID, number: `Z/${RUN}`, name: "Posiedzenie z zastępcami", scheduledAt: new Date(Date.now() + 3600_000), status: "PREPARED" } });
  for (const [k, email, first] of [["m", M, "Marek"], ["d", D, "Dorota"], ["o", O, "Olek"]] as const) {
    const u = await prisma.user.create({ data: { email, passwordHash: await bcrypt.hash("radny12345", 10), firstName: first, lastName: `Miejsce${k.toUpperCase()}`, role: "PARTICIPANT" } });
    ids[k] = u.id;
    ids[`mp_${k}`] = (await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: u.id, hasVotingRight: true } })).id;
  }
});

test.afterAll(async () => {
  await prisma.settings.update({ where: { id: "singleton" }, data: { deputyAutoMinutes: prevAuto } }).catch(() => {});
  await prisma.meeting.deleteMany({ where: { id: MID } });
  await prisma.user.deleteMany({ where: { email: { in: [OP, M, D, O] } } });
  await prisma.$disconnect();
});

test("jeden głos z miejsca członka i zastępcy", async ({ browser }) => {
  test.setTimeout(120_000);
  const op = await login(browser, OP, "operator12345");
  const mp = (k: string) => `/api/meeting-participants/${ids[`mp_${k}`]}`;

  // Przypisanie: zastępca jednego miejsca, bez łańcuchów i bez dwóch zastępców.
  expect((await op.req("PATCH", mp("d"), { deputyForUserId: ids.m })).status).toBe(200);
  expect((await op.req("PATCH", mp("o"), { deputyForUserId: ids.m })).status).toBe(409);
  expect((await op.req("PATCH", mp("o"), { deputyForUserId: ids.d })).status).toBe(409);
  expect((await op.req("PATCH", mp("m"), { deputyForUserId: ids.m })).status).toBe(400);
  expect((await op.req("PATCH", mp("o"), { seatHandover: true })).status).toBe(400);

  expect((await op.req("POST", `/api/meetings/${MID}/open`)).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status: "PRESENT", allEligible: true })).status).toBe(200);

  // Kworum i skład: miejsce liczone raz (3 osoby z prawem głosu, 2 miejsca).
  const st = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  expect(st.counts.eligible).toBe(2);

  const member = await login(browser, M, "radny12345");
  const deputy = await login(browser, D, "radny12345");
  const vote = async (title: string) => {
    const id = (await op.req("POST", `/api/meetings/${MID}/votes`, { title, type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS" })).json.voteId as string;
    expect((await op.req("POST", `/api/votes/${id}/open`)).status).toBe(200);
    return id;
  };

  // 1. Bez przekazania: głosuje członek, zastępca nie.
  const v1 = await vote("Głosowanie 1");
  let v = await prisma.vote.findUniqueOrThrow({ where: { id: v1 }, include: { roster: true } });
  expect(v.resultEligibleCount).toBe(2);
  expect(v.rosterBound).toBe(true);
  expect(v.roster.find((r) => r.userId === ids.d)).toMatchObject({ hasVotingRight: false, seatRole: "IDLE" });
  expect((await deputy.req("POST", `/api/votes/${v1}/cast`, { choice: "YES" })).status).toBe(403);
  expect((await deputy.req("GET", "/api/me/active-votes")).json.votes.length).toBe(0);
  expect((await member.req("POST", `/api/votes/${v1}/cast`, { choice: "YES" })).status).toBe(200);

  // Przekazanie w trakcie głosowania obowiązuje od następnego - zastępca dalej bez głosu.
  const h = await op.req("PATCH", mp("d"), { seatHandover: true });
  expect(h.status).toBe(200);
  expect(h.json.fromNextVote).toBe(true);
  expect((await deputy.req("POST", `/api/votes/${v1}/cast`, { choice: "NO" })).status).toBe(403);
  expect((await op.req("POST", `/api/votes/${v1}/close`)).status).toBe(200);

  // 2. Po przekazaniu: głosuje zastępca, członek nie; raport wskazuje, kogo zastępował.
  const v2 = await vote("Głosowanie 2");
  v = await prisma.vote.findUniqueOrThrow({ where: { id: v2 }, include: { roster: true } });
  expect(v.resultEligibleCount).toBe(2);
  expect(v.roster.find((r) => r.userId === ids.m)).toMatchObject({ hasVotingRight: false, seatRole: "REPLACED" });
  expect(v.roster.find((r) => r.userId === ids.d)).toMatchObject({ hasVotingRight: true, seatRole: "ACTING", seatPartnerName: "Marek MiejsceM" });
  expect((await member.req("POST", `/api/votes/${v2}/cast`, { choice: "YES" })).status).toBe(403);
  expect((await deputy.req("POST", `/api/votes/${v2}/cast`, { choice: "NO" })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${v2}/close`)).status).toBe(200);
  const csv = await op.req("GET", `/api/votes/${v2}/report.csv`);
  expect(csv.text).toContain("w zastępstwie: Marek MiejsceM");
  expect(csv.text).not.toContain("MiejsceM;Marek");

  // 3. Automatyczne zastępstwo: przywrócony członek nieobecny, obecny zastępca przejmuje głos.
  expect((await op.req("PATCH", mp("d"), { seatHandover: false })).status).toBe(200);
  await prisma.settings.update({ where: { id: "singleton" }, data: { deputyAutoMinutes: 0 } });
  await prisma.attendance.update({ where: { participantId: ids.mp_m }, data: { status: "ABSENT", confirmedAt: new Date(Date.now() - 60_000) } });
  const v3 = await vote("Głosowanie 3");
  v = await prisma.vote.findUniqueOrThrow({ where: { id: v3 }, include: { roster: true } });
  expect(v.roster.find((r) => r.userId === ids.d)).toMatchObject({ hasVotingRight: true, seatRole: "ACTING" });
  expect(v.resultEligibleCount).toBe(2);
  expect((await op.req("POST", `/api/votes/${v3}/close`)).status).toBe(200);

  // Zastępca nieobecny - zastępstwo automatyczne nie przechodzi (zastępca nieuprawniony w tej chwili).
  await prisma.attendance.update({ where: { participantId: ids.mp_d }, data: { status: "ABSENT" } });
  const v4 = await vote("Głosowanie 4");
  v = await prisma.vote.findUniqueOrThrow({ where: { id: v4 }, include: { roster: true } });
  expect(v.roster.find((r) => r.userId === ids.d)).toMatchObject({ hasVotingRight: false, seatRole: "IDLE" });
  expect(v.roster.find((r) => r.userId === ids.m)).toMatchObject({ hasVotingRight: true });
  expect((await op.req("POST", `/api/votes/${v4}/close`)).status).toBe(200);
  await prisma.settings.update({ where: { id: "singleton" }, data: { deputyAutoMinutes: null } });

  // Panel: kto reprezentuje miejsce.
  await op.page.goto(`/meetings/${MID}`);
  await expect(op.page.getByText("Miejsca z zastępcami")).toBeVisible();
});
