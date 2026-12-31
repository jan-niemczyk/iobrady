import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Etap 8/8: odbiór całości. (1) pełna sesja młodzieżowej rady bez modułów i opcji: obecność,
 * sprawdzenie kworum, referat, dyskusja z pomiarem czasu, głosowanie z punktu, ad hoc, tajny wybór
 * osoby z listy, zamknięcie, raporty, publiczny link bez Portalu, brak zbędnych kontrolek i uzasadnień;
 * (4) blok 100 pozycji z kilku punktów, A wyklucza B i C (przyjęcie, odrzucenie, brak kworum),
 * bez automatycznego otwierania; (5) odbiorcy: operator, przewodniczący, uczestnik, ekran sali/OBS,
 * publiczny i SSE - pozycje nieodbyte i ocena wyniku tylko tam, gdzie wolno; zmiana roli i odświeżenie.
 * Przełącza opcje instalacji - projekt „global-state”. Działa na dowolnej bazie testowej (DATABASE_URL
 * tej samej instancji co E2E_BASE_URL), także na świeżej instalacji.
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP = `ac-op-${RUN}@test.local`;
const MID = `ac${RUN}`.slice(0, 16);
const MID2 = `ad${RUN}`.slice(0, 16);
const PW = "radny12345";
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const u: Record<string, string> = {};
const mp: Record<string, string> = {};
const mp2: Record<string, string> = {};
const items: string[] = [];
const items2: string[] = [];
let saved: { key: string; enabled: boolean }[] = [];
const ALL = ["calendar", "notices", "dispatch", "info", "inquiries", "resolutions", "jointCommittees", "deputies", "elections", "voteBlocks",
  "jointDiscussion", "packageVotes", "polls", "booth", "votePin", "proxyCast", "roomPlan", "preVoteQuestions"];
// Ocena wniosku: wolno tylko w panelu operatora i u przewodniczącego.
const VERDICT = /przyj[eę]to|odrzucono|nie przyj|wniosek przyj|uchwała została|"resultPassed":\s*(true|false)|"decision":\s*"(ADOPTED|REJECTED)/i;

test.describe.configure({ mode: "serial" });
test.use({ launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH, args: ["--no-sandbox"] } : {} });

async function login(browser: Browser, email: string, password: string) {
  const ctx = await browser.newContext({ baseURL: BASE });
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
    return { status: r.status(), json, text, body, type: r.headers()["content-type"] ?? "" };
  };
  return { ctx, page, req };
}
type Who = Awaited<ReturnType<typeof login>>;
const email = (k: string) => `ac-${k}-${RUN}@test.local`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const people: Record<string, Who> = {};
let op!: Who;

