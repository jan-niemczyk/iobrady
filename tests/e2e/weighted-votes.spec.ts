import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Rozdz. 24: głosy ważone i głosowanie odmienne z każdej akcji (art. 411³ KSH).
 * Moduł i opcja wyłączone - bez wag; wagi miejsc, migawka przy otwarciu, kworum i większość od
 * sum wag albo liczby osób, podział głosów jawny i tajny, raporty, CSV, karta uczestnika.
 * Zmienia przełączniki modułów - projekt „global-state”.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/weighted-votes.spec.ts --no-deps
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP = `wv-op-${RUN}@test.local`;
const MID = `wv${RUN}`.slice(0, 16);
const PW = "akcjonariusz1";
const u: Record<string, string> = {};
const mp: Record<string, string> = {};
// Akcje: a 600, b 300, c 50, d 50 (razem 1000).
const W: Record<string, number> = { a: 600, b: 300, c: 50, d: 50 };
let savedSettings: { autoCloseDelaySec: number; openVoteWithoutQuorum: boolean; firstVoteFinalOpen: boolean } | null = null;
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
    const body = await r.body();
    const text = body.toString("utf8");
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* tekst */ }
    return { status: r.status(), json, text, body };
  };
  return { ctx, page, req };
}
type Who = Awaited<ReturnType<typeof login>>;
const email = (k: string) => `wv-${k}-${RUN}@test.local`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const people: Record<string, Who> = {};
let op!: Who;

async function setFeatures(map: Record<string, boolean>) {
  for (const [key, enabled] of Object.entries(map))
    await prisma.featureToggle.upsert({ where: { key }, create: { key, enabled }, update: { enabled, pendingDisable: false } });
  await sleep(1100);
}
const present = (keys: string[], status: "PRESENT" | "ABSENT" = "PRESENT") =>
  op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status, participantIds: keys.map((k) => mp[k]) });
