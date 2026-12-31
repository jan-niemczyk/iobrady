import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Etap 7/8: praca na sali. Widok bloku (jedna pozycja listy, osobny widok, wybór zachowany po
 * powrocie), pominięcie i przywrócenie, prezentacja podświetla punkt wskazanej pozycji (bez tytułu),
 * konflikt zapisu dwóch operatorów, przewodniczący (przebieg bloku bez wskazania operatora), pytania
 * przed głosowaniem (opcja globalna, zapis i wycofanie, zamknięcie przy otwarciu głosowania) oraz
 * cztery kombinacje bloków i pytań, protokół z powrotem do punktu.
 * Przełącza opcje instalacji - projekt „global-state”.
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP = `bv-op-${RUN}@test.local`;
const OP2 = `bv-op2-${RUN}@test.local`;
const MID = `bv${RUN}`.slice(0, 16);
const PW = "radny12345";
const u: Record<string, string> = {};
const mp: Record<string, string> = {};
const items: string[] = [];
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
const email = (k: string) => `bv-${k}-${RUN}@test.local`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const people: Record<string, Who> = {};
let op!: Who;
let ids: string[] = [];
let blk = "";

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
/** Okno wyniku po zamknięciu (zwykłe zachowanie panelu) - ukrycie z prezentacji. */
async function hideResults() {
  const btn = op.page.getByRole("button", { name: "Zamknij (ukryj z prezentacji)" });
  await expect(btn).toBeVisible();
  await btn.click();
  await expect(btn).toHaveCount(0);
}
async function run(id: string, yes: number) {
  expect((await op.req("POST", `/api/votes/${id}/open`)).status).toBe(200);
  for (const [i, k] of ["m1", "m2", "m3"].entries()) expect((await people[k].req("POST", `/api/votes/${id}/cast`, { choice: i < yes ? "YES" : "NO" })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${id}/close`)).status).toBe(200);
}

test.beforeAll(async () => {
  savedToggles = await prisma.featureToggle.findMany({ select: { key: true, enabled: true } });
  await setFeatures({ voteBlocks: true, preVoteQuestions: true });
  for (const e of [OP, OP2]) await prisma.user.create({ data: { email: e, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: e === OP ? "Sali" : "Drugi", role: "OPERATOR" } });
  for (let i = 1; i <= 3; i++)
    u[`m${i}`] = (await prisma.user.create({ data: { email: email(`m${i}`), passwordHash: await bcrypt.hash(PW, 4), firstName: `Radny${i}`, lastName: `Sala${i}`, role: "PARTICIPANT" } })).id;
  await prisma.meeting.create({ data: { id: MID, number: `S/${RUN}`, name: "Sesja na sali", scheduledAt: new Date(), openedAt: new Date(), status: "IN_PROGRESS", quorumRule: "MORE_THAN_HALF" } });
  for (let i = 1; i <= 3; i++)
    mp[`m${i}`] = (await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: u[`m${i}`], hasVotingRight: true, isChairperson: i === 1 } })).id;
  const t0 = Date.now() - 3600_000;
  for (let i = 0; i < 3; i++) items.push((await prisma.agendaItem.create({ data: { meetingId: MID, order: i + 1, number: String(i + 1), title: `Punkt ${i + 1}` } })).id);
  await prisma.agendaItem.update({ where: { id: items[0] }, data: { startedAt: new Date(t0), completedAt: new Date(t0 + 60_000), status: "COMPLETED" } });
  await prisma.agendaItem.update({ where: { id: items[1] }, data: { startedAt: new Date(t0 + 120_000), status: "CURRENT" } });
  await prisma.meeting.update({ where: { id: MID }, data: { currentAgendaItemId: items[1] } });
});

test.afterAll(async () => {
  await prisma.featureToggle.deleteMany({ where: { key: { notIn: savedToggles.map((t) => t.key) } } });
  for (const t of savedToggles) await prisma.featureToggle.update({ where: { key: t.key }, data: { enabled: t.enabled, pendingDisable: false } });
  await prisma.vote.updateMany({ where: { meetingId: MID }, data: { sourceVoteId: null } });
  await prisma.meeting.deleteMany({ where: { id: MID } });
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.$disconnect();
});

test("widok bloku: jedna pozycja listy, pominięcie, wskazanie na prezentacji, wybór po powrocie, konflikt zapisu", async ({ browser }) => {
  op = await login(browser, OP, "operator12345");
  for (const k of ["m1", "m2", "m3"]) people[k] = await login(browser, email(k), PW);
  expect((await op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status: "PRESENT", participantIds: Object.values(mp) })).status).toBe(200);
  ids = [];
  for (let i = 0; i < 12; i++) ids.push(await create(`Pozycja ${i + 1} bloku`, { agendaItemId: items[i < 8 ? 0 : 2] }));
  const r = await op.req("POST", `/api/meetings/${MID}/vote-series`, { title: "Blok sali", kind: "SERIES", voteIds: ids });
  expect(r.status, r.text).toBe(200);
  blk = r.json.seriesId;

  // Lista: blok jako jedna pozycja, bez podglądu karty.
  await op.page.goto(`/meetings/${MID}`);
  const row = op.page.getByTestId("block-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("pozostało 12 z 12");
  await expect(op.page.getByRole("button", { name: "Podgląd karty" })).toHaveCount(0);
  await expect(op.page.getByText("Pozycja 5 bloku")).toHaveCount(0);
  await row.getByRole("button", { name: "Otwórz" }).click();
  await expect(op.page.getByRole("listbox", { name: "Pozycje bloku" }).getByRole("option")).toHaveCount(12);
  await op.page.getByRole("button", { name: "Rozpocznij blok" }).click();
  await expect(op.page.getByRole("button", { name: "Wstrzymaj" })).toBeVisible();

  // Wybór pozycji 10 (pkt 3) -> prezentacja podświetla pkt 3, bez tytułu pozycji.
  await op.page.getByRole("listbox", { name: "Pozycje bloku" }).getByRole("option", { name: /Pozycja 10 bloku/ }).click();
  await expect.poll(async () => (await prisma.voteSeries.findUniqueOrThrow({ where: { id: blk } })).focusVoteId).toBe(ids[9]);
  await sleep(1100);
  const disp = await op.req("GET", `/api/display/${MID}`);
  expect(disp.json.currentAgendaItem.id).toBe(items[2]);
  expect(disp.text).not.toContain("Pozycja 10 bloku");

  // Wyszukiwanie i pominięcie.
  await op.page.getByLabel("Szukaj w bloku").fill("Pozycja 1");
  await expect(op.page.getByRole("listbox", { name: "Pozycje bloku" }).getByRole("option")).toHaveCount(4); // 1, 10, 11, 12
  await op.page.getByLabel("Szukaj w bloku").fill("");
  await op.page.locator(".block-view-actions").getByRole("button", { name: "Pomiń" }).click();
  await expect.poll(async () => !!(await prisma.vote.findUniqueOrThrow({ where: { id: ids[9] } })).skippedAt).toBe(true);
  await expect(op.page.locator(".block-view-actions").getByRole("button", { name: "Przywróć" })).toBeVisible();
  // Pominięta nie jest proponowana: wskazanie bez wyboru operatora wraca do pierwszej dostępnej.
  expect((await op.req("POST", `/api/vote-series/${blk}/focus`, { voteId: null })).status).toBe(200);
  await sleep(1100);
  expect((await op.req("GET", `/api/display/${MID}`)).json.currentAgendaItem.id).toBe(items[0]);
  await op.page.locator(".block-view-actions").getByRole("button", { name: "Przywróć" }).click();
  await expect.poll(async () => (await prisma.vote.findUniqueOrThrow({ where: { id: ids[9] } })).skippedAt).toBeNull();

  // Głosowanie pozycji 1 w widoku; po zamknięciu propozycja kolejnej, bez automatycznego otwarcia.
  await op.page.getByRole("listbox", { name: "Pozycje bloku" }).getByRole("option", { name: /Pozycja 1 bloku/ }).click();
  await op.page.locator(".block-view-actions").getByRole("button", { name: "Otwórz głosowanie" }).click();
  await expect.poll(async () => (await prisma.vote.findUniqueOrThrow({ where: { id: ids[0] } })).status).toBe("OPEN");
  await expect(op.page.getByText("Trwa głosowanie")).toBeVisible();
  for (const k of ["m1", "m2", "m3"]) await people[k].req("POST", `/api/votes/${ids[0]}/cast`, { choice: "YES" });
  expect((await op.req("POST", `/api/votes/${ids[0]}/close`)).status).toBe(200);
  await hideResults();
  await expect(op.page.getByRole("button", { name: /Następna dostępna: 2\./ })).toBeVisible();
  expect((await prisma.vote.findUniqueOrThrow({ where: { id: ids[1] } })).status).toBe("READY");

  // Wniosek formalny poza blokiem, powrót: wybór zostaje.
  await op.page.getByRole("listbox", { name: "Pozycje bloku" }).getByRole("option", { name: /Pozycja 6 bloku/ }).click();
  const fm = await create("Wniosek formalny o przerwę", { adHoc: true, contextLabel: "Wniosek formalny" });
  await run(fm, 0);
  await hideResults();
  await op.page.getByRole("button", { name: "Wróć do panelu" }).click();
  await op.page.getByTestId("block-row").getByRole("button", { name: "Otwórz" }).click();
  await expect(op.page.locator(".block-view-row.is-selected")).toContainText("Pozycja 6 bloku");

  // Konflikt zapisu: drugi operator zmienia pozycję po wczytaniu przez pierwszego.
  const before = (await op.req("GET", `/api/meetings/${MID}/state`)).json.votes.find((v: { id: string }) => v.id === ids[5]);
  const op2 = await login(browser, OP2, "operator12345");
  expect((await op2.req("PATCH", `/api/votes/${ids[5]}`, { title: "Pozycja 6 bloku - wersja drugiego" })).status).toBe(200);
  const c = await op.req("PATCH", `/api/votes/${ids[5]}`, { title: "Pozycja 6 bloku - moja", baseUpdatedAt: before.updatedAt });
  expect(c.status).toBe(409);
  expect(c.json.conflict).toBe(true);
  expect((await prisma.vote.findUniqueOrThrow({ where: { id: ids[5] } })).title).toBe("Pozycja 6 bloku - wersja drugiego");
  // Kolejność: zmiana składu przez inną osobę zgłoszona, bez nadpisania.
  const stale = [...ids];
  expect((await op2.req("POST", `/api/vote-series/${blk}/items`, { action: "duplicate", voteId: ids[3] })).status).toBe(200);
  expect((await op.req("PATCH", `/api/vote-series/${blk}`, { title: "Blok sali", voteIds: stale, baseIds: stale })).status).toBe(409);
});

test("przewodniczący: przebieg bloku bez wskazania operatora; protokół z powrotem do punktu", async () => {
  const chair = people.m1;
  const d = await chair.req("GET", `/api/chairperson/${MID}`);
  expect(d.status).toBe(200);
  expect(d.json.block.total).toBe(13);
  expect(d.json.block.items[0].result.yes).toBe(3);
  expect(d.json.block.items[0].majority).toBe("zwykła");
  expect(d.text).not.toContain("focusVoteId");
  // Uczestnik bez przebiegu bloku.
  expect((await people.m2.req("GET", `/api/chairperson/${MID}`)).status).toBe(403);
  // Protokół: głosowanie pkt 1 po rozpoczęciu pkt 2 = powrót do rozpatrywania pkt 1.
  const pd = await op.req("GET", `/api/meetings/${MID}/protocol-data`);
  expect(pd.status).toBe(200);
  const kinds = (pd.json.blocks as { kind: string; point?: { id?: string; number?: string } }[]).map((b) => `${b.kind}:${b.point?.number ?? ""}`);
  expect(kinds.indexOf("resume:1")).toBeGreaterThan(kinds.indexOf("point:2"));
  expect(kinds.indexOf("point:3")).toBeGreaterThan(kinds.indexOf("resume:1"));
});

test("pytania przed głosowaniem: zapis na żądanie, wycofanie, zamknięcie przy otwarciu, bez tytułu u uczestnika", async () => {
  const v = ids[2];
  expect((await op.req("POST", `/api/votes/${v}/questions`, { open: true })).status).toBe(200);
  const s = await people.m2.req("GET", "/api/me/session");
  expect(s.json.questions.open).toBe(true);
  expect(JSON.stringify(s.json.questions)).not.toContain("Pozycja 3");
  expect(s.json.questions.context).toBe("pkt 1. Punkt 1");
  const e2 = await people.m2.req("POST", `/api/speakerlists/${s.json.questions.listId}/entries`, { entryType: "REGULAR" });
  expect(e2.status, e2.text).toBe(200);
  expect((await people.m3.req("POST", `/api/speakerlists/${s.json.questions.listId}/entries`, { entryType: "REGULAR" })).status).toBe(200);
  // Wycofanie własnego zapisu.
  expect((await people.m3.req("POST", `/api/speaker-entries/${(await people.m3.req("GET", "/api/me/session")).json.questions.myEntryId}/withdraw`)).status).toBe(200);
  // Przewodniczący widzi kolejkę i może zamknąć zapisy; uczestnik bez uprawnień - nie.
  const cd = await people.m1.req("GET", `/api/chairperson/${MID}`);
  expect(cd.json.questions.active.entries.length).toBe(1);
  expect((await people.m2.req("POST", `/api/votes/${v}/questions`, { open: false })).status).toBe(403);
  // Oddzielone od dyskusji nad punktem: lista punktu bez wpisu.
  const sl = await prisma.speakerList.findMany({ where: { meetingId: MID } });
  expect(sl.filter((l) => l.kind === "QUESTIONS")).toHaveLength(1);
  expect(sl.some((l) => l.kind === "DISCUSSION" && l.agendaItemId)).toBe(false);
  // Ekran sali i OBS: kolejka pytań z kontekstem punktu (bez tytułu głosowania).
  const dj = (await op.req("GET", `/api/display/${MID}`)).json;
  expect(dj.speakerList.heading).toBe("Pytania");
  expect(dj.speakerList.agendaItemTitle).toBe("Punkt 1");
  expect(JSON.stringify(dj.speakerList.entries)).toContain("Sala2");
  expect(JSON.stringify(dj.speakerList)).not.toContain("Pozycja 3");
  // Otwarcie głosowania zamyka zapisy.
  await run(v, 3);
  expect((await prisma.speakerList.findFirstOrThrow({ where: { kind: "QUESTIONS", voteId: v } })).questionsOpen).toBe(false);
});

test("cztery kombinacje bloków i pytań: kontrolki znikają, zwykła sesja działa", async () => {
  const plain = await create("Zwykłe głosowanie punktu 2", { agendaItemId: items[1] });
  for (const [blocks, questions] of [[true, true], [true, false], [false, true], [false, false]] as const) {
    await setFeatures({ voteBlocks: blocks, preVoteQuestions: questions });
    await op.page.goto(`/meetings/${MID}`);
    await expect(op.page.getByText("Zwykłe głosowanie punktu 2")).toBeVisible();
    await expect(op.page.getByTestId("block-row").getByRole("button", { name: "Otwórz" })).toHaveCount(blocks ? 1 : 0);
    const qBtn = op.page.locator("li.list-group-item", { hasText: "Zwykłe głosowanie punktu 2" }).getByRole("button", { name: /^Pytania/ });
    await expect(qBtn).toHaveCount(questions ? 1 : 0);
    const q = await op.req("POST", `/api/votes/${plain}/questions`, { open: true });
    expect(q.status).toBe(questions ? 200 : 403);
    const s = await people.m2.req("GET", "/api/me/session");
    expect(!!s.json.questions).toBe(questions);
    if (questions) expect((await op.req("POST", `/api/votes/${plain}/questions`, { open: false })).status).toBe(200);
    const f = await op.req("POST", `/api/vote-series/${blk}/focus`, { voteId: null });
    expect(f.status).toBe(blocks ? 200 : 403);
  }
  // Zwykła sesja bez modułów: otwarcie, zamknięcie, wynik.
  await run(plain, 2);
  expect((await prisma.vote.findUniqueOrThrow({ where: { id: plain } })).status).toBe("CLOSED");
  await setFeatures({ voteBlocks: true, preVoteQuestions: false });
});
