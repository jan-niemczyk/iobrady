import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import JSZip from "jszip";

/**
 * Prompt 1A: kadencje w ustawieniach organu - rejestry, numeracja, filtry, eksport i uprawnienia.
 * Zmienia moduły i ustawienia numeracji (projekt „global-state”).
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/terms.spec.ts --no-deps
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP = `tm-op-${RUN}@test.local`;
const PW = "radny12345";
const mail = (k: string) => `tm-${k}-${RUN}@test.local`;
const u: Record<string, string> = {};
const unit: Record<string, string> = {};
const term: Record<string, string> = {};
let settingsBefore: { draftNumberScope: string; inquiryNumberScope: string } | null = null;
const featBefore: Record<string, boolean | null> = {};

test.describe.configure({ mode: "serial" });
test.use({ launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH, args: ["--no-sandbox"] } : {} });

const warsawDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const TODAY = warsawDay(new Date());
const YESTERDAY = warsawDay(new Date(Date.now() - 24 * 3600 * 1000));
const LAST_WEEK = warsawDay(new Date(Date.now() - 7 * 24 * 3600 * 1000));

async function login(browser: Browser, email: string, password = PW) {
  const ctx = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000" });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  await page.waitForURL((x) => !x.pathname.startsWith("/login"));
  const req = async (method: string, url: string, data?: unknown) => {
    const r = await ctx.request.fetch(url, { method, data, failOnStatusCode: false });
    const buf = await r.body();
    const text = buf.toString("utf8");
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* tekst */ }
    return { status: r.status(), json, text, buf };
  };
  return { ctx, page, req };
}
type S = Awaited<ReturnType<typeof login>>;
async function setFeature(key: string, enabled: boolean) {
  await prisma.featureToggle.upsert({ where: { key }, create: { key, enabled }, update: { enabled, pendingDisable: false } });
}
async function xlsxText(buf: Buffer) {
  const zip = await JSZip.loadAsync(buf);
  const parts = await Promise.all(Object.values(zip.files).filter((f) => f.name.endsWith(".xml")).map((f) => f.async("string")));
  return parts.join("\n");
}
const entry = (op: S, kind: string, orgUnitId: string | null, receivedAt: string, extra: object = {}) => op.req("POST", "/api/inquiries", {
  kind, title: `Sprawa ${RUN} ${receivedAt}`, body: "Treść", orgUnitId, receivedAt, authors: [{ userId: u.a, name: "Anna Kadencyjna" }],
  addressees: [{ name: "Burmistrz" }], ...extra,
});
const register = (op: S, id: string, body: object = {}) => op.req("POST", `/api/inquiries/${id}/actions`, { action: "register", ...body });

