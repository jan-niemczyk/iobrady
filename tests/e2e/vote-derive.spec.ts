import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Etap 5/8: kopiowanie, reasumpcja i korekty. Oryginał, kopia i reasumpcja w posiedzeniu trzech
 * komisji (wyłączenia, zmiana zastępcy), karty tajne, kabina, PIN i pakiet, seria reasumpcji,
 * przerwanie, ponowienie, anulowanie, konflikt, korekta większości i opisu, zależność projektu
 * uchwały oraz zasada dwóch ekranów (rozstrzygnięcie tylko u operatora i przewodniczącego).
 * Przełącza moduły instalacji - projekt „global-state”.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/vote-derive.spec.ts --no-deps
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP = `vd-op-${RUN}@test.local`;
const MC = `vdc${RUN}`.slice(0, 16);
const MID = `vdr${RUN}`.slice(0, 16);
const PW = "radny12345";
const u: Record<string, string> = {};
const mp: Record<string, string> = {};
const units: Record<string, string> = {};
let savedToggles: { key: string; enabled: boolean }[] = [];
let savedDeputyMinutes: number | null = null;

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
const email = (k: string) => `vd-${k}-${RUN}@test.local`;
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
  return r.json as { voteId: string; voteIds: string[] };
}
const open = async (id: string) => { const r = await op.req("POST", `/api/votes/${id}/open`); expect(r.status, r.text).toBe(200); };
const close = async (id: string) => { const r = await op.req("POST", `/api/votes/${id}/close`); expect(r.status, r.text).toBe(200); };
const cast = (k: string, id: string, choice: string) => people[k].req("POST", `/api/votes/${id}/cast`, { choice });
async function derive(id: string, kind: "COPY" | "RESUMPTION" | "RETRY") {
  const r = await op.req("POST", `/api/votes/${id}/derive`, { kind });
  expect(r.status, r.text).toBe(200);
  return r.json as { voteId: string; differences: string[] };
}
const getVote = (id: string) => prisma.vote.findUniqueOrThrow({ where: { id }, include: { options: { orderBy: { order: "asc" } }, roster: true, ballots: true, pinAuths: true, corrections: true } });
const excludedIn = async (meetingId: string, voteId: string) =>
  (await prisma.meetingParticipant.findMany({ where: { meetingId, excludedFromVoteIds: { has: voteId } }, select: { userId: true } })).map((x) => x.userId).sort();
const stateVote = async (meetingId: string, id: string) => ((await op.req("GET", `/api/meetings/${meetingId}/state`)).json.votes as { id: string }[]).find((v) => v.id === id) as any; // eslint-disable-line @typescript-eslint/no-explicit-any

test.beforeAll(async () => {
  savedToggles = await prisma.featureToggle.findMany({ select: { key: true, enabled: true } });
  savedDeputyMinutes = (await prisma.settings.findUniqueOrThrow({ where: { id: "singleton" } })).deputyAutoMinutes;
  await prisma.settings.update({ where: { id: "singleton" }, data: { deputyAutoMinutes: null } });
  await setFeatures({ jointCommittees: true, packageVotes: true, polls: true, deputies: true, booth: true, votePin: true });
  await prisma.user.create({ data: { email: OP, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Reasumpcji", role: "OPERATOR" } });
  for (const k of ["m1", "m2", "m3", "m4", "m5", "m6", "d1"])
    u[k] = (await prisma.user.create({ data: { email: email(k), passwordHash: await bcrypt.hash(PW, 4), firstName: k === "d1" ? "Zastępca" : `Radny${k.slice(1)}`, lastName: `Reas${k}`, role: "PARTICIPANT" } })).id;
  // Trzy komisje: Alfa (m1-m3), Beta (m3-m4), Gamma (m5-m6); d1 - zastępca m2.
  units.alfa = (await prisma.orgUnit.create({ data: { name: `Komisja Alfa R ${RUN}`, kind: "COMMITTEE", members: { create: ["m1", "m2", "m3"].map((k) => ({ userId: u[k] })) } } })).id;
  units.beta = (await prisma.orgUnit.create({ data: { name: `Komisja Beta R ${RUN}`, kind: "COMMITTEE", members: { create: ["m3", "m4"].map((k) => ({ userId: u[k] })) } } })).id;
  units.gamma = (await prisma.orgUnit.create({ data: { name: `Komisja Gamma R ${RUN}`, kind: "COMMITTEE", members: { create: ["m5", "m6"].map((k) => ({ userId: u[k] })) } } })).id;
  await prisma.meeting.create({ data: { id: MC, number: `KR/${RUN}`, name: "Wspólne posiedzenie trzech komisji", scheduledAt: new Date(), openedAt: new Date(), status: "IN_PROGRESS", quorumRule: "AT_LEAST_HALF" } });
  // Rada: m1-m6 (pełny skład 6), m1 przewodniczy.
  await prisma.meeting.create({ data: { id: MID, number: `RR/${RUN}`, name: "Sesja reasumpcji", scheduledAt: new Date(), openedAt: new Date(), status: "IN_PROGRESS", quorumRule: "MORE_THAN_HALF" } });
  for (let i = 1; i <= 6; i++)
    mp[`${MID}:m${i}`] = (await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: u[`m${i}`], hasVotingRight: true, isChairperson: i === 1 } })).id;
});

