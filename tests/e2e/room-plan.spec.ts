import { test, expect, type Browser, type APIResponse } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Plan sali podczas głosowania (rozdz. 18.2-18.5): zatwierdzanie planu, rozmieszczenie,
 * migawka przy otwarciu, zasady widoczności (odpowiedzi, sam udział, ukryty licznik), tajne bez planu.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/room-plan.spec.ts
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP_EMAIL = `rp-op-${RUN}@test.local`;
const P_EMAILS = [1, 2, 3].map((i) => `rp-p${i}-${RUN}@test.local`);
const MID = `rp${RUN}`.slice(0, 16);
let roomId = "";
let prevPlanSetting = false;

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
  prevPlanSetting = (await prisma.settings.findUnique({ where: { id: "singleton" } }))?.roomPlanEnabled ?? false;
  await prisma.user.create({ data: { email: OP_EMAIL, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Sali", role: "OPERATOR" } });
  await prisma.meeting.create({ data: { id: MID, number: `P/${RUN}`, name: "Posiedzenie z planem", scheduledAt: new Date(Date.now() + 3600_000), status: "PREPARED" } });
  for (const [i, email] of P_EMAILS.entries()) {
    const p = await prisma.user.create({ data: { email, passwordHash: await bcrypt.hash("radny12345", 10), firstName: `Radny${i + 1}`, lastName: "Sali", role: "PARTICIPANT" } });
    await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: p.id, hasVotingRight: true } });
  }
});

test.afterAll(async () => {
  await prisma.settings.update({ where: { id: "singleton" }, data: { roomPlanEnabled: prevPlanSetting } }).catch(() => {});
  await prisma.meeting.deleteMany({ where: { id: MID } });
  if (roomId) await prisma.room.deleteMany({ where: { id: roomId } });
  await prisma.user.deleteMany({ where: { email: { in: [OP_EMAIL, ...P_EMAILS] } } });
  await prisma.$disconnect();
});

