import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import JSZip from "jszip";
import { execFileSync } from "node:child_process";

/**
 * Brief 2/8: katalog modułów i opcji (docs/MODULY.md). Przełączniki dotyczą całej instalacji,
 * więc plik biegnie w projekcie „global-state” (po pozostałych, pojedynczo), a stan sprzed testu
 * jest odtwarzany. Przypadki: pełne posiedzenie bez rozszerzeń, każdy podłączony moduł osobno,
 * bezpośrednie użycie wyłączonej funkcji, link publiczny, druk bez wysyłki, wybory niezależne od
 * bloków, dane po ponownym włączeniu, odłożone wyłączenie, nowa instalacja i aktualizacja.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/modules.spec.ts
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP = `md-op-${RUN}@test.local`;
const MID = `md${RUN}`.slice(0, 16);
const ids: Record<string, string> = {};
const units: string[] = [];
let saved: { key: string; enabled: boolean }[] = [];

test.describe.configure({ mode: "serial" });
test.use({ launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH, args: ["--no-sandbox"] } : {} });

const MODULES = ["calendar", "notices", "dispatch", "info", "inquiries", "resolutions", "jointCommittees", "deputies", "elections", "voteBlocks"];
const OPTIONS = ["jointDiscussion", "packageVotes", "polls", "booth", "votePin", "proxyCast", "roomPlan"];
const ALL = [...MODULES, ...OPTIONS];

async function login(browser: Browser, email: string, password: string) {
  const ctx = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000" });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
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

/** Bezpośredni zapis przełączników (bez odkładania); serwer trzyma stan w pamięci przez 1 s. */
async function setFeatures(map: Record<string, boolean>) {
  for (const [key, enabled] of Object.entries(map)) {
    await prisma.featureToggle.upsert({ where: { key }, create: { key, enabled }, update: { enabled, pendingDisable: false } });
  }
  await new Promise((r) => setTimeout(r, 1100));
}
const allTo = (on: boolean) => Object.fromEntries(ALL.map((k) => [k, on]));

test.beforeAll(async () => {
  saved = await prisma.featureToggle.findMany({ select: { key: true, enabled: true } });
  await prisma.user.create({ data: { email: OP, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Modułów", role: "OPERATOR" } });
  await prisma.meeting.create({ data: { id: MID, number: `M/${RUN}`, name: "Posiedzenie bez rozszerzeń", scheduledAt: new Date(Date.now() + 3600_000), status: "PREPARED", publicEnabled: true } });
  ids.item = (await prisma.agendaItem.create({ data: { meetingId: MID, order: 1, number: "1", title: "Sprawy bieżące" } })).id;
  for (const k of ["a", "b", "c"]) {
    const u = await prisma.user.create({ data: { email: `md-${k}-${RUN}@test.local`, passwordHash: await bcrypt.hash("radny12345", 10), firstName: k.toUpperCase(), lastName: `Modułowy${k}`, role: "PARTICIPANT" } });
    ids[k] = u.id;
    ids[`mp_${k}`] = (await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: u.id, hasVotingRight: true } })).id;
  }
  for (const n of [1, 2]) units.push((await prisma.orgUnit.create({ data: { name: `Komisja modułów ${n} ${RUN}`, kind: "COMMITTEE" } })).id);
});

test.afterAll(async () => {
  await prisma.featureToggle.deleteMany({ where: { key: { notIn: saved.map((s) => s.key) } } });
  for (const s of saved) await prisma.featureToggle.update({ where: { key: s.key }, data: { enabled: s.enabled, pendingDisable: false } });
  await prisma.noticeTemplate.deleteMany({ where: { name: { contains: RUN } } }).catch(() => undefined);
  await prisma.meeting.deleteMany({ where: { id: MID } });
  await prisma.orgUnit.deleteMany({ where: { id: { in: units } } });
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.$disconnect();
});

test("katalog: tylko operator, opcje poza listą modułów, planowane bez przełącznika", async ({ browser }) => {
  const op = await login(browser, OP, "operator12345");
  const g = await op.req("GET", "/api/settings/features");
  expect(g.status).toBe(200);
  for (const k of ALL) expect(typeof g.json.features[k]).toBe("boolean");
  for (const k of ["portal", "circulation", "weightedVotes", "preVoteQuestions"]) {
    expect(g.json.features[k]).toBe(false);
    expect((await op.req("PATCH", "/api/settings/features", { key: k, enabled: true })).status).toBe(400);
  }
  const p = await login(browser, `md-a-${RUN}@test.local`, "radny12345");
  expect([401, 403]).toContain((await p.req("GET", "/api/settings/features")).status);
  expect([401, 403]).toContain((await p.req("PATCH", "/api/settings/features", { key: "info", enabled: true })).status);

  await setFeatures(allTo(true));
  await op.page.goto("/settings#modules");
  await expect(op.page.locator("[data-feature]")).toHaveCount(MODULES.length);
  for (const k of OPTIONS) await expect(op.page.locator(`[data-feature="${k}"]`)).toHaveCount(0);
  await op.page.getByRole("tab", { name: "Obrady" }).click();
  await expect(op.page.locator("#feat-proxyCast")).toBeVisible();
});

