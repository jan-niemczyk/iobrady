import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Etap 3/8: miejsce członka, stały zastępca i osoba upoważniona (moduł „Zastępstwa i upoważnienia”).
 * Warianty reprezentacji i źródła upoważnienia, prawa bez głosu, podwójny głos, wyłączenia, ręczne
 * pierwszeństwo, cofnięcie w toku, powrót po rozłączeniu, kopia sesji, odświeżenie składu, raporty
 * oraz 30 miejsc: 25 członków, 3 zastępców, 2 upoważnionych - 31 obecnych osób, najwyżej 30 głosów.
 * Zmienia ustawienia instalacji (minuty zastępstwa automatycznego) - projekt „global-state”.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/seat-proxy.spec.ts --no-deps
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP = `sp-op-${RUN}@test.local`;
const MID = `sp${RUN}`.slice(0, 16);
const MID2 = `sq${RUN}`.slice(0, 16);
const PW = "radny12345";
const u: Record<string, string> = {}; // klucz -> userId
const mp: Record<string, string> = {}; // klucz -> meetingParticipantId
let unitId = "";
let prevAuto: number | null = null;
let deputiesBefore: boolean | null = null;

test.describe.configure({ mode: "serial" });
test.use({ launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH, args: ["--no-sandbox"] } : {} });

async function login(browser: Browser, email: string, password: string) {
  const ctx = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000" });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  await page.waitForURL((x) => !x.pathname.startsWith("/login"));
  const req = async (method: string, url: string, data?: unknown) => {
    const r = await ctx.request.fetch(url, { method, data, failOnStatusCode: false });
    const text = await r.text();
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* tekst */ }
    return { status: r.status(), json, text };
  };
  return { ctx, page, req };
}
const email = (k: string) => `sp-${k}-${RUN}@test.local`;
type Op = Awaited<ReturnType<typeof login>>;

async function person(k: string, first: string, last: string) {
  const x = await prisma.user.create({ data: { email: email(k), passwordHash: await bcrypt.hash(PW, 4), firstName: first, lastName: last, role: "PARTICIPANT" } });
  u[k] = x.id;
  return x.id;
}
const seats = (op: Op, body: object) => op.req("POST", `/api/meetings/${MID}/seats`, body);
const present = (op: Op, keys: string[], status: "PRESENT" | "ABSENT" = "PRESENT") =>
  op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status, participantIds: keys.map((k) => mp[k]) });