test.afterAll(async () => {
  await prisma.featureToggle.deleteMany({ where: { key: { notIn: savedToggles.map((t) => t.key) } } });
  for (const t of savedToggles) await prisma.featureToggle.update({ where: { key: t.key }, data: { enabled: t.enabled, pendingDisable: false } });
  await prisma.settings.update({ where: { id: "singleton" }, data: { deputyAutoMinutes: savedDeputyMinutes } }).catch(() => {});
  // Powiązania reasumpcji blokują usunięcie źródła - najpierw zrywamy łańcuchy testowe.
  await prisma.vote.updateMany({ where: { meetingId: { in: [MID, MC] } }, data: { sourceVoteId: null } });
  await prisma.resolutionDraft.deleteMany({ where: { period: `vd-${RUN}` } });
  await prisma.meeting.deleteMany({ where: { id: { in: [MID, MC] } } });
  await prisma.orgUnit.deleteMany({ where: { id: { in: Object.values(units) } } });
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.$disconnect();
});

test("trzy komisje: oryginał, kopia i reasumpcja - ustawienia, organ, wyłączenia, zmiana zastępcy", async ({ browser }) => {
  op = await login(browser, OP, "operator12345");
  for (const k of ["m1", "m2", "m3", "m4", "m5", "m6", "d1"]) people[k] = await login(browser, email(k), PW);
  expect((await op.req("POST", `/api/meetings/${MC}/org-units`, { action: "link", orgUnitIds: [units.alfa, units.beta, units.gamma] })).status).toBe(200);
  for (const r of await prisma.meetingParticipant.findMany({ where: { meetingId: MC } }))
    mp[`${MC}:${Object.entries(u).find(([, id]) => id === r.userId)![0]}`] = r.id;
  // Zastępca m2 w posiedzeniu (na razie bez przejęcia miejsca).
  mp[`${MC}:d1`] = (await prisma.meetingParticipant.create({ data: { meetingId: MC, userId: u.d1, hasVotingRight: true, deputyForUserId: u.m2 } })).id;
  expect((await present(MC, ["m1", "m2", "m3", "m4", "m5", "m6", "d1"])).status).toBe(200);
  const item = await prisma.agendaItem.create({ data: { meetingId: MC, order: 1, number: "3", title: "Opinia do projektu" } });
  const draft = await prisma.resolutionDraft.create({ data: { number: `D/${RUN}`, seq: 1, period: `vd-${RUN}`, year: 2026, title: "Projekt R", proposer: "Burmistrz", submittedAt: new Date() } });
  const ver = await prisma.resolutionDraftVersion.create({ data: { draftId: draft.id, version: 2, title: "Projekt R v2", content: "", justification: "" } });

  // Osobne rozstrzygnięcia trzech komisji (jedna partia), z punktem, opisem i parametrami.
  const batch = await create(MC, "Opinia komisji", {
    description: "Opis głosowania", agendaItemId: item.id, scopeMode: "SEPARATE", orgUnitIds: [units.alfa, units.beta, units.gamma],
    majorityKind: "ABSOLUTE", majorityBase: "OF_FULL_BODY", exclusionsReduceBase: true, firstVoteFinal: true,
  });
  expect(batch.voteIds).toHaveLength(3);
  const ids = await prisma.vote.findMany({ where: { id: { in: batch.voteIds } }, select: { id: true, orgUnitIds: true, batchId: true } });
  const A = ids.find((v) => v.orgUnitIds[0] === units.alfa)!;
  await prisma.vote.update({ where: { id: A.id }, data: { draftVersionId: ver.id } });
  expect((await op.req("PATCH", `/api/votes/${A.id}/exclusions`, { participantId: mp[`${MC}:m1`], excluded: true })).status).toBe(200);

  // Kopia pozycji przygotowanej: samodzielna, bez partii, z wyłączeniem.
  const preCopy = await derive(A.id, "COPY");
  const pc = await getVote(preCopy.voteId);
  expect([pc.status, pc.batchId, pc.sourceVoteId, pc.orgUnitIds]).toEqual(["READY", null, null, [units.alfa]]);
  expect(await excludedIn(MC, pc.id)).toEqual([u.m1]);
  // Reasumpcja wymaga zakończonego głosowania; ponowienie - przerwanego.
  expect((await op.req("POST", `/api/votes/${A.id}/derive`, { kind: "RESUMPTION" })).status).toBe(400);
  expect((await op.req("POST", `/api/votes/${A.id}/derive`, { kind: "RETRY" })).status).toBe(400);
  expect((await op.req("DELETE", `/api/votes/${pc.id}`)).status).toBe(200);

  await open(A.id); // otwiera całą partię
  expect((await cast("m2", A.id, "YES")).status).toBe(200);
  expect((await cast("m3", A.id, "YES")).status).toBe(200);
  for (const v of ids) await close(v.id);
  const orig = await getVote(A.id);
  expect(orig.resultPassed).toBe(true);
  expect(orig.roster.find((r) => r.userId === u.m1)?.excludedFromVote).toBe(true);

  // Zmiana zastępcy po głosowaniu: d1 przejmuje miejsce m2.
  expect((await op.req("PATCH", `/api/meeting-participants/${mp[`${MC}:d1`]}`, { seatHandover: true })).status).toBe(200);

  const copy = await derive(A.id, "COPY");
  const res = await derive(A.id, "RESUMPTION");
  for (const d of [copy, res]) expect(d.differences.some((x) => x.includes("Reasm2") && x.includes("Zastępca"))).toBe(true);
  const c = await getVote(copy.voteId);
  const r = await getVote(res.voteId);
  for (const v of [c, r]) {
    expect(v.status).toBe("READY");
    expect([v.number, v.openedAt, v.closedAt, v.resultPassed, v.resultYes, v.batchId, v.scopeLabel]).toEqual([null, null, null, null, null, null, null]);
    expect([v.ballots.length, v.roster.length, v.pinAuths.length]).toEqual([0, 0, 0]);
    expect(v.orgUnitIds).toEqual([units.alfa]); // jedna komisja, nie wszystkie
    expect([v.agendaItemId, v.description, v.majorityKind, v.majorityBase, v.exclusionsReduceBase, v.firstVoteFinal, v.visibility])
      .toEqual([item.id, "Opis głosowania", "ABSOLUTE", "OF_FULL_BODY", true, true, "OPEN"]);
    expect(await excludedIn(MC, v.id)).toEqual([u.m1]);
  }
  expect([c.sourceVoteId, c.sourceKind, c.draftVersionId, c.title]).toEqual([null, null, null, "Opinia komisji"]);
  expect([r.sourceVoteId, r.sourceKind, r.draftVersionId, r.title]).toEqual([A.id, "RESUMPTION", ver.id, "Reasumpcja: Opinia komisji"]);
  // Oryginał bez zmian; źródła reasumpcji nie można usunąć.
  const after = await getVote(A.id);
  expect([after.number, after.status, after.resultPassed, after.resultYes]).toEqual([orig.number, "CLOSED", true, 2]);
  expect((await op.req("DELETE", `/api/votes/${A.id}`)).status).toBe(409);
  // Reasumpcja głosuje bieżącym składem: d1 za m2, m1 nadal wyłączony.
  await open(r.id);
  expect((await cast("m2", r.id, "YES")).status).toBe(403);
  expect((await cast("m1", r.id, "YES")).status).toBe(403);
  expect((await cast("d1", r.id, "NO")).status).toBe(200);
  await close(r.id);
  const rr = await getVote(r.id);
  expect(rr.roster.find((x) => x.userId === u.d1)?.seatRole).toBe("ACTING");
  // Panel operatora: powiązanie i wynik stosowany.
  const sr = await stateVote(MC, r.id);
  expect([sr.sourceKind, sr.sourceNumber]).toEqual(["RESUMPTION", orig.number]);
});