test("pełne posiedzenie bez modułów i opcji; link publiczny niezależny od ustawień", async ({ browser }) => {
  await setFeatures(allTo(false));
  const op = await login(browser, OP, "operator12345");
  expect((await op.req("POST", `/api/meetings/${MID}/open`)).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status: "PRESENT", allEligible: true })).status).toBe(200);
  const v = await op.req("POST", `/api/meetings/${MID}/votes`, { title: "Przyjęcie porządku", type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", agendaItemId: ids.item });
  expect(v.status, v.text).toBe(200);
  ids.v1 = v.json.voteId;
  expect((await op.req("POST", `/api/votes/${ids.v1}/open`)).status).toBe(200);
  for (const k of ["a", "b", "c"]) {
    const p = await login(browser, `md-${k}-${RUN}@test.local`, "radny12345");
    expect((await p.req("POST", `/api/votes/${ids.v1}/cast`, { choice: k === "c" ? "NO" : "YES" })).status).toBe(200);
    await p.ctx.close();
  }
  expect((await op.req("POST", `/api/votes/${ids.v1}/close`)).status).toBe(200);
  const st = await op.req("GET", `/api/meetings/${MID}/state`);
  expect(st.json.features.voteBlocks).toBe(false);

  // Panel operatora bez przycisków wyłączonych funkcji.
  await op.page.goto(`/meetings/${MID}`);
  await expect(op.page.getByText("Przyjęcie porządku").first()).toBeVisible();
  await expect(op.page.getByRole("button", { name: "Seria…" })).toHaveCount(0);
  await expect(op.page.getByRole("button", { name: "Wyślij e-mail" })).toHaveCount(0);

  const pub = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000" });
  expect((await pub.request.get(`/public/${MID}`)).status()).toBe(200);
  expect((await pub.request.get(`/public/${MID}/glosowanie/${ids.v1}`)).status()).toBe(200);
  await setFeatures(allTo(true));
  expect((await pub.request.get(`/public/${MID}`)).status()).toBe(200);
  await pub.close();
});