async function vote(op: Op, title: string, extra: object = {}) {
  const r = await op.req("POST", `/api/meetings/${MID}/votes`, { title, type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", ...extra });
  expect(r.status, r.text).toBe(200);
  const o = await op.req("POST", `/api/votes/${r.json.voteId}/open`);
  expect(o.status, o.text).toBe(200);
  return r.json.voteId as string;
}
const roster = (voteId: string) => prisma.voteRoster.findMany({ where: { voteId } });

test.beforeAll(async () => {
  prevAuto = (await prisma.settings.findUnique({ where: { id: "singleton" } }))?.deputyAutoMinutes ?? null;
  await prisma.settings.update({ where: { id: "singleton" }, data: { deputyAutoMinutes: null } });
  deputiesBefore = (await prisma.featureToggle.findUnique({ where: { key: "deputies" } }))?.enabled ?? null;
  await prisma.featureToggle.upsert({ where: { key: "deputies" }, create: { key: "deputies", enabled: true }, update: { enabled: true, pendingDisable: false } });
  await prisma.user.create({ data: { email: OP, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Miejsc", role: "OPERATOR" } });
  await prisma.meeting.create({ data: { id: MID, number: `U/${RUN}`, name: "Posiedzenie z upoważnieniami", scheduledAt: new Date(Date.now() + 3600_000), status: "PREPARED", allowFormalMotionsAnytime: true } });
  await prisma.meeting.create({ data: { id: MID2, number: `U2/${RUN}`, name: "Kopia posiedzenia", scheduledAt: new Date(Date.now() + 7200_000), status: "PREPARED" } });
  // 30 członków organu; m1-m3 mają stałych zastępców d1-d3 (członkowie organu bez własnego miejsca).
  for (let i = 1; i <= 30; i++) await person(`m${i}`, `Członek${i}`, `Rada${String(i).padStart(2, "0")}`);
  for (let i = 1; i <= 3; i++) await person(`d${i}`, `Zastępca${i}`, `Zast${i}`);
  for (const k of ["p1", "p2", "p3"]) await person(k, `Upoważniony${k}`, `Upow${k}`);
  const unit = await prisma.orgUnit.create({ data: { name: `Rada miejsc ${RUN}`, kind: "BODY", members: { create: [
    ...Array.from({ length: 30 }, (_, i) => ({ userId: u[`m${i + 1}`] })),
    ...[1, 2, 3].map((i) => ({ userId: u[`d${i}`], deputyForUserId: u[`m${i}`] })),
  ] } } });
  unitId = unit.id;
});

test.afterAll(async () => {
  await prisma.settings.update({ where: { id: "singleton" }, data: { deputyAutoMinutes: prevAuto } }).catch(() => {});
  if (deputiesBefore === null) await prisma.featureToggle.deleteMany({ where: { key: "deputies" } });
  else await prisma.featureToggle.update({ where: { key: "deputies" }, data: { enabled: deputiesBefore, pendingDisable: false } });
  await prisma.meeting.deleteMany({ where: { id: { in: [MID, MID2] } } });
  await prisma.orgUnit.deleteMany({ where: { id: unitId } });
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.$disconnect();
});

test("organ: dopuszczenia i źródła upoważnienia, wykluczone cykle i łańcuchy", async ({ browser }) => {
  const op = await login(browser, OP, "operator12345");
  const link = await op.req("POST", `/api/meetings/${MID}/org-units`, { action: "link", orgUnitIds: [unitId] });
  expect(link.status, link.text).toBe(200);
  for (const r of await prisma.meetingParticipant.findMany({ where: { meetingId: MID } })) {
    const k = Object.entries(u).find(([, id]) => id === r.userId)![0];
    mp[k] = r.id;
  }
  // Stali zastępcy przeniesieni ze składu organu (zachowana konfiguracja).
  expect((await prisma.meetingParticipant.findUnique({ where: { id: mp.d1 } }))?.deputyForUserId).toBe(u.m1);

  // Upoważnienia domyślnie niedopuszczone.
  const off = await seats(op, { action: "proxy", memberUserId: u.m4, person: { userId: u.p1 }, grantorKind: "MEMBER" });
  expect(off.status).toBe(409);
  expect((await op.req("PATCH", `/api/org-units/${unitId}`, { allowProxies: true })).status).toBe(200);
  // Źródło spoza dopuszczonych (domyślnie tylko członek).
  expect((await seats(op, { action: "proxy", memberUserId: u.m4, person: { userId: u.p1 }, grantorKind: "DEPUTY" })).status).toBe(409);
  expect((await op.req("PATCH", `/api/org-units/${unitId}`, { proxyGrantors: ["MEMBER", "DEPUTY", "ENTITY"] })).status).toBe(200);

  // Cykle i łańcuchy: upoważnienie do miejsca zastępcy, członek z własnym miejscem, zastępca do własnego miejsca.
  expect((await seats(op, { action: "proxy", memberUserId: u.d1, person: { userId: u.p1 }, grantorKind: "MEMBER" })).status).toBe(409);
  expect((await seats(op, { action: "proxy", memberUserId: u.m4, person: { userId: u.m5 }, grantorKind: "MEMBER" })).status).toBe(409);
  expect((await seats(op, { action: "proxy", memberUserId: u.m1, person: { userId: u.d1 }, grantorKind: "MEMBER" })).status).toBe(409);
  expect((await seats(op, { action: "proxy", memberUserId: u.m4, person: { userId: u.d2 }, grantorKind: "MEMBER" })).status).toBe(409);
  // Drugi zastępca i wzajemne zastępstwo.
  expect((await op.req("PATCH", `/api/meeting-participants/${mp.m6}`, { deputyForUserId: u.m1 })).status).toBe(409);
  expect((await op.req("PATCH", `/api/meeting-participants/${mp.m1}`, { deputyForUserId: u.d1 })).status).toBe(409);

  // Upoważnienie bez stałego zastępcy, udzielone przez członka.
  const a = await seats(op, { action: "proxy", memberUserId: u.m4, person: { userId: u.p1 }, grantorKind: "MEMBER" });
  expect(a.status, a.text).toBe(200);
  // Ta sama osoba nie reprezentuje dwóch miejsc.
  expect((await seats(op, { action: "proxy", memberUserId: u.m5, person: { userId: u.p1 }, grantorKind: "MEMBER" })).status).toBe(409);
  // Reprezentowany podmiot: wymagany dla źródła ENTITY.
  expect((await seats(op, { action: "proxy", memberUserId: u.m5, person: { userId: u.p2 }, grantorKind: "ENTITY" })).status).toBe(400);
  expect((await seats(op, { action: "entity", memberUserId: u.m5, representedEntity: "Gmina Testowa" })).status).toBe(200);
  const b = await seats(op, { action: "proxy", memberUserId: u.m5, person: { userId: u.p2 }, grantorKind: "ENTITY" });
  expect(b.status, b.text).toBe(200);
  // Członek upoważnia nową osobę do zastępowania swojej zastępczyni: nadal jedno miejsce członka.
  const c = await seats(op, { action: "proxy", memberUserId: u.m1, person: { firstName: "Piotr", lastName: `Nowy${RUN}`, email: email("piotr") }, replacesUserId: u.d1, grantorKind: "MEMBER" });
  expect(c.status, c.text).toBe(200);
  expect(c.json.password).toBeTruthy();
  u.piotr = c.json.userId;
  const px = await prisma.meetingParticipant.findUniqueOrThrow({ where: { meetingId_userId: { meetingId: MID, userId: u.piotr } } });
  mp.piotr = px.id;
  expect(px).toMatchObject({ proxySeatUserId: u.m1, proxyReplacesUserId: u.d1, proxyGrantorKind: "MEMBER", proxyGrantorUserId: u.m1 });
  // Upoważnienie przez zastępcę.
  const d = await seats(op, { action: "proxy", memberUserId: u.m2, person: { userId: u.p3 }, grantorKind: "DEPUTY" });
  expect(d.status, d.text).toBe(200);
  expect((await prisma.meetingParticipant.findUniqueOrThrow({ where: { meetingId_userId: { meetingId: MID, userId: u.p3 } } })).proxyGrantorUserId).toBe(u.d2);
  for (const k of ["p1", "p2", "p3"]) mp[k] = (await prisma.meetingParticipant.findUniqueOrThrow({ where: { meetingId_userId: { meetingId: MID, userId: u[k] } } })).id;
  // Nowa osoba ma własny dostęp, bez wpisu do stałego składu organu.
  expect(await prisma.orgUnitMember.count({ where: { orgUnitId: unitId, userId: u.piotr } })).toBe(0);
  const piotr = await login(browser, email("piotr"), c.json.password);
  expect((await piotr.req("GET", "/api/me/session")).status).toBe(200);

  // Przegląd: czyje miejsce, kto upoważnił, kogo zastępuje.
  const ov = (await op.req("GET", `/api/meetings/${MID}/seats`)).json;
  const s1 = ov.seats.find((s: { member: { userId: string } }) => s.member.userId === u.m1);
  expect(s1.proxy).toMatchObject({ userId: u.piotr, replacesName: "Zastępca1 Zast1", grantorKind: "MEMBER" });
  expect(s1.deputy.userId).toBe(u.d1);
  expect(ov.seats.length).toBe(30);
  expect(ov.history.length).toBeGreaterThanOrEqual(5);
});

test("jeden głos z miejsca: ręczne pierwszeństwo, podwójny głos, prawa bez głosu, wyłączenie", async ({ browser }) => {
  test.setTimeout(120_000);
  const op = await login(browser, OP, "operator12345");
  expect((await op.req("POST", `/api/meetings/${MID}/open`)).status).toBe(200);
  // 25 członków (m6-m30), 3 zastępców, 2 upoważnionych reprezentujących odrębne miejsca (m4, m5).
  const members = Array.from({ length: 25 }, (_, i) => `m${i + 6}`);
  expect((await present(op, [...members, "d1", "d2", "d3", "p1", "p2"])).status).toBe(200);
  expect((await present(op, ["m1", "m2", "m3", "m4", "m5", "piotr", "p3"], "ABSENT")).status).toBe(200);
  for (const [m, rep] of [["m1", "d1"], ["m2", "d2"], ["m3", "d3"], ["m4", "p1"], ["m5", "p2"]]) {
    const r = await seats(op, { action: "active", memberUserId: u[m], activeUserId: u[rep] });
    expect(r.status, r.text).toBe(200);
  }
  let st = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  expect(st.counts).toMatchObject({ eligible: 30, presentEligible: 30, seats: 30, presentPeople: 30 });

  const v1 = await vote(op, "Głosowanie 30 miejsc");
  const v = await prisma.vote.findUniqueOrThrow({ where: { id: v1 } });
  expect([v.resultEligibleCount, v.resultPresentCount, v.resultFullBodyCount]).toEqual([30, 30, 30]);
  const ro = await roster(v1);
  expect(ro.filter((r) => r.hasVotingRight).length).toBe(30);
  expect(ro.find((r) => r.userId === u.p1)).toMatchObject({ seatRole: "ACTING", seatKind: "PROXY", seatOwnerUserId: u.m4 });
  expect(ro.find((r) => r.userId === u.m4)).toMatchObject({ seatRole: "REPLACED", hasVotingRight: false });

  // Członek wraca na salę: 31 obecnych osób, nadal 30 miejsc i najwyżej 30 głosów.
  expect((await present(op, ["m4"])).status).toBe(200);
  st = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  expect(st.counts).toMatchObject({ eligible: 30, presentEligible: 30, presentPeople: 31 });
  // Podwójny głos: członek obok upoważnionego - tylko jeden głos z miejsca.
  const m4 = await login(browser, email("m4"), PW);
  const p1 = await login(browser, email("p1"), PW);
  expect((await m4.req("POST", `/api/votes/${v1}/cast`, { choice: "YES" })).status).toBe(403);
  expect((await p1.req("POST", `/api/votes/${v1}/cast`, { choice: "YES" })).status).toBe(200);
  const actors = ro.filter((r) => r.hasVotingRight && r.userId !== u.p1).map((r) => r.userId!);
  for (const id of actors) expect((await op.req("POST", `/api/votes/${v1}/cast`, { onBehalfUserId: id, choice: "NO" })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${v1}/cast`, { onBehalfUserId: u.m1, choice: "NO" })).status).toBe(403);
  expect(await prisma.ballot.count({ where: { voteId: v1 } })).toBe(30);
  const cl = await op.req("POST", `/api/votes/${v1}/close`);
  expect(cl.status).toBeLessThan(500);

  // Jawne: faktyczny głosujący z informacją o reprezentacji.
  const csv = (await op.req("GET", `/api/votes/${v1}/report.csv`)).text;
  expect(csv).toContain("z upoważnienia: Członek4 Rada04");
  expect(csv).toContain("w zastępstwie: Członek1 Rada01");

  // Powrót i ponowne zalogowanie członka nie zmienia reprezentacji (ręczny wybór ma pierwszeństwo).
  await m4.ctx.close();
  const m4b = await login(browser, email("m4"), PW);
  await m4b.req("GET", "/api/me/session");
  // Prawa bez głosu: upoważniony do udziału bez głosu nie może zostać wybrany do głosowania.
  expect((await seats(op, { action: "restrictions", userId: u.p2, restrictions: ["VOTE", "DISCUSSION", "MOTIONS", "MATERIALS"] })).status).toBe(200);
  expect((await seats(op, { action: "active", memberUserId: u.m5, activeUserId: u.p2 })).status).toBe(409);
  const p2 = await login(browser, email("p2"), PW);
  expect((await p2.req("POST", `/api/meetings/${MID}/formal-motions/submit`)).status).toBe(403);
  const list = await prisma.speakerList.create({ data: { meetingId: MID, kind: "DISCUSSION", selfSignupEnabled: true } });
  expect((await p2.req("POST", `/api/speakerlists/${list.id}/entries`, {})).status).toBe(403);
  mkdirSync(path.join(process.cwd(), "storage", "attachments"), { recursive: true });
  writeFileSync(path.join(process.cwd(), "storage", "attachments", `x-${RUN}.pdf`), "x");
  const att = await prisma.attachment.create({ data: { meetingId: MID, fileName: "niepubliczny.pdf", storedName: `x-${RUN}.pdf`, mimeType: "application/pdf", sizeBytes: 1, visibleToParticipants: true } });
  expect((await p2.req("GET", `/api/attachments/${att.id}/download`)).status).toBe(404);
  expect((await p1.req("GET", `/api/attachments/${att.id}/download`)).status).toBe(200);
  rmSync(path.join(process.cwd(), "storage", "attachments", `x-${RUN}.pdf`), { force: true });

  // Wyłączenie miejsca obowiązuje także reprezentanta.
  const v2 = await vote(op, "Głosowanie z wyłączeniem miejsca");
  expect((await op.req("POST", `/api/votes/${v2}/cancel`)).status).toBe(200);
  await prisma.meetingParticipant.update({ where: { id: mp.m4 }, data: { excludedFromVoteIds: { push: v2 } } });
  await prisma.vote.update({ where: { id: v2 }, data: { status: "READY", openedAt: null } });
  expect((await op.req("POST", `/api/votes/${v2}/open`)).status).toBe(200);
  const ro2 = await roster(v2);
  expect(ro2.find((r) => r.userId === u.p1)).toMatchObject({ hasVotingRight: false, excludedFromVote: true });
  // m5: upoważniony bez głosu - ręczny wybór wygasł, miejsce wraca do nieobecnego członka.
  expect(ro2.find((r) => r.userId === u.m5)).toMatchObject({ hasVotingRight: true, present: false });
  expect(ro2.find((r) => r.userId === u.m5)?.seatRole).not.toBe("REPLACED");
  expect(ro2.find((r) => r.userId === u.p2)?.hasVotingRight).toBe(false);
  expect((await p1.req("POST", `/api/votes/${v2}/cast`, { choice: "YES" })).status).toBe(403);
  expect((await op.req("POST", `/api/votes/${v2}/close`)).status).toBeLessThan(500);
});

test("automatyka: członek, zastępca, upoważniony; cofnięcie w toku od następnego głosowania", async ({ browser }) => {
  test.setTimeout(90_000);
  const op = await login(browser, OP, "operator12345");
  await prisma.settings.update({ where: { id: "singleton" }, data: { deputyAutoMinutes: 0 } });
  expect((await op.req("PATCH", `/api/org-units/${unitId}`, { proxyAuto: true })).status).toBe(200);
  // m1: wybór automatyczny; członek nieobecny, zastępczyni nieobecna -> upoważniony Piotr.
  expect((await seats(op, { action: "active", memberUserId: u.m1, activeUserId: null })).status).toBe(200);
  expect((await present(op, ["m1", "d1"], "ABSENT")).status).toBe(200);
  expect((await present(op, ["piotr"])).status).toBe(200);
  // m3: automatyka - obecny zastępca przed upoważnionym (m3 bez upoważnienia; d3 obecny).
  expect((await seats(op, { action: "active", memberUserId: u.m3, activeUserId: null })).status).toBe(200);
  expect((await present(op, ["m3"], "ABSENT")).status).toBe(200);
  const v3 = await vote(op, "Automatyka");
  let ro = await roster(v3);
  expect(ro.find((r) => r.userId === u.piotr)).toMatchObject({ seatRole: "ACTING", seatKind: "PROXY", hasVotingRight: true });
  expect(ro.find((r) => r.userId === u.d3)).toMatchObject({ seatRole: "ACTING", seatKind: "DEPUTY" });

  // Cofnięcie upoważnienia w toku: bieżące głosowanie zachowuje migawkę, kolejne już bez Piotra.
  const piotr = await login(browser, email("piotr"), (await (async () => {
    const pw = "nowehaslo12345";
    await prisma.user.update({ where: { id: u.piotr }, data: { passwordHash: await bcrypt.hash(pw, 4) } });
    return pw;
  })()));
  const rv = await seats(op, { action: "revoke", memberUserId: u.m1 });
  expect(rv.status, rv.text).toBe(200);
  expect(rv.json.fromNextVote).toBe(true);
  const cards = (await piotr.req("GET", "/api/me/active-votes")).json;
  expect(cards.votes.map((x: { vote: { id: string } }) => x.vote.id)).toContain(v3);
  expect((await piotr.req("POST", `/api/votes/${v3}/cast`, { choice: "YES" })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${v3}/close`)).status).toBeLessThan(500);
  const v4 = await vote(op, "Po cofnięciu");
  ro = await roster(v4);
  expect(ro.find((r) => r.userId === u.piotr)?.hasVotingRight ?? false).toBe(false);
  expect((await piotr.req("POST", `/api/votes/${v4}/cast`, { choice: "YES" })).status).toBe(403);
  // Rzeczywista obecność cofniętego zostaje w posiedzeniu (bez prawa głosu).
  const left = await prisma.meetingParticipant.findUniqueOrThrow({ where: { id: mp.piotr }, include: { attendance: true } });
  expect([left.hasVotingRight, left.proxySeatUserId, left.attendance?.status]).toEqual([false, null, "PRESENT"]);
  expect((await op.req("POST", `/api/votes/${v4}/close`)).status).toBeLessThan(500);
  // Historyczny raport nadal wskazuje upoważnienie z chwili głosowania.
  expect((await op.req("GET", `/api/votes/${v3}/report.csv`)).text).toContain("z upoważnienia: Członek1 Rada01");
  await prisma.settings.update({ where: { id: "singleton" }, data: { deputyAutoMinutes: null } });
});

test("kopia sesji pomija upoważnienia; odświeżenie składu ich nie usuwa; moduł wyłączony blokuje", async ({ browser }) => {
  const op = await login(browser, OP, "operator12345");
  const cp = await op.req("POST", `/api/meetings/${MID2}/copy`, { meetingId: MID, parts: { content: true, materials: false, settings: true, votes: false } });
  expect(cp.status, cp.text).toBe(200);
  expect(await prisma.meetingParticipant.count({ where: { meetingId: MID2, proxySeatUserId: { not: null } } })).toBe(0);
  expect((await op.req("POST", `/api/meetings/${MID2}/org-units`, { action: "link", orgUnitIds: [unitId] })).status).toBe(200);
  expect(await prisma.meetingParticipant.count({ where: { meetingId: MID2, userId: { in: [u.p1, u.p2, u.p3] } } })).toBe(0);

  const diff = (await op.req("GET", `/api/meetings/${MID}/org-units`)).json;
  expect(diff.extra.map((e: { userId: string }) => e.userId)).not.toContain(u.p1);
  expect((await op.req("POST", `/api/meetings/${MID}/org-units`, { action: "sync" })).status).toBe(200);
  expect((await prisma.meetingParticipant.findUniqueOrThrow({ where: { id: mp.p1 } })).proxySeatUserId).toBe(u.m4);

  await prisma.featureToggle.update({ where: { key: "deputies" }, data: { enabled: false } });
  await new Promise((r) => setTimeout(r, 1100));
  expect((await seats(op, { action: "proxy", memberUserId: u.m6, person: { userId: u.p3 }, grantorKind: "MEMBER" })).status).toBe(403);
  // Bez modułu głos zostaje przy członku: przypięte osoby nie głosują, skład się nie rozszerza.
  const st = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  expect(st.counts.eligible).toBe(30);
  await prisma.featureToggle.update({ where: { key: "deputies" }, data: { enabled: true } });
  await new Promise((r) => setTimeout(r, 1100));

  // Interfejs: rozwijany wiersz przy członku.
  await op.page.goto(`/meetings/${MID}/participants`);
  const row = op.page.getByRole("row", { name: /Członek4 Rada04/ });
  await row.getByRole("button", { name: "Zastępstwa i upoważnienia" }).click();
  const panel = op.page.locator(`[data-seat="${u.m4}"]`);
  await expect(panel.getByText("Upoważniony na posiedzenie")).toBeVisible();
  await expect(panel.getByText("głosuje", { exact: true })).toBeVisible();
  if (process.env.SEAT_SHOT) await panel.screenshot({ path: process.env.SEAT_SHOT });
});