async function setFeatures(map: Record<string, boolean>) {
  for (const [key, enabled] of Object.entries(map))
    await prisma.featureToggle.upsert({ where: { key }, create: { key, enabled }, update: { enabled, pendingDisable: false } });
  await sleep(1100);
}
const allTo = (on: boolean) => Object.fromEntries(ALL.map((k) => [k, on]));
async function create(meetingId: string, title: string, extra: object = {}) {
  const r = await op.req("POST", `/api/meetings/${meetingId}/votes`, { title, type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", ...extra });
  expect(r.status, r.text).toBe(200);
  return r.json.voteId as string;
}
async function castAll(id: string, keys: string[], body: (k: string, i: number) => object) {
  for (const [i, k] of keys.entries()) {
    const r = await people[k].req("POST", `/api/votes/${id}/cast`, body(k, i));
    expect(r.status, `${k}: ${r.text}`).toBe(200);
  }
}
const YOUTH = ["y1", "y2", "y3", "y4", "y5", "y6", "y7", "y8", "y9"];

test.beforeAll(async () => {
  saved = await prisma.featureToggle.findMany({ select: { key: true, enabled: true } });
  await prisma.settings.upsert({ where: { id: "singleton" }, update: {}, create: { id: "singleton", setupComplete: true, organizationName: "Młodzieżowa Rada Testowa" } });
  await prisma.user.create({ data: { email: OP, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Odbioru", role: "OPERATOR" } });
  for (const [i, k] of YOUTH.entries())
    u[k] = (await prisma.user.create({ data: { email: email(k), passwordHash: await bcrypt.hash(PW, 4), firstName: `Radna${i + 1}`, lastName: `Młodzieżowa${i + 1}`, role: "PARTICIPANT", femaleForms: true } })).id;
  // (1) Sesja młodzieżowej rady: 9 osób, przewodnicząca y1.
  await prisma.meeting.create({ data: { id: MID, number: `MR/${RUN}`, name: "Sesja Młodzieżowej Rady", scheduledAt: new Date(), status: "PREPARED", publicEnabled: true, location: "sala sesyjna" } });
  for (const [i, k] of YOUTH.entries())
    mp[k] = (await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: u[k], hasVotingRight: true, isChairperson: i === 0 } })).id;
  const titles = ["Otwarcie sesji", "Projekt uchwały w sprawie konkursu", "Wybór wiceprzewodniczącej", "Sprawy bieżące"];
  for (const [i, t] of titles.entries())
    items.push((await prisma.agendaItem.create({ data: { meetingId: MID, order: i + 1, number: String(i + 1), title: t, presenter: i === 1 ? "Radna1 Młodzieżowa1" : null } })).id);
  // (4)/(5) Posiedzenie z blokiem i różnymi rodzajami głosowań.
  await prisma.meeting.create({ data: { id: MID2, number: `BL/${RUN}`, name: "Sesja z blokiem", scheduledAt: new Date(), openedAt: new Date(), status: "IN_PROGRESS", publicEnabled: true } });
  for (const [i, k] of YOUTH.entries())
    mp2[k] = (await prisma.meetingParticipant.create({ data: { meetingId: MID2, userId: u[k], hasVotingRight: true, isChairperson: i === 0 } })).id;
  for (let i = 0; i < 4; i++) items2.push((await prisma.agendaItem.create({ data: { meetingId: MID2, order: i + 1, number: String(i + 1), title: `Punkt bloku ${i + 1}` } })).id);
  await prisma.agendaItem.update({ where: { id: items2[0] }, data: { status: "CURRENT", startedAt: new Date() } });
  await prisma.meeting.update({ where: { id: MID2 }, data: { currentAgendaItemId: items2[0] } });
});

test.afterAll(async () => {
  await prisma.featureToggle.deleteMany({ where: { key: { notIn: saved.map((s) => s.key) } } });
  for (const s of saved) await prisma.featureToggle.update({ where: { key: s.key }, data: { enabled: s.enabled, pendingDisable: false } });
  await prisma.vote.updateMany({ where: { meetingId: { in: [MID, MID2] } }, data: { sourceVoteId: null } });
  await prisma.meeting.deleteMany({ where: { id: { in: [MID, MID2] } } });
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.$disconnect();
});

test("(1) sesja młodzieżowej rady bez modułów: od obecności do raportów i publicznego linku", async ({ browser }) => {
  test.setTimeout(180_000);
  await setFeatures(allTo(false));
  op = await login(browser, OP, "operator12345");
  for (const k of YOUTH) people[k] = await login(browser, email(k), PW);
  const present = YOUTH.slice(0, 8);

  expect((await op.req("POST", `/api/meetings/${MID}/open`)).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status: "PRESENT", participantIds: present.map((k) => mp[k]) })).status).toBe(200);

  // Sprawdzenie kworum: 8 z 9.
  const q = await create(MID, "Sprawdzenie kworum", { type: "QUORUM", agendaItemId: items[0] });
  expect((await op.req("POST", `/api/agenda/${items[0]}/start`)).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${q}/open`)).status).toBe(200);
  await castAll(q, present, () => ({}));
  expect((await op.req("POST", `/api/votes/${q}/close`)).status).toBe(200);
  const qv = await prisma.vote.findUniqueOrThrow({ where: { id: q } });
  expect(qv.resultCastCount).toBe(8);
  expect(qv.resultPassed).toBe(true);

  // Referat i dyskusja: lista mówców z pomiarem czasu, widoczna na ekranie sali.
  expect((await op.req("POST", `/api/agenda/${items[1]}/start`)).status).toBe(200);
  let list = await prisma.speakerList.findFirst({ where: { agendaItemId: items[1] } });
  if (!list) { expect((await op.req("POST", `/api/agenda/${items[1]}/speakerlist`, { selfSignupEnabled: true })).status).toBe(200); list = await prisma.speakerList.findFirstOrThrow({ where: { agendaItemId: items[1] } }); }
  await prisma.speakerList.update({ where: { id: list.id }, data: { selfSignupEnabled: true } });
  for (const k of ["y2", "y3"]) { const r = await people[k].req("POST", `/api/speakerlists/${list.id}/entries`, { entryType: "REGULAR" }); expect(r.status, r.text).toBe(200); }
  const first = await prisma.speakerListEntry.findFirstOrThrow({ where: { speakerListId: list.id }, orderBy: { order: "asc" } });
  expect((await op.req("POST", `/api/speaker-entries/${first.id}/start`)).status).toBe(200);
  await sleep(1100);
  const disp = (await op.req("GET", `/api/display/${MID}`)).json;
  const speaking = disp.speakerList.entries.find((e: { status: string }) => e.status === "SPEAKING");
  expect(speaking.userName).toContain("Młodzieżowa2");
  expect(speaking.startedAt).toBeTruthy();
  expect(disp.speakerList.heading).toBe("Lista mówców");
  expect((await op.req("POST", `/api/speaker-entries/${first.id}/end`)).status).toBe(200);

  // Głosowanie z punktu i ad hoc.
  const v1 = await create(MID, "Projekt uchwały w sprawie konkursu", { agendaItemId: items[1] });
  expect((await op.req("POST", `/api/votes/${v1}/open`)).status).toBe(200);
  await castAll(v1, present, (_k, i) => ({ choice: i < 6 ? "YES" : i < 7 ? "NO" : "ABSTAIN" }));
  expect((await op.req("POST", `/api/votes/${v1}/close`)).status).toBe(200);
  const adhoc = await create(MID, "Wniosek o przerwę", { adHoc: true, contextLabel: "Wniosek formalny" });
  expect((await op.req("POST", `/api/votes/${adhoc}/open`)).status).toBe(200);
  await castAll(adhoc, present, () => ({ choice: "NO" }));
  expect((await op.req("POST", `/api/votes/${adhoc}/close`)).status).toBe(200);

  // Tajny wybór osoby z listy.
  expect((await op.req("POST", `/api/agenda/${items[2]}/start`)).status).toBe(200);
  const el = await create(MID, "Wybór wiceprzewodniczącej", { type: "LIST", visibility: "SECRET", agendaItemId: items[2], minSelections: 1, maxSelections: 1, options: [{ label: "Radna3 Młodzieżowa3" }, { label: "Radna4 Młodzieżowa4" }] });
  const opts = await prisma.voteOption.findMany({ where: { voteId: el }, orderBy: { order: "asc" } });
  expect((await op.req("POST", `/api/votes/${el}/open`)).status).toBe(200);
  await castAll(el, present, (_k, i) => ({ selectedOptionIds: [opts[i < 5 ? 0 : 1].id] }));
  expect((await op.req("POST", `/api/votes/${el}/close`)).status).toBe(200);
  const elv = await prisma.voteOption.findMany({ where: { voteId: el }, orderBy: { order: "asc" } });
  expect(elv.map((o) => o.resultCount)).toEqual([5, 3]);
  expect(await prisma.ballot.count({ where: { voteId: el, userId: { not: null } } })).toBe(0);

  // Anulowanie i przerwanie bez uzasadnienia.
  const c1 = await create(MID, "Głosowanie do anulowania", { agendaItemId: items[3] });
  expect((await op.req("POST", `/api/votes/${c1}/open`)).status).toBe(200);
  const cc = await op.req("POST", `/api/votes/${c1}/cancel`, {});
  expect(cc.status, cc.text).toBe(200);

  // Panel operatora bez kontrolek wyłączonych modułów i opcji.
  await op.page.goto(`/meetings/${MID}`);
  await expect(op.page.getByText("Projekt uchwały w sprawie konkursu").first()).toBeVisible();
  for (const name of [/^Blok/, /^Wybory/, /^Nowy blok/, /^Pytania/, /Wyślij e-mail/, /Zastęp/, /Kabina/]) await expect(op.page.getByRole("button", { name })).toHaveCount(0);
  await expect(op.page.locator("textarea[name*=reason], input[name*=reason]")).toHaveCount(0);

  // Zamknięcie i dokumenty.
  const cl = await op.req("POST", `/api/meetings/${MID}/close`, {});
  expect(cl.status, cl.text).toBe(200);
  for (const [url, mime] of [
    [`/api/meetings/${MID}/votes-report?format=pdf`, "pdf"], [`/api/meetings/${MID}/votes-report?format=docx`, "word"],
    [`/api/meetings/${MID}/protocol/export?format=pdf`, "pdf"], [`/api/meetings/${MID}/protocol/export?format=docx`, "word"],
    [`/api/meetings/${MID}/attendance-report/export?format=pdf`, "pdf"], [`/api/votes/${v1}/report.csv`, "csv"],
  ] as const) {
    const r = await op.req("GET", url);
    expect(r.status, url).toBe(200);
    expect(r.type, url).toContain(mime);
    expect(r.body.length, url).toBeGreaterThan(500);
  }
  const pd = (await op.req("GET", `/api/meetings/${MID}/protocol-data`)).json;
  expect(pd.chairName).toBe("Radna1 Młodzieżowa1");
  // Ad hoc w trakcie punktu 2 zapisuje się w przebiegu tego punktu (chronologia).
  const p2 = pd.blocks.find((b: { kind: string; point?: { id: string } }) => b.kind === "point" && b.point?.id === items[1]);
  expect(p2.point.entries.map((e: { vote?: { title: string } }) => e.vote?.title)).toEqual(["Projekt uchwały w sprawie konkursu", "Wniosek o przerwę"]);

  // Publiczny link przy wyłączonym Portalu: działa, pokazuje przeprowadzone, bez oceny wyniku.
  const pub = await browser.newContext({ baseURL: BASE });
  const page = await pub.request.get(`/public/${MID}`);
  expect(page.status()).toBe(200);
  const html = await page.text();
  expect(html).toContain("Projekt uchwały w sprawie konkursu");
  expect(html).not.toContain("Głosowanie do anulowania");
  expect(html).not.toMatch(VERDICT);
  const rd = await pub.request.get(`/api/public/meetings/${MID}/report-data`);
  expect(rd.status()).toBe(200);
  const rdt = await rd.text();
  expect(rdt).not.toMatch(VERDICT);
  expect(rdt).not.toContain("Głosowanie do anulowania");
  expect((await pub.request.get(`/api/meetings/${MID}/state`)).status()).toBe(401);
  await pub.close();
});

test("(4) blok 100 pozycji z kilku punktów: A wyklucza B i C, brak kworum, bez automatycznego otwarcia", async () => {
  test.setTimeout(240_000);
  await setFeatures({ ...allTo(false), voteBlocks: true, packageVotes: true, polls: true, booth: true, preVoteQuestions: true });
  expect((await op.req("POST", `/api/meetings/${MID2}/attendance/bulk`, { status: "PRESENT", participantIds: YOUTH.slice(0, 8).map((k) => mp2[k]) })).status).toBe(200);
  const ids: string[] = [];
  for (let i = 0; i < 100; i++) ids.push(await create(MID2, `Poprawka ${i + 1}`, { agendaItemId: items2[i % 3] }));
  expect(ids).toHaveLength(100);
  const s = await op.req("POST", `/api/meetings/${MID2}/vote-series`, { title: "Blok poprawek", kind: "SERIES", voteIds: ids });
  expect(s.status, s.text).toBe(200);
  const blk = s.json.seriesId as string;
  expect((await op.req("POST", `/api/vote-series/${blk}/state`, { action: "start" })).status).toBe(200);
  const order = (await prisma.vote.findMany({ where: { seriesId: blk }, orderBy: { seriesPos: "asc" }, select: { id: true } })).map((v) => v.id);
  expect(order).toHaveLength(100);

  const irr = (src: string, adopted: string[], rejected: string[] = []) => op.req("PUT", `/api/votes/${src}/irrelevance`, { adopted, rejected });
  const status = async (id: string) => (await prisma.vote.findUniqueOrThrow({ where: { id } })).status;
  const run = async (id: string, yes: number, voters = YOUTH.slice(0, 8)) => {
    expect((await op.req("POST", `/api/votes/${id}/open`)).status).toBe(200);
    await castAll(id, voters, (_k, i) => ({ choice: i < yes ? "YES" : "NO" }));
    expect((await op.req("POST", `/api/votes/${id}/close`)).status).toBe(200);
  };
  // Przyjęcie A -> B i C bezprzedmiotowe.
  const [A, B, C] = [order[0], order[1], order[2]];
  const r1 = await irr(A, [B, C]);
  expect(r1.status, r1.text).toBe(200);
  await run(A, 6);
  expect(await status(B)).toBe("IRRELEVANT");
  expect(await status(C)).toBe("IRRELEVANT");
  // Brak automatycznego otwarcia: kolejna pozycja nadal przygotowana, nic nie trwa.
  expect(await prisma.vote.count({ where: { meetingId: MID2, status: "OPEN" } })).toBe(0);
  expect(await status(order[3])).toBe("READY");
  // Odrzucenie A2 nie wyklucza (skutek tylko przy przyjęciu); A3 wyklucza przy odrzuceniu.
  const [A2, B2, A3, B3] = [order[3], order[4], order[5], order[6]];
  expect((await irr(A2, [B2])).status).toBe(200);
  await run(A2, 2);
  expect(await status(B2)).toBe("READY");
  expect((await irr(A3, [], [B3])).status).toBe(200);
  await run(A3, 2);
  expect(await status(B3)).toBe("IRRELEVANT");
  // Brak kworum nie jest odrzuceniem: 2 obecne osoby z 9.
  const [A4, B4] = [order[7], order[8]];
  expect((await irr(A4, [], [B4])).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID2}/attendance/bulk`, { status: "ABSENT", participantIds: YOUTH.slice(2).map((k) => mp2[k]) })).status).toBe(200);
  await run(A4, 0, YOUTH.slice(0, 2));
  expect(await status(B4)).toBe("READY");
  expect((await op.req("POST", `/api/meetings/${MID2}/attendance/bulk`, { status: "PRESENT", participantIds: YOUTH.slice(0, 8).map((k) => mp2[k]) })).status).toBe(200);
  // Pominięcie ręczne i pytania w bloku; zapisy zamykane przy otwarciu.
  expect((await op.req("POST", `/api/votes/${order[10]}/skip`, { skipped: true })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${order[11]}/questions`, { open: true })).status).toBe(200);
  await run(order[11], 5);
  expect((await prisma.speakerList.findFirstOrThrow({ where: { voteId: order[11] } })).questionsOpen).toBe(false);
  // Kopia bloku i niezależna kopia głosowania.
  const cp = await op.req("POST", `/api/vote-series/${blk}/copy`, {});
  expect(cp.status, cp.text).toBe(200);
  const dv = await op.req("POST", `/api/votes/${order[12]}/derive`, { kind: "COPY" });
  expect([200, 201], dv.text).toContain(dv.status);
});

test("(5) odbiorcy: pozycje nieodbyte i ocena wyniku tylko u operatora i przewodniczącego; zmiana roli", async ({ browser }) => {
  test.setTimeout(180_000);
  // Rodzaje głosowań: tajne, pakiet, ankieta (lista jawna), przygotowane i pominięte.
  const sec = await create(MID2, "Tajne odbiorców", { visibility: "SECRET", agendaItemId: items2[3] });
  expect((await op.req("POST", `/api/votes/${sec}/open`)).status).toBe(200);
  await castAll(sec, YOUTH.slice(0, 8), (_k, i) => ({ choice: i < 5 ? "YES" : "NO" }));
  expect((await op.req("POST", `/api/votes/${sec}/close`)).status).toBe(200);
  const pkg = await create(MID2, "Pakiet odbiorców", { type: "PACKAGE", agendaItemId: items2[3], options: [{ label: "Poz A" }, { label: "Poz B" }] });
  const po = await prisma.voteOption.findMany({ where: { voteId: pkg }, orderBy: { order: "asc" } });
  expect((await op.req("POST", `/api/votes/${pkg}/open`)).status).toBe(200);
  await castAll(pkg, YOUTH.slice(0, 8), () => ({ packageChoices: po.map((o) => ({ optionId: o.id, choice: "YES" })) }));
  expect((await op.req("POST", `/api/votes/${pkg}/close`)).status).toBe(200);
  const poll = await create(MID2, "Ankieta odbiorców", { type: "LIST", pollMode: true, agendaItemId: items2[3], minSelections: 1, maxSelections: 1, options: [{ label: "Odp 1" }, { label: "Odp 2" }] });
  const pl = await prisma.voteOption.findMany({ where: { voteId: poll }, orderBy: { order: "asc" } });
  expect((await op.req("POST", `/api/votes/${poll}/open`)).status).toBe(200);
  await castAll(poll, YOUTH.slice(0, 8), () => ({ selectedOptionIds: [pl[0].id] }));
  expect((await op.req("POST", `/api/votes/${poll}/close`)).status).toBe(200);
  const prepared = await create(MID2, "NIEODBYTE przygotowane X1", { agendaItemId: items2[3] });
  const skipped = await create(MID2, "NIEODBYTE pominięte X2", { agendaItemId: items2[3] });
  expect((await op.req("POST", `/api/votes/${skipped}/skip`, { skipped: true })).status).toBe(200);
  const boothV = await create(MID2, "NIEODBYTE kabina X3", { visibility: "SECRET", boothMode: true, agendaItemId: items2[3] });
  expect(boothV).toBeTruthy();

  // SSE uczestnika: zbiera zdarzenia podczas czynności operatora na pozycjach przygotowanych.
  const sse = people.y5.page;
  await sse.goto("/");
  await sse.evaluate((mid) => { (window as unknown as { __ev: string[] }).__ev = []; const es = new EventSource(`/api/meetings/${mid}/stream`); es.onmessage = (e) => (window as unknown as { __ev: string[] }).__ev.push(e.data); }, MID2);
  await sleep(800);
  const blk = (await prisma.voteSeries.findFirstOrThrow({ where: { meetingId: MID2, kind: "SERIES", state: "ACTIVE" } })).id;
  const nextReady = await prisma.vote.findFirstOrThrow({ where: { seriesId: blk, status: "READY", skippedAt: null }, orderBy: { seriesPos: "asc" } });
  expect((await op.req("POST", `/api/vote-series/${blk}/focus`, { voteId: nextReady.id })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${prepared}/skip`, { skipped: true })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${prepared}/skip`, { skipped: false })).status).toBe(200);
  await sleep(1200);
  const events = await sse.evaluate(() => (window as unknown as { __ev: string[] }).__ev);
  expect(events.length).toBeGreaterThan(0);
  const evText = events.join("\n");
  for (const id of [prepared, skipped, boothV, nextReady.id]) expect(evText).not.toContain(id);

  const hidden = ["NIEODBYTE", nextReady.title];
  const noLeak = (label: string, text: string, verdictAllowed = false) => {
    for (const h of hidden) expect(text, `${label}: ${h}`).not.toContain(h);
    if (!verdictAllowed) expect(text, `${label}: ocena`).not.toMatch(VERDICT);
  };
  // Operator: pełna lista (przygotowane, pominięte, bezprzedmiotowe) i ocena.
  const st = await op.req("GET", `/api/meetings/${MID2}/state`);
  for (const id of [prepared, skipped, boothV]) expect(st.text).toContain(id);
  expect(st.json.votes.filter((v: { status: string }) => v.status === "IRRELEVANT").length).toBeGreaterThanOrEqual(3);
  expect(st.text).toMatch(/"resultPassed":\s*(true|false)/);
  // Przewodniczący: przebieg bloku i ocena, bez wskazania operatora.
  const ch = await people.y1.req("GET", `/api/chairperson/${MID2}`);
  expect(ch.status).toBe(200);
  expect(ch.text).not.toContain("focusVoteId");
  // Uczestnik, ekran sali/OBS (to samo źródło), publiczny.
  const part = await people.y5.req("GET", "/api/me/session");
  expect(part.status).toBe(200);
  noLeak("uczestnik", part.text);
  const partPage = await people.y5.req("GET", `/meetings/${MID2}`);
  noLeak("uczestnik (strona)", partPage.text.replace(/<script[\s\S]*?<\/script>/g, ""));
  const disp = await op.req("GET", `/api/display/${MID2}`);
  expect(disp.status).toBe(200);
  noLeak("ekran sali", disp.text);
  const pub = await browser.newContext({ baseURL: BASE });
  const pubHtml = await (await pub.request.get(`/public/${MID2}`)).text();
  noLeak("publiczny", pubHtml);
  expect(pubHtml).toContain("Tajne odbiorców");
  expect(pubHtml).not.toMatch(/pozostało|nieodbyt|pominięt|bezprzedmiotow/i);
  const pubData = await (await pub.request.get(`/api/public/meetings/${MID2}/report-data`)).text();
  noLeak("publiczne dane raportów", pubData);
  // Tajne: brak przypisania głosu do osoby w danych publicznych i uczestnika.
  const secRep = JSON.parse(pubData).reports.find((r: { voteId: string }) => r.voteId === sec);
  expect(JSON.stringify(secRep)).not.toMatch(/"mark":"(za|pr\.|ws\.)"/);
  // Dokumenty: raport hurtowy bez oceny i pozycji nieodbytych.
  const rep = await op.req("GET", `/api/meetings/${MID2}/votes-report?format=docx`);
  expect(rep.status).toBe(200);
  const { default: JSZip } = await import("jszip");
  const docXml = await (await JSZip.loadAsync(rep.body)).file("word/document.xml")!.async("string");
  const docText = docXml.replace(/<[^>]+>/g, "");
  noLeak("raport z głosowań", docText);
  expect(docText).toContain("OBECNI NIEGŁOSUJĄCY");
  await pub.close();

  // Zmiana roli: y2 zostaje przewodniczącą - ekran przewodniczącego po odświeżeniu; po cofnięciu 403.
  expect((await people.y2.req("GET", `/api/chairperson/${MID2}`)).status).toBe(403);
  await prisma.meetingParticipant.update({ where: { id: mp2.y2 }, data: { isChairperson: true } });
  expect((await people.y2.req("GET", `/api/chairperson/${MID2}`)).status).toBe(200);
  await people.y2.page.goto(`/chairperson/${MID2}`);
  await expect(people.y2.page.getByTestId("chair-block")).toBeVisible();
  await prisma.meetingParticipant.update({ where: { id: mp2.y2 }, data: { isChairperson: false } });
  expect((await people.y2.req("GET", `/api/chairperson/${MID2}`)).status).toBe(403);
  await people.y2.page.reload();
  await expect(people.y2.page.getByTestId("chair-block")).toHaveCount(0);
  // Uczestnik nie ma dostępu do stanu operatora.
  expect([401, 403]).toContain((await people.y5.req("GET", `/api/meetings/${MID2}/state`)).status);
});