test("bezpośrednie użycie wyłączonych opcji głosowania: 403; po włączeniu działa", async ({ browser }) => {
  const op = await login(browser, OP, "operator12345");
  const base = { type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", agendaItemId: ids.item };
  const cases: [string, Record<string, unknown>][] = [
    ["packageVotes", { type: "PACKAGE", options: [{ label: "Poprawka 1" }, { label: "Poprawka 2" }] }],
    ["polls", { type: "LIST", pollMode: true, minSelections: 1, maxSelections: 1, options: [{ label: "Tak" }, { label: "Nie" }] }],
    ["booth", { visibility: "SECRET", boothMode: true }],
    ["votePin", { pinRequired: true, pinCode: "1234" }],
  ];
  for (const [key, extra] of cases) {
    await setFeatures({ [key]: false });
    const off = await op.req("POST", `/api/meetings/${MID}/votes`, { ...base, title: `Opcja ${key}`, ...extra });
    expect(off.status, `${key}: ${off.text}`).toBe(403);
    await setFeatures({ [key]: true });
    const on = await op.req("POST", `/api/meetings/${MID}/votes`, { ...base, title: `Opcja ${key}`, ...extra });
    expect(on.status, `${key}: ${on.text}`).toBe(200);
  }

  // Głos operatora w imieniu uczestnika.
  const v = await op.req("POST", `/api/meetings/${MID}/votes`, { ...base, title: "Głos w imieniu" });
  expect((await op.req("POST", `/api/votes/${v.json.voteId}/open`)).status).toBe(200);
  await setFeatures({ proxyCast: false });
  expect((await op.req("POST", `/api/votes/${v.json.voteId}/cast`, { onBehalfUserId: ids.a, choice: "YES" })).status).toBe(403);
  await setFeatures({ proxyCast: true });
  expect((await op.req("POST", `/api/votes/${v.json.voteId}/cast`, { onBehalfUserId: ids.a, choice: "YES" })).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${v.json.voteId}/close`)).status).toBe(200);
});

test("wybory wieloturowe niezależne od bloków głosowań", async ({ browser }) => {
  const op = await login(browser, OP, "operator12345");
  const mk = async (title: string, list: boolean) => {
    const r = await op.req("POST", `/api/meetings/${MID}/votes`, list
      ? { title, type: "LIST", visibility: "SECRET", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", agendaItemId: ids.item, minSelections: 1, maxSelections: 1, options: [{ label: "Adamska Anna" }, { label: "Bielski Jan" }] }
      : { title, type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", agendaItemId: ids.item });
    expect(r.status, r.text).toBe(200);
    return r.json.voteId as string;
  };
  const s1 = await mk("Poprawka A", false);
  const s2 = await mk("Poprawka B", false);
  const l1 = await mk("Wybór - tura 1", true);

  await setFeatures({ voteBlocks: false, elections: true });
  expect((await op.req("POST", `/api/meetings/${MID}/vote-series`, { title: "Blok", voteIds: [s1, s2] })).status).toBe(403);
  const el = await op.req("POST", `/api/meetings/${MID}/vote-series`, { title: "Wybory", kind: "ELECTION", voteIds: [l1], seats: 1, advanceRule: "DROP_LAST" });
  expect(el.status, el.text).toBe(200);

  await setFeatures({ voteBlocks: true, elections: false });
  expect((await op.req("PATCH", `/api/vote-series/${el.json.seriesId}`, { title: "Wybory zmienione" })).status).toBe(403);
  const bl = await op.req("POST", `/api/meetings/${MID}/vote-series`, { title: "Blok", voteIds: [s1, s2] });
  expect(bl.status, bl.text).toBe(200);
  // Zwykła karta kandydatów pozostaje w CORE.
  expect((await op.req("POST", `/api/votes/${l1}/open`)).status).toBe(200);
  expect((await op.req("POST", `/api/votes/${l1}/close`)).status).toBe(200);
  await setFeatures({ elections: true });
  expect((await op.req("GET", `/api/vote-series/${el.json.seriesId}`)).status).toBe(200);
});

test("zastępstwa i wspólne posiedzenia: blokada przypisania, odpięcie zawsze możliwe", async ({ browser }) => {
  const op = await login(browser, OP, "operator12345");
  await setFeatures({ deputies: false, jointCommittees: false });
  const mp = (k: string) => `/api/meeting-participants/${ids[`mp_${k}`]}`;
  expect((await op.req("PATCH", mp("c"), { deputyForUserId: ids.a })).status).toBe(403);
  expect((await op.req("PATCH", mp("c"), { deputyForUserId: null })).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/org-units`, { action: "link", orgUnitIds: [units[0]] })).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/org-units`, { action: "link", orgUnitIds: [units[1]] })).status).toBe(403);
  await setFeatures({ deputies: true, jointCommittees: true });
  expect((await op.req("POST", `/api/meetings/${MID}/org-units`, { action: "link", orgUnitIds: [units[1]] })).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/org-units`, { action: "unlink", orgUnitIds: [units[1]] })).status).toBe(200);
});

test("zawiadomienia: druk bez wysyłki; wysyłka wymaga obu modułów; dane wracają po włączeniu", async ({ browser }) => {
  const op = await login(browser, OP, "operator12345");
  await setFeatures({ notices: true, dispatch: false });
  const t = await op.req("POST", "/api/notice-templates", { name: `Moduły ${RUN}`, content: { title: "ZAWIADOMIENIE", intro: "Zwołuję posiedzenie.", agendaLabel: "Porządek:", agendaPosition: "after-intro", signature: "Przewodniczący", signer: "Jan Nowak", footer: "", footerPageNumbers: false } });
  expect(t.status, t.text).toBe(200);
  const n = await op.req("POST", `/api/meetings/${MID}/notices`, { templateId: t.json.id });
  expect(n.status, n.text).toBe(200);
  const docx = await op.req("GET", `/api/notices/${n.json.id}/docx?tryb=ogolny`);
  expect(docx.status).toBe(200);
  expect(await (await JSZip.loadAsync(docx.body)).file("word/document.xml")!.async("string")).toContain("ZAWIADOMIENIE");
  expect((await op.req("POST", `/api/notices/${n.json.id}/send`, { subject: "Test", body: "Test" })).status).toBe(403);
  expect((await op.req("POST", `/api/meetings/${MID}/email`, { subject: "Test", body: "Test" })).status).toBe(403);

  await setFeatures({ notices: false });
  expect((await op.req("GET", `/api/notices/${n.json.id}`)).status).toBe(200); // odczyt operatora
  expect((await op.req("PATCH", `/api/notices/${n.json.id}`, { recipients: [] })).status).toBe(403);
  expect((await op.req("POST", `/api/meetings/${MID}/notices`, { templateId: t.json.id })).status).toBe(403);
  await setFeatures({ notices: true });
  const back = await op.req("GET", `/api/notices/${n.json.id}`);
  expect(back.json.content.title).toBe("ZAWIADOMIENIE");

  // Informator: radny traci dostęp, operator zachowuje odczyt.
  await setFeatures({ info: false });
  const p = await login(browser, `md-a-${RUN}@test.local`, "radny12345");
  expect((await p.req("GET", "/api/info")).status).toBe(403);
  expect((await op.req("GET", "/api/info")).status).toBe(200);
  expect((await p.page.goto("/session/informacje"))!.status()).toBe(404);
  await setFeatures({ info: true });
  expect((await p.req("GET", "/api/info")).status).toBe(200);
});

