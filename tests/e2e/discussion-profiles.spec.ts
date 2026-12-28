import { test, expect, type Browser, type APIResponse } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Profile dyskusji (rozdz. 9): limit wystąpienia z profilu punktu, przycięcie do łącznego czasu
 * osoby, limit zgłoszeń z blokadą, świadome dopuszczenie przez prowadzącego, statystyki listy.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/discussion-profiles.spec.ts
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP_EMAIL = `dp-op-${RUN}@test.local`;
const P_EMAIL = `dp-p-${RUN}@test.local`;
const MID = `dp${RUN}`.slice(0, 16);
let itemId = "";
let profileId = "";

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
  await prisma.user.create({ data: { email: OP_EMAIL, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Profili", role: "OPERATOR" } });
  const p = await prisma.user.create({ data: { email: P_EMAIL, passwordHash: await bcrypt.hash("radny12345", 10), firstName: "Radny", lastName: "Profili", role: "PARTICIPANT" } });
  await prisma.meeting.create({ data: { id: MID, number: `D/${RUN}`, name: "Posiedzenie z profilem", scheduledAt: new Date(Date.now() + 3600_000), status: "PREPARED" } });
  await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: p.id, hasVotingRight: true } });
  itemId = (await prisma.agendaItem.create({ data: { meetingId: MID, order: 1, number: "1", title: "Dyskusja" } })).id;
});

test.afterAll(async () => {
  await prisma.meeting.deleteMany({ where: { id: MID } });
  if (profileId) await prisma.discussionProfile.deleteMany({ where: { id: profileId } });
  await prisma.user.deleteMany({ where: { email: { in: [OP_EMAIL, P_EMAIL] } } });
  await prisma.$disconnect();
});

test("limity z profilu punktu, blokada, dopuszczenie i statystyki", async ({ browser }) => {
  const op = await login(browser, OP_EMAIL, "operator12345");
  const radny = await login(browser, P_EMAIL, "radny12345");

  const created = await op.req("POST", "/api/discussion-profiles", { name: `Profil ${RUN}`, firstSec: 300, secondSec: 120, personTotalSec: 240, maxRegular: 1, enforcement: "BLOCK" });
  expect(created.status, created.text).toBe(200);
  profileId = created.json.profile.id;
  expect((await op.req("POST", "/api/discussion-profiles", { name: `Profil ${RUN}` })).status).toBe(409);
  expect((await op.req("PATCH", `/api/agenda/${itemId}`, { discussionProfileId: profileId })).status).toBe(200);

  expect((await op.req("POST", `/api/meetings/${MID}/open`)).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status: "PRESENT", allEligible: true })).status).toBe(200);
  expect((await op.req("POST", `/api/agenda/${itemId}/start`)).status).toBe(200);
  let s = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  let list = s.speakerLists.find((l: { agendaItemId: string }) => l.agendaItemId === itemId);
  if (!list) {
    expect((await op.req("POST", `/api/agenda/${itemId}/speakerlist`, { selfSignupEnabled: true })).status).toBe(200);
    s = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
    list = s.speakerLists.find((l: { agendaItemId: string }) => l.agendaItemId === itemId);
  } else {
    expect((await op.req("PATCH", `/api/speakerlists/${list.id}`, { selfSignupEnabled: true })).status).toBe(200);
  }

  // Pierwsza wypowiedź: 5:00 z profilu przycięte do łącznego czasu osoby (4:00).
  const first = await radny.req("POST", `/api/speakerlists/${list.id}/entries`, { entryType: "REGULAR" });
  expect(first.status, first.text).toBe(200);
  expect((await op.req("POST", `/api/speaker-entries/${first.json.entryId}/start`)).status).toBe(200);
  expect((await op.req("POST", `/api/speaker-entries/${first.json.entryId}/end`)).status).toBe(200);
  // Drugie zgłoszenie ponad limit (1): radny zablokowany, prowadzący może dopuścić.
  const second = await radny.req("POST", `/api/speakerlists/${list.id}/entries`, { entryType: "REGULAR" });
  expect(second.status).toBe(409);
  expect(second.json.canOverride).toBe(false);
  const uid = (await prisma.user.findUniqueOrThrow({ where: { email: P_EMAIL } })).id;
  expect((await op.req("POST", `/api/speakerlists/${list.id}/entries`, { userId: uid, entryType: "REGULAR" })).json.canOverride).toBe(true);
  const allowed = await op.req("POST", `/api/speakerlists/${list.id}/entries`, { userId: uid, entryType: "REGULAR", override: true });
  expect(allowed.status, allowed.text).toBe(200);
  expect(allowed.json.warning).toContain("limit zgłoszeń");
  // Wniosek formalny poza profilem.
  expect((await radny.req("POST", `/api/speakerlists/${list.id}/entries`, { entryType: "FORMAL_MOTION" })).status).toBe(200);

  s = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  list = s.speakerLists.find((l: { id: string }) => l.id === list.id);
  const e1 = list.entries.find((e: { id: string }) => e.id === first.json.entryId);
  const e2 = list.entries.find((e: { id: string }) => e.id === allowed.json.entryId);
  expect([e1.timeLimitSec, e1.ordinal]).toEqual([240, 1]);
  expect([e2.timeLimitSec, e2.ordinal]).toEqual([120, 2]);
  expect(e2.limitWarning).toContain("limit zgłoszeń");
  expect(list.stats.profile).toMatchObject({ id: profileId, enforcement: "BLOCK" });
  expect(list.stats.people[0]).toMatchObject({ regular: 2, adVocem: 0 });
  expect(list.stats.people[0].remainingSec).toBeGreaterThan(230);

  const audit = await prisma.auditLog.count({ where: { meetingId: MID, action: "DISCUSSION_LIMIT_OVERRIDE" } });
  expect(audit).toBe(1);

  // Usunięcie profilu zdejmuje przypisanie; nowe zgłoszenia wracają do limitów z ustawień.
  expect((await op.req("DELETE", `/api/discussion-profiles/${profileId}`)).status).toBe(200);
  expect((await prisma.agendaItem.findUniqueOrThrow({ where: { id: itemId } })).discussionProfileId).toBeNull();
  profileId = "";
  s = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  expect(s.speakerLists.find((l: { id: string }) => l.id === list.id).stats).toBeNull();
});