async function create(title: string, extra: object = {}) {
  return op.req("POST", `/api/meetings/${MID}/votes`, { title, type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", ...extra });
}
async function openVote(title: string, extra: object = {}) {
  const r = await create(title, extra);
  expect(r.status, r.text).toBe(200);
  const o = await op.req("POST", `/api/votes/${r.json.voteId}/open`);
  expect(o.status, o.text).toBe(200);
  return r.json.voteId as string;
}
const close = async (id: string) => { const r = await op.req("POST", `/api/votes/${id}/close`); expect(r.status, r.text).toBe(200); };
const cast = (k: string, id: string, body: object) => people[k].req("POST", `/api/votes/${id}/cast`, body);
const getVote = (id: string) => prisma.vote.findUniqueOrThrow({ where: { id }, include: { roster: true, ballots: true } });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rw = (v: { resultWeights: unknown }) => v.resultWeights as any;

test.beforeAll(async () => {
  const s = await prisma.settings.findUniqueOrThrow({ where: { id: "singleton" } });
  savedSettings = { autoCloseDelaySec: s.autoCloseDelaySec, openVoteWithoutQuorum: s.openVoteWithoutQuorum, firstVoteFinalOpen: s.firstVoteFinalOpen };
  await prisma.settings.update({ where: { id: "singleton" }, data: { autoCloseDelaySec: 0, openVoteWithoutQuorum: true, firstVoteFinalOpen: false } });
  savedToggles = await prisma.featureToggle.findMany({ select: { key: true, enabled: true } });
  await setFeatures({ weightedVotes: false, splitVoting: false });
  await prisma.user.create({ data: { email: OP, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Zgromadzenia", role: "OPERATOR" } });
  for (const k of Object.keys(W))
    u[k] = (await prisma.user.create({ data: { email: email(k), passwordHash: await bcrypt.hash(PW, 4), firstName: `Akcjonariusz${k.toUpperCase()}`, lastName: `Spółki${k.toUpperCase()}`, role: "PARTICIPANT" } })).id;
  await prisma.meeting.create({ data: { id: MID, number: `WZ/${RUN}`, name: "Zwyczajne walne zgromadzenie", scheduledAt: new Date(), openedAt: new Date(), status: "IN_PROGRESS", quorumRule: "MORE_THAN_HALF" } });
  for (const k of Object.keys(W))
    mp[k] = (await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: u[k], hasVotingRight: true } })).id;
});

test.afterAll(async () => {
  if (savedSettings) await prisma.settings.update({ where: { id: "singleton" }, data: savedSettings }).catch(() => {});
  await prisma.featureToggle.deleteMany({ where: { key: { notIn: savedToggles.map((t) => t.key) } } });
  for (const t of savedToggles) await prisma.featureToggle.update({ where: { key: t.key }, data: { enabled: t.enabled, pendingDisable: false } });
  await prisma.meeting.deleteMany({ where: { id: MID } });
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.$disconnect();
});

test("moduł wyłączony: bez wag w głosowaniu i przy uczestnikach", async ({ browser }) => {
  op = await login(browser, OP, "operator12345");
  for (const k of Object.keys(W)) people[k] = await login(browser, email(k), PW);
  expect((await create("Ważone bez modułu", { weighted: true })).status).toBe(403);
  expect((await op.req("PATCH", `/api/meeting-participants/${mp.a}`, { voteWeight: 600 })).status).toBe(403);
  // Zwykła rada działa bez modułu: zwykłe głosowanie, waga 1.
  expect((await present(["a", "b", "c", "d"])).status).toBe(200);
  const id = await openVote("Zwykłe bez wag");
  for (const k of ["a", "b", "c"]) expect((await cast(k, id, { choice: "YES" })).status).toBe(200);
  expect((await cast("d", id, { split: { yes: 1, no: 0, abstain: 0 } })).status).toBe(400);
  await close(id);
  const v = await getVote(id);
  expect(v).toMatchObject({ weighted: false, resultYes: 3, resultWeights: null });
  const page = await op.req("GET", `/meetings/${MID}/participants`);
  expect(page.text).not.toContain("Waga głosu:");
});

test("wagi miejsc, większość od sum wag, kworum od wag albo osób", async () => {
  await setFeatures({ weightedVotes: true });
  for (const [k, w] of Object.entries(W)) expect((await op.req("PATCH", `/api/meeting-participants/${mp[k]}`, { voteWeight: w })).status).toBe(200);
  expect((await op.req("PATCH", `/api/meeting-participants/${mp.a}`, { voteWeight: 0 })).status).toBe(400);
  // Podział głosów bez opcji: odrzucony już przy tworzeniu.
  expect((await create("Podział bez opcji", { weighted: true, splitVoting: true })).status).toBe(403);
  // Waga tylko dla głosowania za/przeciw/wstrzymuję się.
  const list = await create("Lista ważona", { type: "LIST", weighted: true, majorityKind: "ABSOLUTE", options: [{ label: "Kandydat A" }, { label: "Kandydat B" }], minSelections: 1, maxSelections: 1 });
  expect(list.status).toBe(400);
  expect(list.text).toContain("za, przeciw, wstrzymuję się");

  // 3 osoby za (400 głosów), 1 przeciw (600 głosów): większość od wag - nie przechodzi.
  const id = await openVote("Uchwała o podziale zysku", { weighted: true, majorityKind: "ABSOLUTE" });
  const opened = await getVote(id);
  expect(Object.fromEntries(opened.roster.map((r) => [Object.entries(u).find(([, x]) => x === r.userId)![0], r.weight]))).toEqual(W);
  // Zmiana wagi w trakcie nie zmienia migawki.
  expect((await op.req("PATCH", `/api/meeting-participants/${mp.d}`, { voteWeight: 5000 })).status).toBe(200);
  expect((await cast("a", id, { choice: "NO" })).status).toBe(200);
  for (const k of ["b", "c", "d"]) expect((await cast(k, id, { choice: "YES" })).status).toBe(200);
  const me = await people.a.req("GET", "/api/me/active-votes");
  expect(me.json.votes[0].vote).toMatchObject({ weighted: true, splitVoting: false, myWeight: 600 });
  await close(id);
  const v = await getVote(id);
  expect(v).toMatchObject({ resultYes: 3, resultNo: 1, resultPassed: false, resultQuorumMet: true });
  expect(rw(v)).toMatchObject({ yes: 400, no: 600, abstain: 0, cast: 1000, split: 0, fullBody: 1000, fullBodyPresent: 1000, threshold: 501, majorityByWeight: true, quorumByWeight: true });
  expect((await op.req("PATCH", `/api/meeting-participants/${mp.d}`, { voteWeight: 50 })).status).toBe(200);

  // Większość od liczby osób: ten sam rozkład przechodzi.
  const byPeople = await openVote("Większość od osób", { weighted: true, majorityKind: "ABSOLUTE", majorityByWeight: false });
  expect((await cast("a", byPeople, { choice: "NO" })).status).toBe(200);
  for (const k of ["b", "c", "d"]) expect((await cast(k, byPeople, { choice: "YES" })).status).toBe(200);
  await close(byPeople);
  expect(await getVote(byPeople)).toMatchObject({ resultPassed: true });

  // Kworum: obecni b, c, d - 3 z 4 osób, ale 400 z 1000 głosów.
  expect((await present(["a"], "ABSENT")).status).toBe(200);
  const qw = await openVote("Kworum od wag", { weighted: true });
  for (const k of ["b", "c", "d"]) expect((await cast(k, qw, { choice: "YES" })).status).toBe(200);
  await close(qw);
  expect(await getVote(qw)).toMatchObject({ resultQuorumMet: false });
  const qp = await openVote("Kworum od osób", { weighted: true, quorumByWeight: false });
  for (const k of ["b", "c", "d"]) expect((await cast(k, qp, { choice: "YES" })).status).toBe(200);
  await close(qp);
  expect(await getVote(qp)).toMatchObject({ resultQuorumMet: true });
  expect((await present(["a"])).status).toBe(200);
});

test("głosowanie odmienne z każdej akcji: jawne i tajne, walidacja, raporty", async () => {
  await setFeatures({ splitVoting: true });
  // Podział wymaga wag; większość od osób jest wtedy niemożliwa.
  const forced = await create("Podział z większością od osób", { weighted: true, splitVoting: true, majorityByWeight: false });
  expect(forced.status).toBe(400);
  expect(forced.text).toContain("od sumy wag");

  // Jawne: a dzieli 100/200/300, b cały za, c podział całości na jedną odpowiedź = zwykły głos, d nie głosuje.
  const id = await openVote("Zatwierdzenie sprawozdania", { weighted: true, splitVoting: true, majorityKind: "ABSOLUTE" });
  expect((await cast("a", id, { split: { yes: 400, no: 300, abstain: 0 } })).status).toBe(400);
  expect((await cast("a", id, { split: { yes: 0, no: 0, abstain: 0 } })).status).toBe(400);
  expect((await cast("a", id, { split: { yes: 1.5, no: 0, abstain: 0 } })).status).toBe(400);
  expect((await cast("a", id, { split: { yes: 100, no: 200, abstain: 300 } })).status).toBe(200);
  expect((await cast("b", id, { choice: "YES" })).status).toBe(200);
  expect((await cast("c", id, { split: { yes: 0, no: 50, abstain: 0 } })).status).toBe(200);
  const mine = await people.a.req("GET", "/api/me/active-votes");
  expect(mine.json.votes[0].vote).toMatchObject({ myWeight: 600, mySplit: { yes: 100, no: 200, abstain: 300 }, myChoice: null, alreadyVoted: true });
  // Zmiana głosu: podzielony na zwykły i z powrotem.
  expect((await cast("a", id, { choice: "NO" })).status).toBe(200);
  expect((await cast("a", id, { split: { yes: 100, no: 200, abstain: 300 } })).status).toBe(200);
  await close(id);
  const v = await getVote(id);
  const ba = v.ballots.find((b) => b.userId === u.a)!;
  expect(ba).toMatchObject({ choice: null, weight: 600, splitYes: 100, splitNo: 200, splitAbstain: 300 });
  expect(v.ballots.find((b) => b.userId === u.c)).toMatchObject({ choice: "NO" });
  // Osoby: za 1 (b), przeciw 1 (c); a głosowała (udział), ale bez jednego wyboru.
  expect(v).toMatchObject({ resultYes: 1, resultNo: 1, resultAbstain: 0, resultCastCount: 3, resultPassed: false });
  expect(rw(v)).toMatchObject({ yes: 400, no: 250, abstain: 300, cast: 950, split: 1, threshold: 476 });

  // Raport jednostkowy: znacznik „dz.”, waga przy osobie, sumy wag; PDF z serwera.
  const rd = await op.req("GET", `/api/votes/${id}/participant-report`);
  expect(rd.status, rd.text).toBe(200);
  const persons = rd.json.groups.flatMap((g: { people: unknown[] }) => g.people);
  expect(persons.find((p: { firstName: string }) => p.firstName === "AkcjonariuszA")).toMatchObject({ mark: "dz.", weight: 600, split: { yes: 100, no: 200, abstain: 300 } });
  expect(rd.json.weights).toMatchObject({ yes: 400, no: 250, abstain: 300, cast: 950 });
  expect(rd.json.weightParts.join(" ")).toContain("GŁOSY ZA - 400");
  const pdf = await op.req("GET", `/api/votes/${id}/participant-report?format=pdf`);
  expect(pdf.status).toBe(200);
  expect(pdf.body.subarray(0, 4).toString()).toBe("%PDF");
  const csv = await op.req("GET", `/api/votes/${id}/report.csv`);
  expect(csv.text).toContain("dz.");
  expect(csv.text).toContain("Głosy za (wagi)");

  // Tajne: rozkład wag tylko w licznikach, bez treści na karcie.
  const sid = await openVote("Wybór biegłego rewidenta", { weighted: true, splitVoting: true, visibility: "SECRET" });
  expect((await cast("a", sid, { split: { yes: 500, no: 100, abstain: 0 } })).status).toBe(200);
  expect((await cast("b", sid, { choice: "NO" })).status).toBe(200);
  expect((await cast("c", sid, { split: { yes: 50, no: 0, abstain: 0 } })).status).toBe(200);
  expect((await cast("a", sid, { choice: "YES" })).status).toBeGreaterThanOrEqual(400);
  const sMine = await people.a.req("GET", "/api/me/active-votes");
  expect(sMine.json.votes[0].vote.mySplit).toBeNull();
  const live = await getVote(sid);
  expect(live.ballots).toHaveLength(0);
  await close(sid);
  const sv = await getVote(sid);
  expect(sv).toMatchObject({ resultYes: 1, resultNo: 1, resultCastCount: 3 });
  expect(rw(sv)).toMatchObject({ yes: 550, no: 400, abstain: 0, cast: 950, split: 1 });
  const srd = await op.req("GET", `/api/votes/${sid}/participant-report`);
  const sPersons = srd.json.groups.flatMap((g: { people: { mark?: string; split?: unknown }[] }) => g.people);
  expect(sPersons.some((p: { split?: unknown }) => p.split)).toBe(false);
  expect(sPersons.some((p: { mark?: string }) => p.mark === "dz.")).toBe(false);

  // Raport z głosowań (PDF, DOCX), protokół i zestawienie CSV posiedzenia.
  for (const f of ["pdf", "docx"]) {
    const r = await op.req("GET", `/api/meetings/${MID}/votes-report?format=${f}`);
    expect(r.status, `${f}: ${r.status}`).toBe(200);
  }
  for (const f of ["pdf", "docx"]) {
    const prot = await op.req("GET", `/api/meetings/${MID}/protocol/export?format=${f}`);
    expect(prot.status, `${f}: ${prot.text.slice(0, 200)}`).toBe(200);
  }
  const all = await op.req("GET", `/api/meetings/${MID}/reports/votes.csv`);
  expect(all.text).toContain("Głosy za (wagi)");
  // Ekran sali po zamknięciu: sumy wag.
  const st = await op.req("GET", `/api/meetings/${MID}/state`);
  expect(st.status).toBe(200);
});

test("karta uczestnika: podział głosów w przeglądarce", async () => {
  const id = await openVote("Udzielenie absolutorium", { weighted: true, splitVoting: true });
  const { page } = people.a;
  await page.goto("/session");
  await expect(page.locator("[data-my-weight]")).toContainText("600");
  await page.getByRole("button", { name: "Podziel głosy" }).click();
  await page.fill("#split-yes", "250");
  await page.fill("#split-no", "350");
  await page.fill("#split-abstain", "100");
  await expect(page.getByRole("button", { name: "Oddaj podzielone głosy" })).toBeDisabled();
  await page.fill("#split-abstain", "0");
  await page.getByRole("button", { name: "Oddaj podzielone głosy" }).click();
  await expect(page.locator("[data-my-split]")).toContainText("za 250, przeciw 350, wstrzymuję się 0");
  const b = (await getVote(id)).ballots.find((x) => x.userId === u.a);
  expect(b).toMatchObject({ choice: null, splitYes: 250, splitNo: 350, splitAbstain: 0 });
  // Uczestnik z wagą 1 nie dostaje pola podziału.
  await prisma.meetingParticipant.update({ where: { id: mp.d }, data: { voteWeight: 1 } });
  await close(id);
  const id2 = await openVote("Zmiana statutu", { weighted: true, splitVoting: true });
  await people.d.page.goto("/session");
  await expect(people.d.page.locator("[data-my-weight]")).toContainText("1");
  await expect(people.d.page.getByRole("button", { name: "Podziel głosy" })).toHaveCount(0);
  await close(id2);
});