test("karty tajne, kabina, PIN, pakiet i lista: ustawienia przenoszone, PIN bez starego kodu", async () => {
  await present(MID, ["m1", "m2", "m3", "m4", "m5", "m6"]);
  const secret = await create(MID, "Tajne z PIN", { visibility: "SECRET", pinRequired: true, pinCode: "4321", boothMode: true, firstVoteFinal: false });
  const cs = await derive(secret.voteId, "COPY");
  expect(cs.differences).toContain("Wymagany nowy PIN - ustaw go przed otwarciem.");
  const s = await getVote(cs.voteId);
  expect([s.visibility, s.boothMode, s.pinRequired, s.pinCode, s.firstVoteFinal]).toEqual(["SECRET", true, true, null, false]);
  const o = await op.req("POST", `/api/votes/${s.id}/open`);
  expect([o.status, o.text]).toEqual([400, "Ustaw PIN przed otwarciem."]);
  expect((await op.req("PATCH", `/api/votes/${s.id}`, { pinRequired: true, pinCode: "5678" })).status).toBe(200);
  await open(s.id);
  expect((await op.req("POST", `/api/votes/${s.id}/cancel`)).status).toBe(200);

  // Kabina wyłączona w instalacji: kopia bez kabiny, z informacją dla operatora.
  await setFeatures({ booth: false });
  const nb = await derive(secret.voteId, "COPY");
  expect(nb.differences).toContain("Tryb kotarkowy pominięty - funkcja jest wyłączona.");
  expect((await getVote(nb.voteId)).boothMode).toBe(false);
  await setFeatures({ booth: true });

  const pkg = await create(MID, "Pakiet poprawek", { type: "PACKAGE", requireAllPositions: false, options: [
    { label: "Poprawka A", positionNumber: "I", description: "Opis A" }, { label: "Poprawka B", positionNumber: "II", description: "Opis B" }, { label: "Poprawka C", positionNumber: "III", description: null },
  ] });
  const pc = await getVote((await derive(pkg.voteId, "COPY")).voteId);
  expect(pc.requireAllPositions).toBe(false);
  expect(pc.options.map((x) => [x.label, x.positionNumber, x.description])).toEqual([["Poprawka A", "I", "Opis A"], ["Poprawka B", "II", "Opis B"], ["Poprawka C", "III", null]]);
  // Formularz edycji dostaje pełne dane pakietu (opisy pozycji, wymóg wszystkich pozycji).
  const sp = await stateVote(MID, pc.id);
  expect([sp.requireAllPositions, sp.options[0].description]).toEqual([false, "Opis A"]);

  const list = await create(MID, "Wybór członków", { type: "LIST", minSelections: 1, maxSelections: 2, options: [{ label: "Kandydat 1" }, { label: "Kandydat 2" }, { label: "Kandydat 3" }] });
  const lc = await getVote((await derive(list.voteId, "COPY")).voteId);
  expect([lc.type, lc.minSelections, lc.maxSelections, lc.options.map((x) => x.label)]).toEqual(["LIST", 1, 2, ["Kandydat 1", "Kandydat 2", "Kandydat 3"]]);
  // Przygotowane pozycje testu nie przeszkadzają kolejnemu.
  for (const id of [cs.voteId, nb.voteId, pc.id, lc.id, secret.voteId, pkg.voteId, list.voteId]) await prisma.vote.deleteMany({ where: { id, status: "READY" } });
});