test("wyłączenie w trakcie głosowania jest odkładane do jego zakończenia", async ({ browser }) => {
  const op = await login(browser, OP, "operator12345");
  await setFeatures({ votePin: true });
  const v = await op.req("POST", `/api/meetings/${MID}/votes`, { title: "Z PIN-em", type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", agendaItemId: ids.item, pinRequired: true, pinCode: "4321" });
  expect((await op.req("POST", `/api/votes/${v.json.voteId}/open`)).status).toBe(200);
  const off = await op.req("PATCH", "/api/settings/features", { key: "votePin", enabled: false });
  expect(off.status, off.text).toBe(200);
  expect(off.json.pendingDisable).toBe(true);
  expect(off.json.features.votePin).toBe(true);
  expect(off.json.pending).toContain("votePin");
  expect((await op.req("POST", `/api/votes/${v.json.voteId}/close`)).status).toBe(200);
  await new Promise((r) => setTimeout(r, 1100)); // pamięć podręczna stanu (1 s)
  const after = await op.req("GET", "/api/settings/features");
  expect(after.json.features.votePin).toBe(false);
  expect(after.json.pending).not.toContain("votePin");
  const log = await prisma.auditLog.findFirst({ where: { action: "FEATURE_CHANGED", createdAt: { gte: new Date(Date.now() - 60_000) } }, orderBy: { createdAt: "desc" } });
  expect(log).not.toBeNull();
});

test("nowa instalacja: wszystko wyłączone; aktualizacja: zachowane funkcje i jawne wyłączenia", async () => {
  test.setTimeout(240_000);
  const url = new URL(process.env.DATABASE_URL!);
  const run = (db: string, cmd: string[]) => {
    const u = new URL(url); u.pathname = `/${db}`;
    return execFileSync("npx", cmd, { env: { ...process.env, DATABASE_URL: u.toString() }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  };
  const fresh = `iob_fresh_${RUN}`;
  const upgr = `iob_upgr_${RUN}`;
  const client = (db: string) => { const u = new URL(url); u.pathname = `/${db}`; return new PrismaClient({ datasources: { db: { url: u.toString() } } }); };
  try {
    for (const db of [fresh, upgr]) {
      await prisma.$executeRawUnsafe(`CREATE DATABASE "${db}"`);
      run(db, ["prisma", "db", "push", "--skip-generate"]);
    }
    // Nowa instalacja: pusta baza, migracja przed seedem.
    expect(run(fresh, ["tsx", "scripts/post-migrate.ts"])).toContain("nowa instalacja");
    const f = client(fresh);
    expect(await f.featureToggle.count()).toBe(0);
    expect((await f.settings.findUnique({ where: { id: "singleton" } }))?.featuresSeededAt).not.toBeNull();
    await f.$disconnect();

    // Aktualizacja: działająca instalacja z modułem interpelacji wyłączonym, uchwał włączonym.
    const u = client(upgr);
    await u.settings.create({ data: { id: "singleton", setupComplete: true, inquiriesEnabled: false, resolutionsEnabled: true } });
    await u.$disconnect();
    expect(run(upgr, ["tsx", "scripts/post-migrate.ts"])).toContain("aktualizacja");
    const u2 = client(upgr);
    const rows = Object.fromEntries((await u2.featureToggle.findMany()).map((r) => [r.key, r.enabled]));
    expect(rows).toMatchObject({ inquiries: false, resolutions: true, calendar: true, elections: true, voteBlocks: true, booth: true });
    expect(rows.portal).toBeUndefined();
    // Jawne wyłączenie po aktualizacji przetrwa kolejną migrację.
    await u2.featureToggle.update({ where: { key: "calendar" }, data: { enabled: false } });
    await u2.$disconnect();
    run(upgr, ["tsx", "scripts/post-migrate.ts"]);
    const u3 = client(upgr);
    expect((await u3.featureToggle.findUnique({ where: { key: "calendar" } }))?.enabled).toBe(false);
    await u3.$disconnect();
  } finally {
    for (const db of [fresh, upgr]) await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
  }
});
