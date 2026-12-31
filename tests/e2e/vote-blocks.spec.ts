import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Etap 6/8: bloki głosowań i bezprzedmiotowość. Blok z kilku niekolejnych punktów i ad hoc, jeden
 * punkt w dwóch blokach, kolejność po odświeżeniu, przenoszenie, duplikat, ustawienia hurtowe, stan
 * prowadzenia niezależny od punktów; powiązania (przyjęcie i odrzucenie), cykl, sprzeczność, źródło
 * niejednoznaczne, dwie przyczyny, ręczne przywrócenie, korekta, reasumpcja po dalszych głosowaniach,
 * konflikt, kopia bloku, raport z filtrem bloku, widok publiczny; moduł wyłączony: podstawowy planer i wybory.
 * Przełącza moduły instalacji - projekt „global-state”.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/vote-blocks.spec.ts --no-deps
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP = `vb-op-${RUN}@test.local`;
const MID = `vb${RUN}`.slice(0, 16);
const PW = "radny12345";
const u: Record<string, string> = {};
const mp: Record<string, string> = {};
const items: Record<string, string> = {};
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
const email = (k: string) => `vb-${k}-${RUN}@test.local`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const people: Record<string, Who> = {};
let op!: Who;

async function setFeatures(map: Record<string, boolean>) {
  for (const [key, enabled] of Object.entries(map))
    await prisma.featureToggle.upsert({ where: { key }, create: { key, enabled }, update: { enabled, pendingDisable: false } });
  await sleep(1100);
}
async function create(title: string, extra: object = {}) {
  const r = await op.req("POST", `/api/meetings/${MID}/votes`, { title, type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", ...extra });
  expect(r.status, r.text).toBe(200);
  return r.json.voteId as string;
}
const open = async (id: string) => { const r = await op.req("POST", `/api/votes/${id}/open`); expect(r.status, r.text).toBe(200); };
const close = async (id: string) => { const r = await op.req("POST", `/api/votes/${id}/close`); expect(r.status, r.text).toBe(200); };
const cast = (k: string, id: string, choice: string) => people[k].req("POST", `/api/votes/${id}/cast`, { choice });
/** Przeprowadza głosowanie: yes osób za, reszta z trzech przeciw. */
async function run(id: string, yes: number) {
  await open(id);
  for (const [i, k] of ["m1", "m2", "m3"].entries()) expect((await cast(k, id, i < yes ? "YES" : "NO")).status).toBe(200);
  await close(id);
}
const status = async (id: string) => (await prisma.vote.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
const order = async (seriesId: string) => (await prisma.vote.findMany({ where: { seriesId }, orderBy: { seriesPos: "asc" }, select: { id: true } })).map((v) => v.id);
const links = (id: string, adopted: string[], rejected: string[] = [], note?: string) => op.req("PUT", `/api/votes/${id}/irrelevance`, { adopted, rejected, note });
const stateVote = async (id: string) => ((await op.req("GET", `/api/meetings/${MID}/state`)).json.votes as { id: string }[]).find((v) => v.id === id) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
const block = async (title: string, voteIds: string[], description?: string) => {
  const r = await op.req("POST", `/api/meetings/${MID}/vote-series`, { title, kind: "SERIES", voteIds, description });
  expect(r.status, r.text).toBe(200);
  return r.json.seriesId as string;
};

test.beforeAll(async () => {
  savedToggles = await prisma.featureToggle.findMany({ select: { key: true, enabled: true } });
  await setFeatures({ voteBlocks: true, elections: true, packageVotes: true });
  await prisma.user.create({ data: { email: OP, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Bloków", role: "OPERATOR" } });
  for (let i = 1; i <= 3; i++)
    u[`m${i}`] = (await prisma.user.create({ data: { email: email(`m${i}`), passwordHash: await bcrypt.hash(PW, 4), firstName: `Radny${i}`, lastName: `Blok${i}`, role: "PARTICIPANT" } })).id;
  await prisma.meeting.create({ data: { id: MID, number: `B/${RUN}`, name: "Sesja bloków", scheduledAt: new Date(), openedAt: new Date(), status: "IN_PROGRESS", quorumRule: "MORE_THAN_HALF", publicEnabled: true } });
  for (let i = 1; i <= 3; i++)
    mp[`m${i}`] = (await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: u[`m${i}`], hasVotingRight: true } })).id;
  for (const [i, k] of ["p1", "p2", "p3"].entries())
    items[k] = (await prisma.agendaItem.create({ data: { meetingId: MID, order: i + 1, number: String(i + 1), title: `Punkt ${i + 1}` } })).id;
  await prisma.meeting.update({ where: { id: MID }, data: { currentAgendaItemId: items.p1 } });
});
const presentAll = () => op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status: "PRESENT", participantIds: Object.values(mp) });

test.afterAll(async () => {
  await prisma.featureToggle.deleteMany({ where: { key: { notIn: savedToggles.map((t) => t.key) } } });
  for (const t of savedToggles) await prisma.featureToggle.update({ where: { key: t.key }, data: { enabled: t.enabled, pendingDisable: false } });
  await prisma.vote.updateMany({ where: { meetingId: MID }, data: { sourceVoteId: null } });
  await prisma.meeting.deleteMany({ where: { id: MID } });
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.$disconnect();
});

test("blok: kilka punktów i ad hoc, kolejność po odświeżeniu, przenoszenie, duplikat, ustawienia hurtowe, stan prowadzenia", async ({ browser }) => {
  op = await login(browser, OP, "operator12345");
  for (const k of ["m1", "m2", "m3"]) people[k] = await login(browser, email(k), PW);
  expect((await presentAll()).status).toBe(200);
  const a = await create("A pkt 1", { agendaItemId: items.p1 });
  const b = await create("B pkt 2", { agendaItemId: items.p2 });
  const c = await create("C pkt 3", { agendaItemId: items.p3 });
  const d = await create("D pkt 1", { agendaItemId: items.p1 });
  const e = await create("E ad hoc", { adHoc: true, contextLabel: "Wniosek formalny" });
  // Niekolejne punkty i ad hoc w jednym bloku; dwa głosowania z punktu 1 w różnych blokach.
  const x = await block("Blok X", [c, a, e], "Poprawki do budżetu");
  const y = await block("Blok Y", [b, d]);
  expect(await order(x)).toEqual([c, a, e]);
  expect((await prisma.voteSeries.findUniqueOrThrow({ where: { id: x } })).description).toBe("Poprawki do budżetu");
  // Przed wskazaną pozycją; do innego bloku na wskazane miejsce.
  expect((await op.req("POST", `/api/vote-series/${x}/items`, { action: "move", voteId: e, index: 0 })).status).toBe(200);
  expect(await order(x)).toEqual([e, c, a]);
  expect((await op.req("POST", `/api/vote-series/${x}/items`, { action: "move", voteId: a, toSeriesId: y, index: 1 })).status).toBe(200);
  expect([await order(x), await order(y)]).toEqual([[e, c], [b, a, d]]);
  // Kolejność po odświeżeniu: formularz edycji serii dostaje seriesPos.
  const st = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  const yVotes = (st.votes as { id: string; seriesId: string; seriesPos: number }[]).filter((v) => v.seriesId === y).sort((p, q) => p.seriesPos - q.seriesPos).map((v) => v.id);
  expect(yVotes).toEqual([b, a, d]);
  // Duplikat ląduje tuż po oryginale; ustawienia hurtowe dla przygotowanych.
  const dup = await op.req("POST", `/api/vote-series/${y}/items`, { action: "duplicate", voteId: a });
  expect(dup.status, dup.text).toBe(200);
  expect(await order(y)).toEqual([b, a, dup.json.voteId, d]);
  const bulk = await op.req("POST", `/api/vote-series/${y}/bulk`, { visibility: "SECRET", majorityKind: "ABSOLUTE" });
  expect([bulk.status, bulk.json.changed]).toEqual([200, 4]);
  expect((await prisma.vote.findMany({ where: { seriesId: y }, select: { visibility: true, majorityKind: true } })).every((v) => v.visibility === "SECRET" && v.majorityKind === "ABSOLUTE")).toBe(true);

  // Stan bloku: rozpoczęcie nie kończy punktu i nie otwiera głosowania; jeden prowadzony blok naraz.
  expect((await op.req("POST", `/api/vote-series/${x}/state`, { action: "start" })).status).toBe(200);
  expect((await op.req("POST", `/api/vote-series/${y}/state`, { action: "start" })).status).toBe(409);
  const m = await prisma.meeting.findUniqueOrThrow({ where: { id: MID }, include: { agenda: true } });
  expect(m.currentAgendaItemId).toBe(items.p1);
  expect(m.agenda.every((i) => i.status === "PENDING")).toBe(true);
  expect(await prisma.vote.count({ where: { meetingId: MID, status: "OPEN" } })).toBe(0);
  // W trakcie: zmiana kolejności wymaga świadomego włączenia.
  expect((await op.req("POST", `/api/vote-series/${x}/items`, { action: "move", voteId: c, index: 0 })).status).toBe(409);
  expect((await op.req("PATCH", `/api/vote-series/${x}`, { reorderUnlocked: true })).status).toBe(200);
  expect((await op.req("POST", `/api/vote-series/${x}/items`, { action: "move", voteId: c, index: 0 })).status).toBe(200);
  expect(await order(x)).toEqual([c, e]);
  // Przeprowadzone zostaje na swoim miejscu; edycja innych pozycji w trakcie głosowania.
  await open(c);
  expect((await op.req("PATCH", `/api/votes/${e}`, { title: "E ad hoc (zmienione)" })).status).toBe(200);
  for (const k of ["m1", "m2", "m3"]) await cast(k, c, "YES");
  await close(c);
  expect((await op.req("POST", `/api/vote-series/${x}/items`, { action: "move", voteId: c, index: 1 })).status).toBe(409);
  for (const [act, want] of [["pause", "PAUSED"], ["resume", "ACTIVE"], ["finish", "FINISHED"], ["resume", "ACTIVE"]] as const) {
    expect((await op.req("POST", `/api/vote-series/${x}/state`, { action: act })).status).toBe(200);
    expect((await prisma.voteSeries.findUniqueOrThrow({ where: { id: x } })).state).toBe(want);
  }
  expect((await op.req("POST", `/api/vote-series/${x}/state`, { action: "finish" })).status).toBe(200);
  expect((await prisma.vote.findUniqueOrThrow({ where: { id: c } })).seriesPos).toBe(1);
  // Panel: blok z opisem i stanem, przyciski pozycji.
  await op.page.goto(`/meetings/${MID}`);
  // Etap 7: blok to jedna pozycja listy; prowadzenie w osobnym widoku.
  const row = op.page.getByTestId("block-row").filter({ hasText: "Blok X" });
  await expect(row).toContainText(new RegExp(`zakończony - pozostało \\d+ z ${(await order(x)).length}`));
  await row.getByRole("button", { name: "Otwórz" }).click();
  await expect(op.page.getByTestId("block-remaining")).toBeVisible();
  await expect(op.page.getByRole("listbox", { name: "Pozycje bloku" }).getByRole("option")).toHaveCount((await order(x)).length);
});

test("bezprzedmiotowość: przyjęcie i odrzucenie, walidacja, dwie przyczyny, przywrócenie, korekta, reasumpcja, konflikt, kopia bloku", async () => {
  const src = await create("Źródło S", { agendaItemId: items.p2 });
  const t1 = await create("Cel T1", { agendaItemId: items.p2 });
  const t2 = await create("Cel T2", { agendaItemId: items.p3 });
  const r1 = await create("Cel odrzucenia R1", { agendaItemId: items.p3 });
  const done = await create("Cel już przeprowadzony", { agendaItemId: items.p3 });

  // Walidacja: wskazanie siebie, sprzeczność, źródło bez jednego rozstrzygnięcia, cykl.
  expect((await links(src, [src])).status).toBe(400);
  expect((await links(src, [t1], [t1])).status).toBe(409);
  const pkg = await create("Pakiet", { type: "PACKAGE", options: [{ label: "P1" }, { label: "P2" }] });
  expect((await links(pkg, [t1])).status).toBe(400);
  expect((await links(src, [t1, t2, done], [r1], "Uwaga prywatna")).status).toBe(200);
  expect((await links(t1, [src])).status).toBe(409);
  expect((await links(t2, [t1])).status).toBe(200);
  expect((await links(t1, [t2])).status).toBe(409); // t2 -> t1 -> t2

  // „Dalsze” głosowanie przeprowadzone, zanim reasumpcja zmieni wynik źródła.
  await run(done, 3);
  // Odrzucenie S: T1 i T2 zostają, R1 bezprzedmiotowe (reguła odwrotna); otwarcie zablokowane w API.
  await run(src, 1);
  expect([await status(t1), await status(t2), await status(r1)]).toEqual(["READY", "READY", "IRRELEVANT"]);
  const o = await op.req("POST", `/api/votes/${r1}/open`);
  expect(o.status).toBe(409);
  expect(o.text).toContain("bezprzedmiotowa");
  const sr1 = await stateVote(r1);
  expect(sr1.irrelevance.causes.map((c: { outcome: string; sourceNumber: number }) => [c.outcome, c.sourceNumber])).toEqual([["REJECTED", (await prisma.vote.findUniqueOrThrow({ where: { id: src } })).number]]);
  expect((await stateVote(src)).irrelevance.links.note).toBe("Uwaga prywatna");

  // Reasumpcja S po dalszych głosowaniach: przyjęto - T1 i T2 bezprzedmiotowe, R1 wraca, przeprowadzone: konflikt.
  const res = (await op.req("POST", `/api/votes/${src}/derive`, { kind: "RESUMPTION" })).json.voteId as string;
  await run(res, 3);
  expect([await status(t1), await status(t2), await status(r1), await status(done)]).toEqual(["IRRELEVANT", "IRRELEVANT", "READY", "CLOSED"]);
  expect((await stateVote(done)).irrelevance.conflict).toBe(true);
  expect((await prisma.vote.findUniqueOrThrow({ where: { id: done } })).resultYes).toBe(3);

  // Dwie przyczyny T2 (S przyjęte, drugie źródło przyjęte): usunięcie jednej nie odblokowuje.
  const s2 = await create("Źródło S2", { agendaItemId: items.p3 });
  expect((await links(s2, [t2])).status).toBe(200);
  // S2: jeden głos za, bez przeciwnych - zwykła większość spełniona.
  await open(s2);
  expect((await cast("m1", s2, "YES")).status).toBe(200);
  await close(s2);
  expect((await stateVote(t2)).irrelevance.causes).toHaveLength(2);
  expect((await links(src, [t1, done], [r1], "Uwaga prywatna")).status).toBe(200);
  expect(await status(t2)).toBe("IRRELEVANT");
  // Ręczne przywrócenie bez uzasadnienia; decyzja zostaje po kolejnym przeliczeniu.
  expect((await op.req("POST", `/api/votes/${t2}/irrelevant`, { irrelevant: false })).status).toBe(200);
  expect(await status(t2)).toBe("READY");
  const other = await create("Inne", { adHoc: true });
  await run(other, 2);
  expect(await status(t2)).toBe("READY");
  // Ręczne oznaczenie i przywrócenie zwykłej pozycji.
  const plain = await create("Zwykła", { adHoc: true });
  expect((await op.req("POST", `/api/votes/${plain}/irrelevant`, { irrelevant: true })).status).toBe(200);
  expect(await status(plain)).toBe("IRRELEVANT");
  expect((await op.req("POST", `/api/votes/${plain}/irrelevant`, { irrelevant: false })).status).toBe(200);
  expect([await status(plain), (await prisma.vote.findUniqueOrThrow({ where: { id: plain } })).irrelevantManual]).toEqual(["READY", null]);

  // Korekta większości S2 (bezwzględna pełnego składu: 1 z 3) - odrzucenie, skutki przeliczone.
  const fix = await op.req("POST", `/api/votes/${s2}/recompute-majority`, { majorityKind: "ABSOLUTE", majorityBase: "OF_FULL_BODY" });
  expect([fix.status, fix.json.passed]).toEqual([200, false]);
  // S2 odrzucone: T2 ma decyzję operatora (przywrócone), T1 nadal bezprzedmiotowe przez S.
  expect([await status(t1), await status(t2)]).toEqual(["IRRELEVANT", "READY"]);
  // Anulowanie nie jest rozstrzygnięciem.
  const s3 = await create("Źródło S3", { adHoc: true });
  const t3 = await create("Cel T3", { adHoc: true });
  expect((await links(s3, [], [t3])).status).toBe(200);
  await open(s3);
  expect((await op.req("POST", `/api/votes/${s3}/cancel`)).status).toBe(200);
  expect(await status(t3)).toBe("READY");

  // Kopia bloku: powiązania tylko między nowymi ID, zewnętrzne pominięte i wskazane.
  const k1 = await create("K1", { agendaItemId: items.p1 });
  const k2 = await create("K2", { agendaItemId: items.p1 });
  const ext = await create("Zewnętrzna", { agendaItemId: items.p2 });
  expect((await links(k1, [k2, ext])).status).toBe(200);
  const kb = await block("Blok K", [k1, k2]);
  const cp = await op.req("POST", `/api/vote-series/${kb}/copy`);
  expect(cp.status, cp.text).toBe(200);
  const [n1, n2] = cp.json.voteIds as string[];
  expect(cp.json.skippedLinks).toHaveLength(1);
  expect(cp.json.skippedLinks[0]).toContain("Zewnętrzna");
  const nl = await prisma.voteIrrelevance.findMany({ where: { sourceVoteId: { in: [n1, n2] } } });
  expect(nl.map((l) => [l.sourceVoteId, l.targetVoteId])).toEqual([[n1, n2]]);
  expect(await order(cp.json.seriesId)).toEqual([n1, n2]);

  // Raport z filtrem bloku i wersja wewnętrzna; widok publiczny i radny bez nieodbytych pozycji.
  const rep = await op.req("GET", `/api/meetings/${MID}/votes-report?blok=${kb}&format=docx`);
  expect(rep.status).toBe(200);
  const sess = await people.m1.req("GET", `/api/me/session?m=${MID}`);
  expect(sess.text).not.toMatch(/irrelevance|Bezprzedmiotowe|Cel T1/);
  const pub = await op.ctx.request.get(`/public/${MID}`);
  const html = await pub.text();
  expect(html).not.toMatch(/Cel T1|Cel T2|bezprzedmiotow/i);
  // Panel operatora: przyczyny z numerami i konflikt.
  await op.page.goto(`/meetings/${MID}`);
  await expect(op.page.getByText(/Bezprzedmiotowe: przyjęcie nr \d+/).first()).toBeVisible();
  await expect(op.page.getByText(/Konflikt bezprzedmiotowości/).first()).toBeVisible();
});

test("moduł wyłączony: podstawowy planer, import z tekstu, ręczna bezprzedmiotowość i wybory wieloturowe", async () => {
  await setFeatures({ voteBlocks: false, elections: true });
  const v1 = await create("Bez bloku", { adHoc: true });
  expect((await op.req("POST", `/api/meetings/${MID}/vote-series`, { title: "Blok off", kind: "SERIES", voteIds: [v1] })).status).toBe(403);
  expect((await links(v1, [])).status).toBe(403);
  const imp = await op.req("POST", `/api/meetings/${MID}/votes/bulk`, { text: "Import 1\nImport 2", adHoc: true });
  expect(imp.status, imp.text).toBe(200);
  expect(await prisma.vote.count({ where: { meetingId: MID, title: { in: ["Import 1", "Import 2"] } } })).toBe(2);
  expect((await op.req("POST", `/api/votes/${v1}/irrelevant`, { irrelevant: true })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${v1}/irrelevant`, { irrelevant: false })).status).toBe(200);
  await run(v1, 2);
  // Wybory wieloturowe działają bez bloków.
  const list = await create("Wybór", { type: "LIST", minSelections: 1, maxSelections: 1, options: [{ label: "Kandydat A" }, { label: "Kandydat B" }] });
  const el = await op.req("POST", `/api/meetings/${MID}/vote-series`, { title: "Wybory", kind: "ELECTION", voteIds: [list], seats: 1 });
  expect(el.status, el.text).toBe(200);
  await open(list);
  const opt = (await prisma.vote.findUniqueOrThrow({ where: { id: list }, include: { options: { orderBy: { order: "asc" } } } })).options;
  expect((await people.m1.req("POST", `/api/votes/${list}/cast`, { selectedOptionIds: [opt[0].id] })).status).toBe(200);
  await close(list);
  const g = await op.req("GET", `/api/vote-series/${el.json.seriesId}`);
  expect(g.status).toBe(200);
  expect(g.json.election).toBeTruthy();
  await setFeatures({ voteBlocks: true });
});