test.beforeAll(async () => {
  settingsBefore = await prisma.settings.findUniqueOrThrow({ where: { id: "singleton" }, select: { draftNumberScope: true, inquiryNumberScope: true } });
  await prisma.settings.update({ where: { id: "singleton" }, data: { draftNumberScope: "CONTINUOUS", inquiryNumberScope: "YEAR" } });
  for (const k of ["inquiries", "resolutions"]) {
    featBefore[k] = (await prisma.featureToggle.findUnique({ where: { key: k } }))?.enabled ?? null;
    await setFeature(k, true);
  }
  await new Promise((r) => setTimeout(r, 1100));
  await prisma.user.create({ data: { email: OP, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Kadencji", role: "OPERATOR" } });
  for (const [k, f, l] of [["a", "Anna", "Kadencyjna"], ["b", "Bogdan", "Stały"]]) {
    u[k] = (await prisma.user.create({ data: { email: mail(k), passwordHash: await bcrypt.hash(PW, 4), firstName: f, lastName: l, role: "PARTICIPANT" } })).id;
  }
  // Rada bez kadencji, rada z kadencjami, komisja (niezależne prawo), organ do dat granicznych.
  for (const [k, name] of [["plain", "Rada bez kadencji"], ["rada", "Rada z kadencjami"], ["kom", "Komisja rewizyjna"], ["edge", "Organ dat granicznych"]] as const) {
    unit[k] = (await prisma.orgUnit.create({ data: { name: `${name} ${RUN}`, shortName: `${k.toUpperCase()}${RUN.slice(-3)}`, kind: "BODY", members: { create: [{ userId: u.a }, { userId: u.b }] } } })).id;
  }
});

test.afterAll(async () => {
  if (settingsBefore) await prisma.settings.update({ where: { id: "singleton" }, data: settingsBefore });
  for (const [k, v] of Object.entries(featBefore)) {
    if (v === null) await prisma.featureToggle.deleteMany({ where: { key: k } });
    else await setFeature(k, v);
  }
  const units = Object.values(unit);
  await prisma.inquiryCase.deleteMany({ where: { orgUnitId: { in: units } } });
  await prisma.resolution.deleteMany({ where: { orgUnitId: { in: units } } });
  await prisma.resolutionDraft.deleteMany({ where: { orgUnitId: { in: units } } });
  await prisma.inquiryGrant.deleteMany({ where: { userId: { in: Object.values(u) } } });
  await prisma.registerCounter.deleteMany({ where: { OR: units.map((id) => ({ key: { contains: id } })) } });
  await prisma.meeting.deleteMany({ where: { number: { contains: RUN } } });
  await prisma.orgUnit.deleteMany({ where: { id: { in: units } } });
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.$disconnect();
});

test("konfiguracja: kadencje organu, nakładanie, kolejna z wyprzedzeniem, ochrona przed usunięciem", async ({ browser }) => {
  const op = await login(browser, OP, "operator12345");
  const base = `/api/org-units/${unit.rada}/terms`;
  // Organ bez kadencji: pusta lista, filtr ukryty dla instalacji bez kadencji tego organu.
  expect((await op.req("GET", `/api/org-units/${unit.plain}/terms`)).json.terms).toEqual([]);
  const ii = await op.req("POST", base, { label: "II", startsOn: "2018-11-01", endsOn: YESTERDAY });
  expect(ii.status, ii.text).toBe(200);
  term.II = ii.json.id;
  expect((await op.req("POST", base, { label: "X", startsOn: YESTERDAY, endsOn: null })).status).toBe(409); // nakładanie
  expect((await op.req("POST", base, { label: "Y", startsOn: TODAY, endsOn: "2018-01-01" })).status).toBe(400); // koniec przed początkiem
  const iii = await op.req("POST", base, { label: "III", startsOn: TODAY, endsOn: null });
  expect(iii.status, iii.text).toBe(200);
  term.III = iii.json.id;
  const list = (await op.req("GET", base)).json.terms;
  expect(list.map((t: { label: string; current: boolean }) => [t.label, t.current])).toEqual([["II", false], ["III", true]]);
  // Dodanie kadencji nie zmienia numeracji organu (seria kadencyjna wymaga osobnego włączenia).
  expect((await prisma.orgUnit.findUniqueOrThrow({ where: { id: unit.rada } })).termNumbering).toEqual([]);
  // Inny organ może mieć własne kadencje o tej samej nazwie.
  const kom = await op.req("POST", `/api/org-units/${unit.kom}/terms`, { label: "II", startsOn: "2019-01-01", endsOn: null });
  expect(kom.status).toBe(200);
  term.KOM = kom.json.id;
  // Kadencja bez wpisów może zostać usunięta.
  const tmp = await op.req("POST", `/api/org-units/${unit.edge}/terms`, { label: "tymczasowa", startsOn: "2010-01-01", endsOn: "2010-12-31" });
  expect((await op.req("DELETE", `/api/org-units/${unit.edge}/terms/${tmp.json.id}`)).status).toBe(200);
  // Interfejs: sekcja „Kadencje” w ustawieniach organu.
  await op.page.goto(`/groups?g=${unit.rada}`);
  const card = op.page.locator(`[data-terms="${unit.rada}"]`);
  await expect(card.getByText("bieżąca")).toBeVisible();
  await expect(card.getByText("Numeracja od 1 w każdej kadencji:")).toBeVisible();
  if (process.env.TERMS_SHOT) await card.screenshot({ path: process.env.TERMS_SHOT });
});

test("rada bez kadencji: pełne posiedzenie i rejestry na dotychczasowych zasadach", async ({ browser }) => {
  const op = await login(browser, OP, "operator12345");
  const mid = (await prisma.meeting.create({ data: { number: `K/${RUN}`, name: "Sesja rady bez kadencji", scheduledAt: new Date(), status: "PREPARED" } })).id;
  expect((await op.req("POST", `/api/meetings/${mid}/org-units`, { action: "link", orgUnitIds: [unit.plain] })).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${mid}/open`)).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${mid}/attendance/bulk`, { allEligible: true, status: "PRESENT" })).status).toBe(200);
  const v = await op.req("POST", `/api/meetings/${mid}/votes`, { title: "Uchwała", type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS" });
  expect((await op.req("POST", `/api/votes/${v.json.voteId}/open`)).status).toBe(200);
  for (const id of [u.a, u.b]) expect((await op.req("POST", `/api/votes/${v.json.voteId}/cast`, { onBehalfUserId: id, choice: "YES" })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${v.json.voteId}/close`)).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${mid}/close`)).status).toBeLessThan(300);
  const vote = await prisma.vote.findUniqueOrThrow({ where: { id: v.json.voteId } });
  expect([vote.status, vote.resultYes, vote.resultEligibleCount]).toEqual(["CLOSED", 2, 2]);
  // Rejestry: numeracja z Ustawień (interpelacje rocznie, projekty ciągle), bez kadencji przy wpisie.
  const c = await entry(op, "INTERPELLATION", unit.plain, new Date().toISOString(), { registerNow: true });
  expect(c.status, c.text).toBe(200);
  const row = await prisma.inquiryCase.findUniqueOrThrow({ where: { id: c.json.id } });
  expect(row.number).toMatch(new RegExp(`^\\d+/${new Date().getFullYear()}$`));
  expect(row.termId).toBeNull();
  const d = await op.req("POST", "/api/resolutions/drafts", { title: "Projekt bez kadencji", proposer: "Burmistrz", submittedAt: new Date().toISOString(), orgUnitId: unit.plain });
  expect(d.status, d.text).toBe(200);
  expect((await prisma.resolutionDraft.findUniqueOrThrow({ where: { id: d.json.id } })).termId).toBeNull();
});

test("numeracja kadencyjna: 47 w II, 1 w III, odpowiedź przy sprawie z II, filtr, licznik i eksport", async ({ browser }) => {
  const op = await login(browser, OP, "operator12345");
  expect((await op.req("PATCH", `/api/org-units/${unit.rada}`, { termNumbering: ["INTERPELLATION"] })).status).toBe(200);
  // Ostatnia interpelacja II kadencji: nr 47 (numer wpisany ręcznie przy rejestracji).
  const old = await entry(op, "INTERPELLATION", unit.rada, new Date(`${LAST_WEEK}T10:00:00Z`).toISOString());
  expect(old.status, old.text).toBe(200);
  const reg47 = await register(op, old.json.id, { manualSeq: 47, manualPeriod: "II" });
  expect(reg47.status, reg47.text).toBe(200);
  const c47 = await prisma.inquiryCase.findUniqueOrThrow({ where: { id: old.json.id } });
  expect([c47.number, c47.termId]).toEqual(["47/II", term.II]);
  // Pierwsza w III kadencji: nr 1.
  const first = await entry(op, "INTERPELLATION", unit.rada, new Date().toISOString(), { registerNow: true });
  const c1 = await prisma.inquiryCase.findUniqueOrThrow({ where: { id: first.json.id } });
  expect([c1.number, c1.termId]).toEqual(["1/III", term.III]);
  // Inna seria (zapytania) w tym organie: dotychczasowy schemat roczny.
  const q = await entry(op, "QUESTION", unit.rada, new Date().toISOString(), { registerNow: true });
  expect((await prisma.inquiryCase.findUniqueOrThrow({ where: { id: q.json.id } })).number).toMatch(new RegExp(`/${new Date().getFullYear()}$`));
  // Odpowiedź na nr 47 dopisana w III kadencji pozostaje przy sprawie z II.
  const ad = await prisma.inquiryAddressee.findFirstOrThrow({ where: { caseId: old.json.id } });
  const ans = await op.req("POST", `/api/inquiries/${old.json.id}/letters`, { kind: "ANSWER", addresseeId: ad.id, body: "Odpowiedź", receivedAt: new Date().toISOString() });
  expect(ans.status, ans.text).toBe(200);
  expect((await prisma.inquiryCase.findUniqueOrThrow({ where: { id: old.json.id } })).termId).toBe(term.II);
  // Zakończenie obsługi starszej sprawy po zakończeniu kadencji.
  expect((await op.req("POST", `/api/inquiries/${old.json.id}/actions`, { action: "close" })).status).toBe(200);
  // Filtr i licznik: odpowiedź nie zwiększa liczby spraw.
  const inII = (await op.req("GET", `/api/inquiries?kadencja_organu=${term.II}`)).json;
  const inIII = (await op.req("GET", `/api/inquiries?kadencja_organu=${term.III}`)).json;
  expect(inII.rows ?? inII).toHaveLength(1);
  expect((inIII.rows ?? inIII).map((r: { number: string }) => r.number).sort()).toEqual(["1/III", (await prisma.inquiryCase.findUniqueOrThrow({ where: { id: q.json.id } })).number].sort());
  // Eksport z tym samym filtrem.
  const x = await op.req("GET", `/api/inquiries/export?format=xlsx&kadencja_organu=${term.II}`);
  expect(x.status).toBe(200);
  const xt = await xlsxText(x.buf);
  expect(xt).toContain("47/II");
  expect(xt).toContain("Liczba spraw: 1");
  expect(xt).not.toContain("1/III");
  // Projekty w serii ciągłej zachowują kolejność niezależnie od kadencji.
  const d1 = await op.req("POST", "/api/resolutions/drafts", { title: "Projekt II", proposer: "Burmistrz", submittedAt: new Date(`${LAST_WEEK}T10:00:00Z`).toISOString(), orgUnitId: unit.rada });
  const d2 = await op.req("POST", "/api/resolutions/drafts", { title: "Projekt III", proposer: "Burmistrz", submittedAt: new Date().toISOString(), orgUnitId: unit.rada });
  const [p1, p2] = await Promise.all([d1, d2].map((d) => prisma.resolutionDraft.findUniqueOrThrow({ where: { id: d.json.id } })));
  expect(p2.seq).toBe(p1.seq + 1);
  expect([p1.termId, p2.termId]).toEqual([term.II, term.III]);
  const dII = (await op.req("GET", `/api/resolutions/drafts?kadencja_organu=${term.II}`)).json;
  expect(dII.map((r: { id: string }) => r.id)).toEqual([p1.id]);
  // Kadencja używana we wpisach nie może zostać usunięta.
  expect((await op.req("DELETE", `/api/org-units/${unit.rada}/terms/${term.II}`)).status).toBe(409);
});

test("uprawnienie na kadencję: wygasa po II, zostaje konto, grupy i prawo w innym organie", async ({ browser }) => {
  const op = await login(browser, OP, "operator12345");
  // Ten sam układ dat co w organie „rada”, ale II jeszcze trwa (korekta dat poniżej ją kończy).
  const base = `/api/org-units/${unit.edge}/terms`;
  const ii = await op.req("POST", base, { label: "II", startsOn: "2018-11-01", endsOn: null });
  term.EDGE_II = ii.json.id;
  expect((await op.req("POST", "/api/inquiries/grants", { userId: u.a, orgUnitId: unit.edge, termId: term.EDGE_II })).status).toBe(200);
  expect((await op.req("POST", "/api/inquiries/grants", { userId: u.a, orgUnitId: unit.kom })).status).toBe(200); // bezterminowe
  // Kadencja spoza organu prawa - odrzucona.
  expect((await op.req("POST", "/api/inquiries/grants", { userId: u.b, orgUnitId: unit.edge, termId: term.KOM })).status).toBe(400);
  const a = await login(browser, mail("a"));
  const draft = (orgUnitId: string) => a.req("POST", "/api/inquiries", { kind: "INTERPELLATION", title: `Pismo ${RUN}`, body: "x", orgUnitId, addressees: [{ name: "Wójt" }] });
  const before = await draft(unit.edge);
  expect(before.status, before.text).toBe(200);
  expect((await a.req("POST", `/api/inquiries/${before.json.id}/actions`, { action: "submit" })).status).toBe(200);
  expect((await prisma.inquiryCase.findUniqueOrThrow({ where: { id: before.json.id } })).termId).toBe(term.EDGE_II);

  // Koniec II kadencji (korekta dat) i początek III od dziś.
  expect((await op.req("PATCH", `${base}/${term.EDGE_II}`, { endsOn: YESTERDAY })).status).toBe(200);
  const iii = await op.req("POST", base, { label: "III", startsOn: TODAY });
  expect(iii.status).toBe(200);
  // Otwarta sesja i bezpośrednie API: brak prawa w organie, prawo w komisji bez zmian.
  expect((await draft(unit.edge)).status).toBe(403);
  expect((await draft(unit.kom)).status).toBe(200);
  const me = (await a.req("GET", "/api/inquiries/me")).json;
  expect(me.scopes.map((s: { id: string }) => s.id)).toEqual([unit.kom]);
  // Filtr archiwalny nie przywraca prawa; wcześniejsza sprawa zostaje przy II.
  await a.req("GET", `/api/inquiries?kadencja_organu=${term.EDGE_II}`);
  expect((await draft(unit.edge)).status).toBe(403);
  expect((await prisma.inquiryCase.findUniqueOrThrow({ where: { id: before.json.id } })).termId).toBe(term.EDGE_II);
  // Konto i grupy bez zmian; zmiana członka w trakcie kadencji nie dotyczy uprawnienia.
  expect((await prisma.user.findUniqueOrThrow({ where: { id: u.a } })).active).toBe(true);
  expect(await prisma.orgUnitMember.count({ where: { userId: u.a, orgUnitId: { in: [unit.edge, unit.kom] } } })).toBe(2);
  await prisma.orgUnitMember.updateMany({ where: { userId: u.b, orgUnitId: unit.kom }, data: { validTo: new Date() } });
  expect((await draft(unit.kom)).status).toBe(200);
  // Prawo nie przechodzi automatycznie na III; widoczne w liście jako nieobowiązujące.
  const grants = (await op.req("GET", "/api/inquiries/grants")).json.filter((g: { userId: string }) => g.userId === u.a);
  expect(grants.find((g: { term: { id: string } | null }) => g.term?.id === term.EDGE_II).term.current).toBe(false);
  // Uprawnienie blokuje usunięcie kadencji.
  expect((await op.req("DELETE", `${base}/${term.EDGE_II}`)).status).toBe(409);
});

test("dzień graniczny, przerwa, równoczesne numery, ponowienie, stare wpisy i aktualizacja", async ({ browser }) => {
  test.setTimeout(90_000);
  const op = await login(browser, OP, "operator12345");
  const org = unit.kom;
  // Starszy wpis sprzed wprowadzenia kadencji (bez przypisania).
  const legacy = await prisma.inquiryCase.create({ data: { kind: "QUESTION", title: `Dawna ${RUN}`, orgUnitId: org, status: "SUBMITTED", receivedAt: new Date("2019-03-01T10:00:00Z"), number: null } });
  // Komisja: II od 2019-01-01 otwarta; zamykam ją i dodaję 2020-H1, 2020-H2 i III po przerwie.
  expect((await op.req("PATCH", `/api/org-units/${org}/terms/${term.KOM}`, { endsOn: "2019-12-31" })).status).toBe(200);
  for (const [label, s, e] of [["H1", "2020-01-01", "2020-06-30"], ["H2", "2020-07-01", "2020-12-31"], ["P", "2021-02-01", null]] as const) {
    const r = await op.req("POST", `/api/org-units/${org}/terms`, { label, startsOn: s, endsOn: e });
    expect(r.status, r.text).toBe(200);
    term[label] = r.json.id;
  }
  // Aktualizacja: numeracja roczna trwa po dodaniu kadencji, dopóki seria nie zostanie przełączona.
  const y = await entry(op, "QUESTION", org, "2020-03-01T10:00:00Z", { registerNow: true });
  expect((await prisma.inquiryCase.findUniqueOrThrow({ where: { id: y.json.id } })).number).toMatch(/\/2020$/);
  expect((await op.req("PATCH", `/api/org-units/${org}`, { termNumbering: ["QUESTION", "DRAFT"] })).status).toBe(200);
  // Dzień graniczny w strefie instalacji: 30.06 23:30 -> H1, 01.07 00:30 -> H2.
  const late = await entry(op, "QUESTION", org, "2020-06-30T21:30:00Z", { registerNow: true });
  const early = await entry(op, "QUESTION", org, "2020-06-30T22:30:00Z", { registerNow: true });
  const [l, e] = await Promise.all([late, early].map((x) => prisma.inquiryCase.findUniqueOrThrow({ where: { id: x.json.id } })));
  expect([l.termId, l.number]).toEqual([term.H1, "1/H1"]);
  expect([e.termId, e.number]).toEqual([term.H2, "1/H2"]);
  // Przerwa między kadencjami: wpis zostaje, numer w serii kadencyjnej wstrzymany z informacją.
  const gap = await entry(op, "QUESTION", org, "2021-01-15T10:00:00Z");
  expect(gap.status).toBe(200);
  const gr = await register(op, gap.json.id);
  expect(gr.status).toBe(409);
  expect(gr.text).toContain("Brak kadencji");
  const g = await prisma.inquiryCase.findUniqueOrThrow({ where: { id: gap.json.id } });
  expect([g.number, g.termId, g.status]).toEqual([null, null, "SUBMITTED"]);
  // Inne funkcje działają: lista i projekt w serii kadencyjnej w przerwie odrzucony bez wpisu.
  expect((await op.req("GET", "/api/inquiries")).status).toBe(200);
  const dGap = await op.req("POST", "/api/resolutions/drafts", { title: "W przerwie", proposer: "x", submittedAt: "2021-01-15T10:00:00Z", orgUnitId: org });
  expect(dGap.status).toBe(409);
  // Równoczesne nadanie numerów w kadencji P: bez duplikatów.
  const many = await Promise.all(Array.from({ length: 6 }, () => entry(op, "QUESTION", org, "2021-03-01T10:00:00Z")));
  const regs = await Promise.all(many.map((m) => register(op, m.json.id)));
  regs.forEach((r) => expect(r.status, r.text).toBe(200));
  const nums = (await prisma.inquiryCase.findMany({ where: { id: { in: many.map((m) => m.json.id) } } })).map((c) => c.seq).sort((a, b) => a! - b!);
  expect(nums).toEqual([1, 2, 3, 4, 5, 6]);
  // Ponowienie żądania: ten sam klucz - ten sam projekt i numer (także równocześnie).
  const body = { title: "Projekt P", proposer: "x", submittedAt: "2021-03-02T10:00:00Z", orgUnitId: org, requestKey: `rk-${RUN}-1` };
  const [r1, r2] = await Promise.all([op.req("POST", "/api/resolutions/drafts", body), op.req("POST", "/api/resolutions/drafts", body)]);
  expect(r1.json.id).toBe(r2.json.id);
  expect(r1.json.number).toBe(r2.json.number);
  expect(await prisma.resolutionDraft.count({ where: { requestKey: `rk-${RUN}-1` } })).toBe(1);
  const ek = { requestKey: `rk-${RUN}-2` };
  const [e1, e2] = await Promise.all([entry(op, "QUESTION", org, "2021-03-03T10:00:00Z", { registerNow: true, ...ek }), entry(op, "QUESTION", org, "2021-03-03T10:00:00Z", { registerNow: true, ...ek })]);
  expect(e1.json.id).toBe(e2.json.id);
  expect((await prisma.inquiryCase.findUniqueOrThrow({ where: { id: e1.json.id } })).seq).toBe(7);
  // Stare wpisy: filtr „Bez przypisania”, przypisanie tylko na decyzję operatora.
  const none = (await op.req("GET", "/api/inquiries?kadencja_organu=none")).json;
  expect((none.rows ?? none).map((r: { id: string }) => r.id)).toContain(legacy.id);
  const preview = (await op.req("POST", `/api/org-units/${org}/terms/assign`, { apply: false })).json;
  expect(preview.inquiries).toBeGreaterThanOrEqual(1);
  expect((await prisma.inquiryCase.findUniqueOrThrow({ where: { id: legacy.id } })).termId).toBeNull();
  await op.req("POST", `/api/org-units/${org}/terms/assign`, { apply: true });
  expect((await prisma.inquiryCase.findUniqueOrThrow({ where: { id: legacy.id } })).termId).toBe(term.KOM);
  // Korekta dat kadencji nie przenosi wpisów już przypisanych.
  expect((await op.req("PATCH", `/api/org-units/${org}/terms/${term.H2}`, { startsOn: "2020-06-15" })).status).toBe(409); // nakładanie na H1
  expect((await op.req("PATCH", `/api/org-units/${org}/terms/${term.H1}`, { endsOn: "2020-06-29" })).status).toBe(200);
  expect((await prisma.inquiryCase.findUniqueOrThrow({ where: { id: l.id } })).termId).toBe(term.H1);
});
