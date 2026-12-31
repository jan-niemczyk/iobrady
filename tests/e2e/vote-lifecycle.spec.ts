import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Etap 4/8: głosowanie od otwarcia do zamknięcia. Partia komisji w jednej transakcji (wymuszona
 * awaria drugiej komisji), równoczesne otwarcia i dwuklik, kolejność zapisu głosu i zamknięcia,
 * ponowienie i spóźnione żądanie, zerwane połączenie po zapisie, automatyczne zamknięcie
 * z opóźnieniem (anulowanie, zmiana głosu, ręczne zamknięcie), kworum oddzielone od wyniku,
 * parametry większości, wyłączenia, przekazanie głosu, ankieta, pakiet, lista, kworum oraz
 * podstawowe głosowanie bez opcjonalnych modułów.
 * Zmienia ustawienia instalacji i przełączniki modułów - projekt „global-state”.
 * Awaria otwarcia wymaga serwera uruchomionego z IOBRADY_FAULT_OPEN="Komisja Awaria E2E".
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/vote-lifecycle.spec.ts --no-deps
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP = `vl-op-${RUN}@test.local`;
const MID = `vl${RUN}`.slice(0, 16);
const MC = `vc${RUN}`.slice(0, 16);
const PW = "radny12345";
const FAULT_UNIT = "Komisja Awaria E2E";
const u: Record<string, string> = {};
const mp: Record<string, string> = {};
const units: Record<string, string> = {};
let savedSettings: { autoCloseDelaySec: number; openVoteWithoutQuorum: boolean; firstVoteFinalOpen: boolean; deputyAutoMinutes: number | null } | null = null;
let savedToggles: { key: string; enabled: boolean }[] = [];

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
type Who = Awaited<ReturnType<typeof login>>;
const email = (k: string) => `vl-${k}-${RUN}@test.local`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const people: Record<string, Who> = {};
let op!: Who;

async function setFeatures(map: Record<string, boolean>) {
  for (const [key, enabled] of Object.entries(map))
    await prisma.featureToggle.upsert({ where: { key }, create: { key, enabled }, update: { enabled, pendingDisable: false } });
  await sleep(1100);
}
const present = (meetingId: string, keys: string[], status: "PRESENT" | "ABSENT" = "PRESENT") =>
  op.req("POST", `/api/meetings/${meetingId}/attendance/bulk`, { status, participantIds: keys.map((k) => mp[`${meetingId}:${k}`]) });