test("plan sali: zatwierdzenie, rozmieszczenie, migawka i widoczność", async ({ browser }) => {
  const op = await login(browser, OP_EMAIL, "operator12345");
  const radni = await Promise.all(P_EMAILS.map((e) => login(browser, e, "radny12345")));
  expect((await op.req("PATCH", "/api/settings", { roomPlanEnabled: true })).status).toBe(200);
  roomId = (await op.req("POST", "/api/rooms", { name: `Sala ${RUN}` })).json.room.id;

  // Kolizja blokuje zatwierdzenie.
  const clash = [{ id: "a", k: "seat", x: 0, y: 0, a: 0, w: 0, h: 0 }, { id: "b", k: "seat", x: 5, y: 0, a: 0, w: 0, h: 0 }];
  const bad = (await op.req("POST", `/api/rooms/${roomId}/layouts`, { name: "Zły", from: "FILE", items: clash })).json.layoutId;
  expect((await op.req("POST", `/api/room-layouts/${bad}/approve`)).status).toBe(409);

  const seats = [0, 1, 2, 3].map((i) => ({ id: `s${i}`, k: "seat", x: (i - 1.5) * 100, y: 0, a: 0, w: 0, h: 0 }));
  const lid = (await op.req("POST", `/api/rooms/${roomId}/layouts`, { name: "Rząd", from: "FILE", items: seats })).json.layoutId;
  expect((await op.req("POST", `/api/room-layouts/${lid}/approve`)).status).toBe(200);
  expect((await op.req("PATCH", `/api/meetings/${MID}/seating`, { roomId })).status).toBe(200);
  const st = (await op.req("GET", `/api/meetings/${MID}/seating`)).json;
  expect(st.layout.id).toBe(lid);
  const uids: string[] = st.participants.map((p: { userId: string }) => p.userId);
  // Jedna osoba na dwóch miejscach - odrzucone.
  expect((await op.req("PATCH", `/api/meetings/${MID}/seating`, { seatAssignments: { seats: { s0: uids[0], s1: uids[0] } } })).status).toBe(400);
  expect((await op.req("PATCH", `/api/meetings/${MID}/seating`, { seatAssignments: { seats: { s0: uids[0], s1: uids[1], s2: uids[2] }, locked: [], blocked: [] } })).status).toBe(200);

  expect((await op.req("POST", `/api/meetings/${MID}/open`)).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status: "PRESENT", allEligible: true })).status).toBe(200);
  await op.req("PATCH", `/api/meetings/${MID}/display`, { displayShowCastCount: true, displayShowByName: true, displayShowIndividualVotes: true });

  const vid = (await op.req("POST", `/api/meetings/${MID}/votes`, { title: "Jawne", type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS" })).json.voteId;
  expect((await op.req("POST", `/api/votes/${vid}/open`)).status).toBe(200);
  // W trakcie głosowania nikogo nie przesadzamy.
  expect((await op.req("PATCH", `/api/meetings/${MID}/seating`, { seatAssignments: { seats: { s3: uids[0] } } })).status).toBe(409);
  // Nowa wersja planu w trakcie nie zmienia migawki głosowania.
  await op.req("PATCH", `/api/room-layouts/${lid}`, { draftItems: [...seats, { id: "s4", k: "seat", x: 300, y: 0, a: 0, w: 0, h: 0 }] });
  expect((await op.req("POST", `/api/room-layouts/${lid}/approve`)).status).toBe(200);

  const uidOf = async (r: (typeof radni)[number]) => (await r.req("GET", "/api/auth/session")).json.user.id as string;
  const order = await Promise.all(radni.map(uidOf));
  const by = (uid: string) => radni[order.indexOf(uid)];
  expect((await by(uids[0]).req("POST", `/api/votes/${vid}/cast`, { choice: "YES" })).status).toBe(200);
  expect((await by(uids[1]).req("POST", `/api/votes/${vid}/cast`, { choice: "NO" })).status).toBe(200);

  const disp = async () => (await op.req("GET", `/api/display/${MID}`)).json;
  let d = await disp();
  expect(d.roomPlan.detail).toBe("CHOICES");
  expect(d.roomPlan.seats.length).toBe(4);
  expect(d.roomPlan.seats.map((s: { st: string }) => s.st)).toEqual(["YES", "NO", "NOT_CAST", "EMPTY"]);
  expect(d.liveBallots).toBeUndefined();
  expect(JSON.stringify(d.roomPlan)).not.toContain(uids[0]);

  // Bez indywidualnych stanowisk: neutralny „głos oddany”.
  await op.req("PATCH", `/api/meetings/${MID}/display`, { displayShowIndividualVotes: false });
  d = await disp();
  expect(d.roomPlan.seats.map((s: { st: string }) => s.st)).toEqual(["CAST", "CAST", "NOT_CAST", "EMPTY"]);
  // Bez imiennej prezentacji: tylko obecność.
  await op.req("PATCH", `/api/meetings/${MID}/display`, { displayShowByName: false });
  d = await disp();
  expect(d.roomPlan.seats.map((s: { st: string }) => s.st)).toEqual(["PRESENT", "PRESENT", "PRESENT", "EMPTY"]);
  // Licznik wyłączony: plan ukryty, bez danych miejsc i bez liczby głosów.
  await op.req("PATCH", `/api/meetings/${MID}/display`, { displayShowCastCount: false, displayShowByName: true, displayShowIndividualVotes: true });
  d = await disp();
  expect(d.roomPlan.hidden).toBe(true);
  expect(d.roomPlan.seats).toBeUndefined();
  expect(d.activeVote.resultCastCount).toBe(0);
  expect(d.liveBallots).toBeUndefined();
  // Plan wyłączony dla posiedzenia: widok standardowy.
  await op.req("PATCH", `/api/meetings/${MID}/display`, { displayShowCastCount: true, displayRoomPlan: false });
  expect((await disp()).roomPlan).toBeNull();
  await op.req("PATCH", `/api/meetings/${MID}/display`, { displayRoomPlan: true });

  expect((await op.req("POST", `/api/votes/${vid}/close`)).status).toBe(200);
  await op.req("PATCH", `/api/meetings/${MID}/display`, { displayMode: "PINNED_VOTE", displayPinnedVoteId: vid });
  d = await disp();
  expect(d.roomPlan.voteId).toBe(vid);
  expect(d.roomPlan.seats.length).toBe(4); // migawka z chwili otwarcia, nie nowa wersja z 5 miejscami

  // Tajne: nigdy plan.
  await op.req("PATCH", `/api/meetings/${MID}/display`, { displayMode: "AUTO" });
  const sid = (await op.req("POST", `/api/meetings/${MID}/votes`, { title: "Tajne", type: "STANDARD", visibility: "SECRET", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS" })).json.voteId;
  expect((await op.req("POST", `/api/votes/${sid}/open`)).status).toBe(200);
  d = await disp();
  expect(d.roomPlan).toBeNull();
  expect((await prisma.vote.findUniqueOrThrow({ where: { id: sid } })).roomPlanSnapshot).toBeNull();
  expect((await op.req("POST", `/api/votes/${sid}/close`)).status).toBe(200);
});