test("seria reasumpcji: przerwanie, ponowienie, anulowanie, konflikt, korekta większości i opisu, dwa ekrany", async () => {
  const draft = await prisma.resolutionDraft.create({ data: { number: `DR/${RUN}`, seq: 2, period: `vd-${RUN}`, year: 2026, title: "Projekt reasumowany", proposer: "Komisja", submittedAt: new Date() } });
  const draftStatus = async () => prisma.resolutionDraft.findUniqueOrThrow({ where: { id: draft.id }, select: { status: true, finalVoteId: true } });

  // V0: przyjęto (2 za, 1 przeciw); projekt wskazuje V0 jako głosowanie końcowe.
  const v0 = (await create(MID, "Uchwała w sprawie R")).voteId;
  await open(v0);
  await cast("m1", v0, "YES"); await cast("m2", v0, "YES"); await cast("m3", v0, "NO");
  await close(v0);
  await prisma.resolutionDraft.update({ where: { id: draft.id }, data: { finalVoteId: v0, status: "ADOPTED" } });

  // Przygotowana i usunięta reasumpcja nie zmienia wyniku.
  const tmp = (await derive(v0, "RESUMPTION")).voteId;
  expect((await op.req("DELETE", `/api/votes/${tmp}`)).status).toBe(200);
  expect(await draftStatus()).toEqual({ status: "ADOPTED", finalVoteId: v0 });

  // R1: odrzucono - skuteczna reasumpcja zmienia wynik stosowany.
  const r1 = (await derive(v0, "RESUMPTION")).voteId;
  await open(r1);
  await cast("m1", r1, "YES"); await cast("m2", r1, "NO"); await cast("m3", r1, "NO");
  await close(r1);
  expect(await draftStatus()).toEqual({ status: "REJECTED", finalVoteId: r1 });
  expect((await stateVote(MID, v0)).resumption).toMatchObject({ effective: false, conflict: null });
  expect((await stateVote(MID, r1)).resumption).toMatchObject({ effective: true });

  // R2 (reasumpcja R1) przerwana - bez zmiany; ponowienie techniczne nadal jest reasumpcją R1.
  const r2 = (await derive(r1, "RESUMPTION")).voteId;
  await open(r2);
  await cast("m1", r2, "YES");
  expect((await op.req("POST", `/api/votes/${r2}/interrupt`)).status).toBe(200);
  expect(await draftStatus()).toEqual({ status: "REJECTED", finalVoteId: r1 });
  const r2b = (await derive(r2, "RETRY")).voteId;
  const r2bv = await getVote(r2b);
  expect([r2bv.sourceVoteId, r2bv.sourceKind, r2bv.ballots.length]).toEqual([r1, "RESUMPTION", 0]);
  // Anulowanie ponowienia: obowiązuje poprzednie skuteczne rozstrzygnięcie (R1).
  await open(r2b);
  expect((await op.req("POST", `/api/votes/${r2b}/cancel`)).status).toBe(200);
  expect(await draftStatus()).toEqual({ status: "REJECTED", finalVoteId: r1 });

  // R3 (druga skuteczna reasumpcja w serii): przyjęto.
  const r3 = (await derive(r1, "RESUMPTION")).voteId;
  await open(r3);
  await cast("m1", r3, "YES"); await cast("m2", r3, "YES"); await cast("m3", r3, "NO");
  await close(r3);
  expect(await draftStatus()).toEqual({ status: "ADOPTED", finalVoteId: r3 });

  // Korekta większości R3: zachowane głosy, podstawa z migawki (pełny skład 6) - odrzucono.
  const fix = await op.req("POST", `/api/votes/${r3}/recompute-majority`, { majorityKind: "ABSOLUTE", majorityBase: "OF_FULL_BODY" });
  expect([fix.status, fix.json?.passed]).toEqual([200, false]);
  const r3v = await getVote(r3);
  expect([r3v.resultYes, r3v.resultNo, r3v.resultPassed, r3v.majorityKind]).toEqual([2, 1, false, "ABSOLUTE"]);
  expect(r3v.corrections).toHaveLength(1);
  expect(r3v.corrections[0]).toMatchObject({ kind: "MAJORITY", before: { majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", resultPassed: true }, after: { majorityKind: "ABSOLUTE", majorityBase: "OF_FULL_BODY", resultPassed: false, base: { fullBody: 6 } }, userName: "Operator Reasumpcji" });
  expect(await draftStatus()).toEqual({ status: "REJECTED", finalVoteId: r3 });
  // Dawne głosowania bez zmian.
  expect((await getVote(r1)).resultPassed).toBe(false);
  expect((await getVote(v0)).resultPassed).toBe(true);

  // Korekta opisu zakończonego głosowania: historia bez nadpisania wyniku.
  expect((await op.req("PATCH", `/api/votes/${v0}`, { title: "Uchwała w sprawie R (poprawiony tytuł)" })).status).toBe(200);
  const v0v = await getVote(v0);
  expect(v0v.corrections.map((x) => [x.kind, x.before, x.after])).toEqual([["DESCRIPTION", { title: "Uchwała w sprawie R" }, { title: "Uchwała w sprawie R (poprawiony tytuł)" }]]);
  expect(v0v.resultPassed).toBe(true);

  // Konflikt: druga skuteczna reasumpcja tego samego głosowania (R4 obok R3) - wynik bez zmian.
  const r4 = (await derive(r1, "RESUMPTION")).voteId;
  await open(r4);
  await cast("m1", r4, "YES"); await cast("m2", r4, "YES");
  await close(r4);
  expect(await draftStatus()).toEqual({ status: "REJECTED", finalVoteId: r3 });
  const s4 = await stateVote(MID, r4);
  expect(s4.resumption.conflict.numbers.sort()).toEqual([(await getVote(r3)).number, (await getVote(r4)).number].sort());

  // Dwa ekrany: przewodniczący widzi rozstrzygnięcie i reasumpcję; radny i ekran sali - bez rozstrzygnięcia i historii.
  const ch = await people.m1.req("GET", `/api/chairperson/${MID}`);
  expect(ch.status).toBe(200);
  expect(ch.json.lastClosedVote.resumptionOf).toBe((await getVote(r1)).number);
  expect(ch.json.lastClosedVote.resultPassed).toBe(true);
  for (const k of ["m2", "m4"]) {
    const sess = await people[k].req("GET", `/api/me/session?m=${MID}`);
    expect(sess.status).toBe(200);
    expect(sess.text).not.toMatch(/"resultPassed":(true|false)|corrections|resumption|Wynik stosowany/);
  }
  const disp = await people.m2.req("GET", `/api/display/${MID}`);
  expect(disp.text).not.toMatch(/"resultPassed":(true|false)|corrections|resumption/);

  // Panel operatora: powiązania, konflikt, historia korekt; „Reasumpcja” otwiera edycję nowej pozycji.
  await op.page.goto(`/meetings/${MID}`);
  await expect(op.page.getByText(/Konflikt reasumpcji/).first()).toBeVisible();
  await expect(op.page.getByText(/Korekta większości .*zwykła głosujących → bezwzględna pełnego składu; przyjęto → odrzucono/)).toBeVisible();
  await expect(op.page.getByText(/Korekta opisu .*tytuł/)).toBeVisible();
  await expect(op.page.getByText(`Reasumpcja głosowania nr ${(await getVote(v0)).number}`)).toBeVisible();
  const before = await prisma.vote.count({ where: { meetingId: MID } });
  const row = op.page.locator("li.list-group-item", { hasText: "Uchwała w sprawie R (poprawiony tytuł)" }).first();
  await row.getByRole("button", { name: "Reasumpcja", exact: true }).click();
  await expect(op.page.getByText("Przygotowano reasumpcję.")).toBeVisible();
  await expect(op.page.locator(".modal.show, [role=dialog]").first()).toBeVisible();
  expect(await prisma.vote.count({ where: { meetingId: MID } })).toBe(before + 1);
});