async function create(meetingId: string, title: string, extra: object = {}) {
  const r = await op.req("POST", `/api/meetings/${meetingId}/votes`, { title, type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", ...extra });
  expect(r.status, r.text).toBe(200);
  return r.json as { voteId: string; voteIds: string[]; number: number | null };
}
async function openVote(meetingId: string, title: string, extra: object = {}) {
  const { voteId } = await create(meetingId, title, extra);
  const o = await op.req("POST", `/api/votes/${voteId}/open`);
  expect(o.status, o.text).toBe(200);
  return voteId;
}
const close = async (id: string) => { const r = await op.req("POST", `/api/votes/${id}/close`); expect(r.status, r.text).toBe(200); };
const cast = (k: string, id: string, body: object) => people[k].req("POST", `/api/votes/${id}/cast`, body);
const getVote = (id: string) => prisma.vote.findUniqueOrThrow({ where: { id }, include: { options: { orderBy: { order: "asc" } }, roster: true, _count: { select: { ballots: true, secretMarkers: true } } } });
const closedAudits = (id: string) => prisma.auditLog.count({ where: { action: "VOTE_CLOSED", metadata: { path: ["voteId"], equals: id } } });

test.beforeAll(async () => {
  const s = await prisma.settings.findUniqueOrThrow({ where: { id: "singleton" } });
  savedSettings = { autoCloseDelaySec: s.autoCloseDelaySec, openVoteWithoutQuorum: s.openVoteWithoutQuorum, firstVoteFinalOpen: s.firstVoteFinalOpen, deputyAutoMinutes: s.deputyAutoMinutes };
  await prisma.settings.update({ where: { id: "singleton" }, data: { autoCloseDelaySec: 0, openVoteWithoutQuorum: true, firstVoteFinalOpen: false, deputyAutoMinutes: null } });
  savedToggles = await prisma.featureToggle.findMany({ select: { key: true, enabled: true } });
  await setFeatures({ jointCommittees: true, packageVotes: true, polls: true, deputies: true });
  await prisma.user.create({ data: { email: OP, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Głosowań", role: "OPERATOR" } });
  for (let i = 1; i <= 6; i++)
    u[`m${i}`] = (await prisma.user.create({ data: { email: email(`m${i}`), passwordHash: await bcrypt.hash(PW, 4), firstName: `Radny${i}`, lastName: `Głos${i}`, role: "PARTICIPANT" } })).id;
  // Rada: 6 osób z prawem głosu, kworum: więcej niż połowa (4).
  await prisma.meeting.create({ data: { id: MID, number: `G/${RUN}`, name: "Sesja głosowań", scheduledAt: new Date(), openedAt: new Date(), status: "IN_PROGRESS", quorumRule: "MORE_THAN_HALF" } });
  for (let i = 1; i <= 6; i++)
    mp[`${MID}:m${i}`] = (await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: u[`m${i}`], hasVotingRight: true } })).id;
  // Komisje: Alfa (m1-m3), Beta (m3-m5; m3 w obu), komisja z wymuszoną awarią (m6).
  await prisma.orgUnit.deleteMany({ where: { name: FAULT_UNIT } });
  units.alfa = (await prisma.orgUnit.create({ data: { name: `Komisja Alfa ${RUN}`, kind: "COMMITTEE", members: { create: ["m1", "m2", "m3"].map((k) => ({ userId: u[k] })) } } })).id;
  units.beta = (await prisma.orgUnit.create({ data: { name: `Komisja Beta ${RUN}`, kind: "COMMITTEE", members: { create: ["m3", "m4", "m5"].map((k) => ({ userId: u[k] })) } } })).id;
  units.fault = (await prisma.orgUnit.create({ data: { name: FAULT_UNIT, kind: "COMMITTEE", members: { create: [{ userId: u.m6 }] } } })).id;
  await prisma.meeting.create({ data: { id: MC, number: `K/${RUN}`, name: "Wspólne posiedzenie komisji", scheduledAt: new Date(), openedAt: new Date(), status: "IN_PROGRESS", quorumRule: "AT_LEAST_HALF" } });
});

test.afterAll(async () => {
  if (savedSettings) await prisma.settings.update({ where: { id: "singleton" }, data: savedSettings }).catch(() => {});
  await prisma.featureToggle.deleteMany({ where: { key: { notIn: savedToggles.map((t) => t.key) } } });
  for (const t of savedToggles) await prisma.featureToggle.update({ where: { key: t.key }, data: { enabled: t.enabled, pendingDisable: false } });
  await prisma.meeting.deleteMany({ where: { id: { in: [MID, MC] } } });
  await prisma.orgUnit.deleteMany({ where: { id: { in: Object.values(units) } } });
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.$disconnect();
});

test("partia komisji: jedna transakcja, awaria drugiej nie otwiera pierwszej, osobne karty i wyniki", async ({ browser }) => {
  op = await login(browser, OP, "operator12345");
  for (let i = 1; i <= 6; i++) people[`m${i}`] = await login(browser, email(`m${i}`), PW);
  const link = await op.req("POST", `/api/meetings/${MC}/org-units`, { action: "link", orgUnitIds: [units.alfa, units.beta, units.fault] });
  expect(link.status, link.text).toBe(200);
  for (const r of await prisma.meetingParticipant.findMany({ where: { meetingId: MC } }))
    mp[`${MC}:${Object.entries(u).find(([, id]) => id === r.userId)![0]}`] = r.id;
  expect((await present(MC, ["m1", "m2", "m3", "m4", "m5", "m6"])).status).toBe(200);

  // „Utwórz i otwórz” z awarią drugiej komisji: żadna nie zostaje otwarta i nie dostaje numeru.
  const bad = await op.req("POST", `/api/meetings/${MC}/votes`, { title: "Opinia - awaria", type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", scopeMode: "SEPARATE", orgUnitIds: [units.alfa, units.fault], openImmediately: true });
  expect(bad.status, bad.text).toBe(500);
  expect(bad.text).toContain("nie otwarto");
  const badVotes = await prisma.vote.findMany({ where: { meetingId: MC, title: "Opinia - awaria" } });
  expect(badVotes).toHaveLength(2);
  for (const v of badVotes) expect(v).toMatchObject({ status: "READY", number: null, openedAt: null });
  expect(await prisma.voteRoster.count({ where: { voteId: { in: badVotes.map((v) => v.id) } } })).toBe(0);
  // Otwarcie przyciskiem: ta sama transakcja, ten sam wynik.
  expect((await op.req("POST", `/api/votes/${badVotes[0].id}/open`)).status).toBe(500);
  expect(await prisma.vote.count({ where: { meetingId: MC, status: "OPEN" } })).toBe(0);
  expect((await people.m1.req("GET", "/api/me/active-votes")).json.votes).toHaveLength(0);
  for (const v of badVotes) expect((await op.req("DELETE", `/api/votes/${v.id}`)).status).toBeLessThan(300);

  // Poprawna partia: wspólny moment otwarcia, kolejne numery, osobne karty dla osoby z obu komisji.
  const ok = await create(MC, "Opinia komisji", { scopeMode: "SEPARATE", orgUnitIds: [units.alfa, units.beta], openImmediately: true });
  expect(ok.voteIds).toHaveLength(2);
  const [va, vb] = await Promise.all(ok.voteIds.map(getVote));
  expect(va.status).toBe("OPEN");
  expect(vb.status).toBe("OPEN");
  expect(va.openedAt!.getTime()).toBe(vb.openedAt!.getTime());
  expect(new Set([va.number, vb.number]).size).toBe(2);
  expect(va.resultEligibleCount).toBe(3);
  expect(vb.resultEligibleCount).toBe(3);
  expect((await people.m3.req("GET", "/api/me/active-votes")).json.votes).toHaveLength(2);
  expect((await cast("m3", va.id, { choice: "YES" })).status).toBe(200);
  expect((await cast("m3", vb.id, { choice: "NO" })).status).toBe(200);
  expect((await cast("m4", va.id, { choice: "YES" })).status).toBe(403);
  for (const k of ["m1", "m2"]) expect((await cast(k, va.id, { choice: "YES" })).status).toBe(200);
  expect((await cast("m4", vb.id, { choice: "NO" })).status).toBe(200);
  await close(va.id);
  // Pierwsza zamknięta, druga trwa - osobne zamknięcie i wynik.
  expect((await getVote(vb.id)).status).toBe("OPEN");
  await close(vb.id);
  const [ra, rb] = await Promise.all([va.id, vb.id].map(getVote));
  expect(ra).toMatchObject({ resultYes: 3, resultNo: 0, resultPassed: true, resultQuorumMet: true });
  expect(rb).toMatchObject({ resultYes: 0, resultNo: 2, resultPassed: false, resultQuorumMet: true });

  // Wspólne rozstrzygnięcie: osoba z obu komisji liczona raz.
  const joint = await openVote(MC, "Wspólne stanowisko", { scopeMode: "JOINT", orgUnitIds: [units.alfa, units.beta] });
  expect((await getVote(joint)).resultEligibleCount).toBe(5);
  expect((await cast("m3", joint, { choice: "YES" })).status).toBe(200);
  expect((await cast("m3", joint, { choice: "YES" })).status).toBe(200);
  await close(joint);
  expect((await getVote(joint)).resultCastCount).toBe(1);
});

test("równoczesne otwarcia i dwuklik: jedno otwarcie, jeden numer, przygotowanie nie zużywa numeru", async () => {
  expect((await present(MID, ["m1", "m2", "m3", "m4", "m5", "m6"])).status).toBe(200);
  const a = await create(MID, "Wniosek A");
  const b = await create(MID, "Wniosek B");
  const c = await create(MID, "Wniosek C - pominięty");
  expect(a.number).toBeNull();
  const tries = await Promise.all([1, 2, 3].map(() => op.req("POST", `/api/votes/${a.voteId}/open`)));
  expect(tries.filter((t) => t.status === 200)).toHaveLength(1);
  for (const t of tries.filter((x) => x.status !== 200)) expect(t.status).toBe(409);
  const va = await getVote(a.voteId);
  expect(va.status).toBe("OPEN");
  expect(await prisma.auditLog.count({ where: { action: "VOTE_OPENED", metadata: { path: ["voteId"], equals: a.voteId } } })).toBe(1);
  // Inne głosowanie nie otworzy się równolegle.
  const other = await Promise.all([op.req("POST", `/api/votes/${b.voteId}/open`), op.req("POST", `/api/votes/${c.voteId}/open`)]);
  for (const t of other) expect(t.status).toBe(409);
  await close(a.voteId);
  // Pominięcie (bezprzedmiotowe) nie nadaje numeru; kolejne otwarte dostaje następny.
  await prisma.vote.update({ where: { id: c.voteId }, data: { status: "IRRELEVANT" } });
  expect((await op.req("POST", `/api/votes/${b.voteId}/open`)).status).toBe(200);
  expect((await getVote(b.voteId)).number).toBe(va.number! + 1);
  expect((await getVote(c.voteId)).number).toBeNull();
  await close(b.voteId);
  // Numery historyczne bez zmian po kolejnym otwarciu.
  expect((await getVote(a.voteId)).number).toBe(va.number);
});

test("zapis głosu: ponowienie, spóźnione żądanie, ostatni głos z zamknięciem, tajne potwierdzenie", async () => {
  const v = await openVote(MID, "Kolejność zapisu");
  const t0 = Date.now();
  // Dwuklik: dwa identyczne żądania - jeden głos.
  const dbl = await Promise.all([1, 2].map(() => cast("m1", v, { choice: "YES", requestId: "req-m1-aaaa", clientAt: t0 })));
  for (const r of dbl) expect(r.status, r.text).toBe(200);
  expect((await getVote(v))._count.ballots).toBe(1);
  // Zmiana wyboru, potem spóźnione ponowienie pierwszego żądania i starsze zagubione żądanie.
  expect((await cast("m1", v, { choice: "NO", requestId: "req-m1-bbbb", clientAt: t0 + 1000 })).status).toBe(200);
  const late = await cast("m1", v, { choice: "YES", requestId: "req-m1-aaaa", clientAt: t0 });
  expect(late.status).toBe(200);
  expect((await cast("m1", v, { choice: "ABSTAIN", requestId: "req-m1-zzzz", clientAt: t0 + 500 })).json.duplicate).toBe(true);
  expect((await prisma.ballot.findFirstOrThrow({ where: { voteId: v, userId: u.m1 } })).choice).toBe("NO");
  // Sprawdzenie stanu po utracie odpowiedzi.
  expect((await people.m1.req("GET", `/api/votes/${v}/cast?requestId=req-m1-bbbb`)).json).toMatchObject({ voted: true, recorded: true, status: "OPEN" });
  expect((await people.m2.req("GET", `/api/votes/${v}/cast?requestId=req-m2-xxxx`)).json).toMatchObject({ voted: false, recorded: false });
  expect((await cast("m2", v, { choice: "YES", requestId: "req-m2-xxxx", clientAt: t0 })).status).toBe(200);
  // Ostatni głos równocześnie z zamknięciem: albo policzony, albo odrzucony - nigdy „przyjęty poza wynikiem”.
  const [c3, cl] = await Promise.all([cast("m3", v, { choice: "YES", requestId: "req-m3-cccc", clientAt: t0 }), op.req("POST", `/api/votes/${v}/close`)]);
  expect(cl.status).toBe(200);
  const closed = await getVote(v);
  expect(closed.resultCastCount).toBe(closed._count.ballots);
  expect([200, 409]).toContain(c3.status);
  expect(closed._count.ballots).toBe(c3.status === 200 ? 3 : 2);
  // Spóźnione żądanie po zamknięciu: odmowa; ponowienie żądania przyjętego wcześniej - potwierdzenie.
  expect((await cast("m4", v, { choice: "YES", requestId: "req-m4-dddd", clientAt: Date.now() })).status).toBe(409);
  expect((await cast("m2", v, { choice: "YES", requestId: "req-m2-xxxx", clientAt: t0 })).status).toBe(200);
  expect(await closedAudits(v)).toBe(1);
  expect((await op.req("POST", `/api/votes/${v}/close`)).status).toBe(409);

  // Tajne: ponowienie tego samego żądania potwierdza bez drugiej karty, inne żądanie - odmowa.
  const s = await openVote(MID, "Tajne potwierdzenie", { visibility: "SECRET" });
  const s1 = await Promise.all([1, 2].map(() => cast("m1", s, { choice: "YES", requestId: "sec-m1-aaaa", clientAt: t0 })));
  for (const r of s1) expect(r.status, r.text).toBe(200);
  expect(s1.some((r) => r.json.duplicate)).toBe(true);
  expect(JSON.stringify(s1.map((r) => r.json))).not.toContain("YES");
  expect((await cast("m1", s, { choice: "NO", requestId: "sec-m1-bbbb", clientAt: t0 + 10 })).status).toBe(409);
  const sv = await getVote(s);
  expect(sv._count.secretMarkers).toBe(1);
  expect(sv.secretYes).toBe(1);
  expect(sv.secretNo).toBe(0);
  const st = (await people.m1.req("GET", `/api/votes/${s}/cast?requestId=sec-m1-aaaa`)).json;
  expect(st).toEqual({ status: "OPEN", voted: true, recorded: true });
  await close(s);
});

test("zerwane połączenie po zapisie: karta sprawdza stan i potwierdza bez drugiego głosu", async ({ browser }) => {
  const v = await openVote(MID, "Zerwane połączenie");
  const ui = await login(browser, email("m4"), PW);
  await ui.page.goto("/session");
  let delivered = 0;
  await ui.page.route((url) => url.pathname === `/api/votes/${v}/cast`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    delivered++;
    await route.fetch();
    await route.abort("connectionreset");
  });
  await ui.page.getByRole("button", { name: "Za", exact: true }).click({ timeout: 15_000 });
  await expect(ui.page.getByText("Głos zapisany").first()).toBeVisible({ timeout: 15_000 });
  await expect(ui.page.getByText("Głos odrzucony")).toHaveCount(0);
  expect(delivered).toBeGreaterThanOrEqual(1);
  expect(await prisma.ballot.count({ where: { voteId: v, userId: u.m4 } })).toBe(1);
  await ui.page.unroute((url) => url.pathname === `/api/votes/${v}/cast`);
  // Odmowa: inna wiadomość niż brak potwierdzenia.
  await close(v);
  await ui.ctx.close();
});

test("automatyczne zamknięcie: opóźnienie globalne, anulowanie, zmiana głosu, ręczne zamknięcie, bez podwójnego końca", async () => {
  await prisma.settings.update({ where: { id: "singleton" }, data: { autoCloseDelaySec: 3 } });
  expect((await op.req("PATCH", `/api/meetings/${MID}`, { autoCloseVotes: true })).status).toBe(200);
  await present(MID, ["m5", "m6"], "ABSENT");
  const v = await openVote(MID, "Auto z opóźnieniem");
  for (const k of ["m1", "m2", "m3"]) expect((await cast(k, v, { choice: "YES" })).status).toBe(200);
  expect((await getVote(v)).autoCloseAt).toBeNull();
  expect((await cast("m4", v, { choice: "NO" })).status).toBe(200);
  const started = (await getVote(v)).autoCloseAt;
  expect(started).not.toBeNull();
  // Operator widzi pozostały czas.
  const state = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  expect(state.votes.find((x: { id: string }) => x.id === v).autoCloseAt).toBe(started!.toISOString());
  // Uczestnik nie dostaje odliczania.
  expect(JSON.stringify((await people.m1.req("GET", "/api/me/session")).json ?? {})).not.toContain("autoCloseAt");
  // Nowa osoba obecna bez głosu: warunek przestaje zachodzić - odliczanie anulowane.
  await present(MID, ["m5"]);
  await expect.poll(async () => (await getVote(v)).autoCloseAt, { timeout: 5000 }).toBeNull();
  await sleep(3500);
  expect((await getVote(v)).status).toBe("OPEN");
  // Głos ostatniej osoby: odliczanie od nowa; przewidziana zmiana głosu w trakcie nie przerywa.
  expect((await cast("m5", v, { choice: "YES" })).status).toBe(200);
  expect((await getVote(v)).autoCloseAt).not.toBeNull();
  expect((await cast("m4", v, { choice: "YES" })).status).toBe(200);
  await expect.poll(async () => (await getVote(v)).status, { timeout: 8000 }).toBe("CLOSED");
  const done = await getVote(v);
  expect(done).toMatchObject({ resultYes: 5, resultNo: 0, resultCastCount: 5, autoCloseAt: null });
  await sleep(1500);
  expect(await closedAudits(v)).toBe(1);

  // Ręczne zamknięcie w trakcie odliczania: jedno zakończenie.
  const w = await openVote(MID, "Ręczne w trakcie odliczania");
  for (const k of ["m1", "m2", "m3", "m4", "m5"]) expect((await cast(k, w, { choice: "NO" })).status).toBe(200);
  expect((await getVote(w)).autoCloseAt).not.toBeNull();
  await close(w);
  await sleep(4000);
  expect(await closedAudits(w)).toBe(1);

  // Wyłączenie przełącznika w posiedzeniu anuluje odliczanie.
  const x = await openVote(MID, "Przełącznik wyłączony");
  for (const k of ["m1", "m2", "m3", "m4", "m5"]) expect((await cast(k, x, { choice: "YES" })).status).toBe(200);
  expect((await getVote(x)).autoCloseAt).not.toBeNull();
  expect((await op.req("PATCH", `/api/meetings/${MID}`, { autoCloseVotes: false })).status).toBe(200);
  expect((await getVote(x)).autoCloseAt).toBeNull();
  await sleep(3500);
  expect((await getVote(x)).status).toBe("OPEN");
  await close(x);

  // Opóźnienie 0: zamknięcie z ostatnim głosem. Sprawdzenie kworum i pusty zbiór - bez zamknięcia.
  await prisma.settings.update({ where: { id: "singleton" }, data: { autoCloseDelaySec: 0 } });
  expect((await op.req("PATCH", `/api/meetings/${MID}`, { autoCloseVotes: true })).status).toBe(200);
  const z = await openVote(MID, "Bez opóźnienia");
  for (const k of ["m1", "m2", "m3", "m4"]) expect((await cast(k, z, { choice: "YES" })).status).toBe(200);
  expect((await getVote(z)).status).toBe("OPEN");
  expect((await cast("m5", z, { choice: "YES" })).status).toBe(200);
  expect((await getVote(z)).status).toBe("CLOSED");
  const q = await openVote(MID, "Sprawdzenie kworum", { type: "QUORUM" });
  for (const k of ["m1", "m2", "m3", "m4", "m5", "m6"]) expect((await cast(k, q, {})).status).toBe(200);
  await sleep(1500);
  expect((await getVote(q)).status).toBe("OPEN");
  await close(q);
  await present(MID, ["m1", "m2", "m3", "m4", "m5", "m6"], "ABSENT");
  const e = await openVote(MID, "Nikt obecny");
  await sleep(1500);
  expect((await getVote(e)).status).toBe("OPEN");
  await close(e);
  expect((await op.req("PATCH", `/api/meetings/${MID}`, { autoCloseVotes: false })).status).toBe(200);
});

test("obliczenia: kworum osobno od wyniku, większości, wyłączenia, przekazanie głosu, ankieta, pakiet, lista", async () => {
  // Brak kworum (3 z 6, wymagane 4): wynik arytmetyczny bez skutecznego rozstrzygnięcia.
  await present(MID, ["m1", "m2", "m3"]);
  const nq = await openVote(MID, "Bez kworum");
  for (const k of ["m1", "m2", "m3"]) expect((await cast(k, nq, { choice: "YES" })).status).toBe(200);
  await close(nq);
  expect(await getVote(nq)).toMatchObject({ resultArithmetic: true, resultPassed: null, resultQuorumMet: false, resultYes: 3 });
  const st = (await op.req("GET", `/api/meetings/${MID}/state`)).json.votes.find((x: { id: string }) => x.id === nq);
  expect(st.figures).toMatchObject({ fullBody: 6, present: 3, eligible: 6, cards: 3, valid: 3, notVoted: 0, quorumRequired: 4, quorumMet: false, arithmetic: true, decision: null });
  // Otwarcie bez kworum zablokowane opcją globalną; sprawdzenie kworum zawsze możliwe.
  await prisma.settings.update({ where: { id: "singleton" }, data: { openVoteWithoutQuorum: false } });
  const blocked = await create(MID, "Zablokowane bez kworum");
  const bo = await op.req("POST", `/api/votes/${blocked.voteId}/open`);
  expect(bo.status).toBe(409);
  expect(bo.text).toContain("Brak kworum");
  expect((await getVote(blocked.voteId)).number).toBeNull();
  const qv = await openVote(MID, "Kworum", { type: "QUORUM" });
  for (const k of ["m1", "m2", "m3", "m4"]) expect((await cast(k, qv, {})).status).toBe(200);
  await close(qv);
  expect((await getVote(qv)).resultPassed).toBe(true);
  await prisma.settings.update({ where: { id: "singleton" }, data: { openVoteWithoutQuorum: true } });
  await present(MID, ["m1", "m2", "m3", "m4"]);

  // Większość bezwzględna pełnego składu (6 -> próg 4): 3 za przy 4 obecnych - odrzucono.
  const abs = await openVote(MID, "Bezwzględna składu", { majorityKind: "ABSOLUTE", majorityBase: "OF_FULL_BODY" });
  for (const k of ["m1", "m2", "m3"]) await cast(k, abs, { choice: "YES" });
  await cast("m4", abs, { choice: "ABSTAIN" });
  await close(abs);
  expect(await getVote(abs)).toMatchObject({ resultPassed: false, resultArithmetic: false, resultQuorumMet: true });
  // 2/3 głosujących: 3 za, 1 przeciw (4 -> próg 3) - przyjęto; wstrzymanie w zwykłej nie liczy się.
  const two = await openVote(MID, "Dwie trzecie", { majorityKind: "QUALIFIED_TWO_THIRDS", majorityBase: "OF_VOTERS" });
  for (const k of ["m1", "m2", "m3"]) await cast(k, two, { choice: "YES" });
  await cast("m4", two, { choice: "NO" });
  await close(two);
  expect((await getVote(two)).resultPassed).toBe(true);
  const simple = await openVote(MID, "Zwykła z wstrzymaniami");
  await cast("m1", simple, { choice: "YES" });
  for (const k of ["m2", "m3", "m4"]) await cast(k, simple, { choice: "ABSTAIN" });
  await close(simple);
  expect((await getVote(simple)).resultPassed).toBe(true);

  // Wyłączenie z głosowania: bez wpływu na pełny skład (domyślnie) albo pomniejszające podstawę.
  for (const reduce of [false, true]) {
    const ex = await create(MID, `Wyłączenie ${reduce ? "pomniejsza" : "nie pomniejsza"}`, { majorityKind: "ABSOLUTE", majorityBase: "OF_FULL_BODY", exclusionsReduceBase: reduce });
    expect((await op.req("PATCH", `/api/votes/${ex.voteId}/exclusions`, { participantId: mp[`${MID}:m1`], excluded: true })).status).toBe(200);
    expect((await op.req("POST", `/api/votes/${ex.voteId}/open`)).status).toBe(200);
    expect((await cast("m1", ex.voteId, { choice: "YES" })).status).toBe(403);
    // Wyłączenia po otwarciu są zablokowane (kolejność z otwarciem).
    expect((await op.req("PATCH", `/api/votes/${ex.voteId}/exclusions`, { participantId: mp[`${MID}:m2`], excluded: true })).status).toBeGreaterThanOrEqual(400);
    for (const k of ["m2", "m3", "m4"]) await cast(k, ex.voteId, { choice: "YES" });
    await close(ex.voteId);
    const r = await getVote(ex.voteId);
    expect(r.resultEligibleCount).toBe(5);
    expect(r.resultFullBodyCount).toBe(6);
    // 3 za. Bez pomniejszania: próg 4 z 6 - odrzucono; z pomniejszaniem: próg 3 z 5 - przyjęto.
    expect(r.resultPassed).toBe(reduce);
  }

  // Przekazanie głosu: zastępca głosuje z miejsca członka, miejsce liczone raz i widoczne w liczbach.
  expect((await op.req("PATCH", `/api/meeting-participants/${mp[`${MID}:m6`]}`, { deputyForUserId: u.m5 })).status).toBe(200);
  expect((await op.req("PATCH", `/api/meeting-participants/${mp[`${MID}:m6`]}`, { seatHandover: true })).status).toBe(200);
  await present(MID, ["m6"]);
  const dep = await openVote(MID, "Z zastępcą");
  const dv = await getVote(dep);
  expect(dv.resultFullBodyCount).toBe(5);
  expect((dv.openParams as { represented: number }).represented).toBe(1);
  expect((await cast("m5", dep, { choice: "YES" })).status).toBe(403);
  expect((await cast("m6", dep, { choice: "NO" })).status).toBe(200);
  await close(dep);
  expect((await getVote(dep)).resultNo).toBe(1);
  expect((await op.req("PATCH", `/api/meeting-participants/${mp[`${MID}:m6`]}`, { deputyForUserId: null })).status).toBe(200);

  // Ankieta: bez rozstrzygnięcia. Pakiet: rozstrzygnięcie po pozycjach. Lista: wskazania i próg.
  const poll = await openVote(MID, "Ankieta", { type: "LIST", pollMode: true, options: [{ label: "Wtorek" }, { label: "Środa" }], minSelections: 1, maxSelections: 1 });
  const pollOpts = (await getVote(poll)).options;
  for (const k of ["m1", "m2", "m3"]) await cast(k, poll, { selectedOptionIds: [pollOpts[0].id] });
  await close(poll);
  expect((await getVote(poll)).resultPassed).toBeNull();
  const pkg = await openVote(MID, "Pakiet poprawek", { type: "PACKAGE", options: [{ label: "Poprawka 1" }, { label: "Poprawka 2" }] });
  const po = (await getVote(pkg)).options;
  for (const k of ["m1", "m2", "m3"]) await cast(k, pkg, { packageChoices: [{ optionId: po[0].id, choice: "YES" }, { optionId: po[1].id, choice: "NO" }] });
  await close(pkg);
  const pr = await getVote(pkg);
  expect(pr.resultPassed).toBeNull();
  expect(pr.options.map((o) => o.resultPassed)).toEqual([true, false]);
  const list = await openVote(MID, "Wybór na listę", { type: "LIST", majorityKind: "ABSOLUTE", majorityBase: "OF_VOTERS", options: [{ label: "Kandydat A" }, { label: "Kandydat B" }], minSelections: 1, maxSelections: 1 });
  const lo = (await getVote(list)).options;
  for (const k of ["m1", "m2", "m3"]) await cast(k, list, { selectedOptionIds: [lo[0].id] });
  await cast("m4", list, { selectedOptionIds: [lo[1].id] });
  await close(list);
  const lr = await getVote(list);
  expect(lr.resultPassed).toBe(true);
  expect(lr.options.map((o) => o.resultCount)).toEqual([3, 1]);

  // Tajne z „Obecny”: karta oddana, bez ważnego głosu - osobno od wstrzymania i braku głosu.
  const sec = await openVote(MID, "Tajne z obecnym", { visibility: "SECRET" });
  await cast("m1", sec, { choice: "YES" });
  await cast("m2", sec, { choice: "ABSTAIN" });
  await cast("m3", sec, { invalid: true });
  await close(sec);
  const sf = (await op.req("GET", `/api/meetings/${MID}/state`)).json.votes.find((x: { id: string }) => x.id === sec).figures;
  // Obecnych 5 (m1-m4 i m6 po zakończeniu zastępstwa): 3 karty, 2 ważne, 1 „Obecny”, 2 bez głosu.
  expect(sf).toMatchObject({ cards: 3, valid: 2, abstain: 1, invalid: 1, notVoted: 2, present: 5 });
});

test("podstawowe głosowanie bez opcjonalnych modułów i opcji", async () => {
  const all = Object.fromEntries((await prisma.featureToggle.findMany()).map((t) => [t.key, false]));
  await setFeatures({ ...all, jointCommittees: false, deputies: false, packageVotes: false, polls: false, booth: false, votePin: false, proxyCast: false });
  try {
    const v = await openVote(MID, "Zwykła uchwała");
    for (const k of ["m1", "m2", "m3"]) expect((await cast(k, v, { choice: "YES" })).status).toBe(200);
    await cast("m4", v, { choice: "NO" });
    await close(v);
    expect(await getVote(v)).toMatchObject({ status: "CLOSED", resultYes: 3, resultNo: 1, resultPassed: true, resultQuorumMet: true });
    const s = await openVote(MID, "Zwykłe tajne", { visibility: "SECRET" });
    for (const k of ["m1", "m2", "m3", "m4"]) expect((await cast(k, s, { choice: "NO" })).status).toBe(200);
    await close(s);
    expect((await getVote(s)).resultPassed).toBe(false);
    const panel = await op.req("GET", `/meetings/${MID}`);
    expect(panel.status).toBe(200);
  } finally {
    await prisma.featureToggle.deleteMany({ where: { key: { notIn: savedToggles.map((t) => t.key) } } });
    for (const t of savedToggles) await prisma.featureToggle.update({ where: { key: t.key }, data: { enabled: t.enabled, pendingDisable: false } });
    await setFeatures({ jointCommittees: true, packageVotes: true, polls: true, deputies: true });
  }
});
