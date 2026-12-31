import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import JSZip from "jszip";

/**
 * Brief 1/8: interpretacja „przyjęto/odrzucono” wyłącznie w panelu operatora i na ekranie
 * przewodniczącego właściwego posiedzenia. Radny (także przewodniczący w zwykłym widoku),
 * ekran sali, OBS, widok publiczny i pliki - tylko liczby. Publicznie wyłącznie przeprowadzone
 * głosowania. Przypadki: wynik dodatni, ujemny, pakiet, tajne, korekta, brak kworum, odświeżenie.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/decision-audience.spec.ts
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP = `da-op-${RUN}@test.local`;
const A = `da-a-${RUN}@test.local`;
const B = `da-b-${RUN}@test.local`;
const C = `da-c-${RUN}@test.local`;
const MID = `da${RUN}`.slice(0, 16);
const ids: Record<string, string> = {};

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
    const r = await ctx.request.fetch(url, { method, data, failOnStatusCode: false });
    const body = await r.body();
    const text = body.toString("utf8");
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* tekst */ }
    return { status: r.status(), json, text, body };
  };
  return { ctx, page, req };
}

const WORDS = /przyj[eę]to|odrzucono|wniosek przyj|pominięto z powodu/i;

/** Brak oceny wniosku: żadnego logicznego resultPassed/passed i żadnych słów rozstrzygnięcia. */
function assertNoDecision(where: string, x: unknown) {
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) { v.forEach((e, i) => walk(e, `${path}[${i}]`)); return; }
    if (v && typeof v === "object") {
      for (const [k, val] of Object.entries(v)) {
        if ((k === "resultPassed" || k === "passed") && typeof val === "boolean") throw new Error(`${where}: ${path}.${k} = ${val}`);
        walk(val, `${path}.${k}`);
      }
      return;
    }
    if (typeof v === "string" && WORDS.test(v)) throw new Error(`${where}: ${path} = "${v.slice(0, 120)}"`);
  };
  walk(x, "$");
}
const assertNoWords = (where: string, text: string) => {
  const m = text.match(WORDS);
  if (m) throw new Error(`${where}: "${text.slice(Math.max(0, m.index! - 60), m.index! + 60)}"`);
};
const docxText = async (buf: Buffer) => {
  const zip = await JSZip.loadAsync(buf);
  return (await zip.file("word/document.xml")!.async("string")).replace(/<[^>]+>/g, "");
};

test.beforeAll(async () => {
  await prisma.user.create({ data: { email: OP, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Ocena", role: "OPERATOR" } });
  await prisma.meeting.create({ data: { id: MID, number: `R/${RUN}`, name: "Posiedzenie odbiorców wyniku", scheduledAt: new Date(Date.now() + 3600_000), status: "PREPARED", publicEnabled: true } });
  ids.item = (await prisma.agendaItem.create({ data: { meetingId: MID, order: 1, number: "1", title: "Punkt z materiałem publicznym" } })).id;
  for (const [k, email, first, chair] of [["a", A, "Anna", false], ["b", B, "Bogdan", false], ["c", C, "Celina", true]] as const) {
    const u = await prisma.user.create({ data: { email, passwordHash: await bcrypt.hash("radny12345", 10), firstName: first, lastName: `Odbiorca${k.toUpperCase()}`, role: "PARTICIPANT" } });
    ids[k] = u.id;
    ids[`mp_${k}`] = (await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: u.id, hasVotingRight: true, isChairperson: chair } })).id;
  }
});

test.afterAll(async () => {
  await prisma.meeting.deleteMany({ where: { id: MID } });
  await prisma.user.deleteMany({ where: { email: { in: [OP, A, B, C] } } });
  await prisma.$disconnect();
});

test("ocena wniosku tylko u operatora i przewodniczącego", async ({ browser }) => {
  test.setTimeout(240_000);
  const op = await login(browser, OP, "operator12345");
  const ra = await login(browser, A, "radny12345");
  const rb = await login(browser, B, "radny12345");
  const ch = await login(browser, C, "radny12345");
  const pub = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000" });
  const pubGet = async (url: string) => { const r = await pub.request.get(url, { failOnStatusCode: false }); return { status: r.status(), text: await r.text() }; };

  expect((await op.req("POST", `/api/meetings/${MID}/open`)).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status: "PRESENT", allEligible: true })).status).toBe(200);

  const create = async (body: Record<string, unknown>) => {
    const r = await op.req("POST", `/api/meetings/${MID}/votes`, { type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS", agendaItemId: ids.item, ...body });
    expect(r.status, r.text).toBeLessThan(300);
    return r.json.voteId as string;
  };
  const open = async (id: string) => expect((await op.req("POST", `/api/votes/${id}/open`)).status).toBe(200);
  const cast = async (who: typeof ra, id: string, body: Record<string, unknown>) => {
    const r = await who.req("POST", `/api/votes/${id}/cast`, body);
    expect(r.status, r.text).toBe(200);
  };
  const opPassed = async (id: string) => {
    const st = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
    return st.votes.find((v: { id: string }) => v.id === id) as { resultPassed: boolean | null; resultQuorumMet?: boolean | null };
  };
  const chairVote = async (id: string) => {
    const r = await ch.req("GET", `/api/chairperson/${MID}`);
    expect(r.status).toBe(200);
    return r.json;
  };
  /** Widoki poza dwoma ekranami po każdym zamknięciu (ostatnie głosowanie na ekranie sali / u radnego). */
  const othersClean = async (label: string, id: string) => {
    for (const [who, r] of [["radny", ra], ["przewodniczący w widoku radnego", ch]] as const) {
      const s = await r.req("GET", `/api/me/session?m=${MID}`);
      expect(s.status).toBe(200);
      assertNoDecision(`${label}: /api/me/session (${who})`, s.json);
      const rep = await r.req("GET", `/api/votes/${id}/participant-report`);
      expect(rep.status, rep.text).toBe(200);
      assertNoDecision(`${label}: participant-report (${who})`, rep.json);
    }
    const disp = await rb.req("GET", `/api/display/${MID}`);
    expect(disp.status).toBe(200);
    assertNoDecision(`${label}: /api/display (sala, mini, OBS)`, disp.json);
    return disp.json;
  };

  // 1. Wynik dodatni (jawne).
  const v1 = await create({ title: "Wniosek pierwszy" });
  await open(v1);
  await cast(ra, v1, { choice: "YES" }); await cast(rb, v1, { choice: "YES" }); await cast(ch, v1, { choice: "NO" });
  const c1 = await op.req("POST", `/api/votes/${v1}/close`);
  expect(c1.json).toEqual({ ok: true, passed: true });
  expect((await opPassed(v1)).resultPassed).toBe(true);
  let d = await othersClean("dodatni", v1);
  expect(d.lastClosedVote).toMatchObject({ id: v1, resultYes: 2, resultNo: 1, resultAbstain: 0, resultPassed: null });
  const cv = await chairVote(v1);
  expect(JSON.stringify(cv)).toContain(`"resultPassed":true`);

  // 2. Wynik ujemny; zamyka przewodniczący z widoku radnego - odpowiedź bez oceny.
  const v2 = await create({ title: "Wniosek drugi" });
  await open(v2);
  await cast(ra, v2, { choice: "NO" }); await cast(rb, v2, { choice: "NO" }); await cast(ch, v2, { choice: "YES" });
  const c2 = await ch.req("POST", `/api/votes/${v2}/close`);
  expect(c2.status).toBe(200);
  expect(c2.json).toEqual({ ok: true });
  expect((await opPassed(v2)).resultPassed).toBe(false);
  d = await othersClean("ujemny", v2);
  expect(d.lastClosedVote).toMatchObject({ resultYes: 1, resultNo: 2 });

  // 3. Pakiet: pozycja przyjęta i odrzucona - poza dwoma ekranami bez oceny pozycji.
  const v3 = await create({ title: "Pakiet zmian", type: "PACKAGE", options: [{ label: "Zmiana A", positionNumber: "1" }, { label: "Zmiana B", positionNumber: "2" }] });
  await open(v3);
  const opts = await prisma.voteOption.findMany({ where: { voteId: v3 }, orderBy: { order: "asc" } });
  for (const r of [ra, rb, ch]) await cast(r, v3, { packageChoices: [{ optionId: opts[0].id, choice: "YES" }, { optionId: opts[1].id, choice: "NO" }] });
  expect((await op.req("POST", `/api/votes/${v3}/close`)).status).toBe(200);
  const o3 = await prisma.voteOption.findMany({ where: { voteId: v3 }, orderBy: { order: "asc" } });
  expect(o3.map((o) => o.resultPassed)).toEqual([true, false]);
  d = await othersClean("pakiet", v3);
  expect(d.lastClosedVote.packagePositions.map((p: { yes: number; no: number; passed: unknown }) => [p.yes, p.no, p.passed])).toEqual([[3, 0, null], [0, 3, null]]);

  // 4. Tajne: liczby po zamknięciu, bez oceny.
  const v4 = await create({ title: "Wniosek tajny", visibility: "SECRET", majorityKind: "ABSOLUTE", majorityBase: "OF_FULL_BODY" });
  await open(v4);
  for (const r of [ra, rb, ch]) await cast(r, v4, { choice: "YES" });
  expect((await op.req("POST", `/api/votes/${v4}/close`)).status).toBe(200);
  expect((await opPassed(v4)).resultPassed).toBe(true);
  d = await othersClean("tajne", v4);
  expect(d.lastClosedVote).toMatchObject({ resultYes: 3, resultPassed: null });
  // Zwykła informacja o wymaganej większości zostaje.
  expect(d.lastClosedVote.majorityThreshold).toBe(2);

  // 5. Korekta większości: ocena zmienia się tylko u operatora i przewodniczącego.
  const v5 = await create({ title: "Wniosek do korekty" });
  await open(v5);
  await cast(ra, v5, { choice: "YES" }); await cast(rb, v5, { choice: "ABSTAIN" }); await cast(ch, v5, { choice: "ABSTAIN" });
  expect((await op.req("POST", `/api/votes/${v5}/close`)).json.passed).toBe(true);
  const rc = await op.req("POST", `/api/votes/${v5}/recompute-majority`, { majorityKind: "ABSOLUTE", majorityBase: "OF_VOTERS" });
  expect(rc.json).toMatchObject({ ok: true, passed: false });
  expect((await opPassed(v5)).resultPassed).toBe(false);
  const cv5 = (await chairVote(v5)) as { recentVotes?: { id: string; resultPassed: boolean | null }[] };
  expect(JSON.stringify(cv5)).toContain(`"resultPassed":false`);
  d = await othersClean("korekta", v5);
  expect(d.lastClosedVote).toMatchObject({ resultYes: 1, resultAbstain: 2, resultPassed: null });

  // 6. Pozycje nieprzeprowadzone: przygotowana i anulowana - tylko u operatora.
  const v6 = await create({ title: "Pozycja przygotowana nieotwarta" });
  const v7 = await create({ title: "Pozycja anulowana przed otwarciem" });
  expect((await op.req("POST", `/api/votes/${v7}/cancel`)).status).toBe(200);
  const st = (await op.req("GET", `/api/meetings/${MID}/state`)).json;
  expect(st.votes.map((v: { id: string }) => v.id)).toEqual(expect.arrayContaining([v6, v7]));

  // 7. Brak kworum: obecna tylko jedna osoba.
  await prisma.attendance.updateMany({ where: { participantId: { in: [ids.mp_b, ids.mp_c] } }, data: { status: "ABSENT" } });
  const v8 = await create({ title: "Wniosek bez kworum" });
  await open(v8);
  await cast(ra, v8, { choice: "YES" });
  expect((await op.req("POST", `/api/votes/${v8}/close`)).status).toBe(200);
  const q8 = await prisma.vote.findUniqueOrThrow({ where: { id: v8 } });
  expect(q8.resultQuorumMet).toBe(false);
  // Etap 4/8: brak kworum - bez skutecznego rozstrzygnięcia; wynik arytmetyczny zachowany.
  expect(q8.resultPassed).toBeNull();
  expect(q8.resultArithmetic).not.toBeNull();
  d = await othersClean("brak kworum", v8);
  expect(d.lastClosedVote).toMatchObject({ resultYes: 1, resultPassed: null });

  // Publicznie: strona, szczegóły, dane PDF - liczby bez oceny; tylko przeprowadzone głosowania.
  const conducted = [v1, v2, v3, v4, v5, v8];
  const page = await pubGet(`/public/${MID}`);
  expect(page.status).toBe(200);
  assertNoWords("public page", page.text);
  expect(page.text).toContain("Punkt z materiałem publicznym");
  expect(page.text).not.toContain("Pozycja przygotowana");
  expect(page.text).not.toContain("Pozycja anulowana");
  expect(page.text).not.toMatch(/anulowane|przerwane|bezprzedmiotowe/i);
  for (const id of conducted) {
    const p = await pubGet(`/public/${MID}/glosowanie/${id}`);
    expect(p.status).toBe(200);
    assertNoWords(`public vote ${id}`, p.text);
  }
  for (const id of [v6, v7]) expect((await pubGet(`/public/${MID}/glosowanie/${id}`)).status).toBe(404);
  const prd = await pub.request.get(`/api/public/meetings/${MID}/report-data`);
  const prdJson = await prd.json();
  assertNoDecision("public report-data", prdJson);
  expect(prdJson.reports.length).toBe(conducted.length);
  expect(prdJson.reports.find((r: { voteId: string }) => r.voteId === v1).summaryParts).toEqual(expect.arrayContaining(["ZA - 2", "PRZECIW - 1"]));

  // Widok posiedzenia radnego (stan początkowy strony) i ekrany bez sesji operatora.
  const mp = await ra.req("GET", `/session/posiedzenie/${MID}`);
  expect(mp.status).toBe(200);
  assertNoWords("participant meeting page", mp.text);

  // Pliki - także pobierane przez operatora - bez oceny wniosku.
  const csv = await op.req("GET", `/api/meetings/${MID}/reports/votes.csv`);
  expect(csv.status).toBe(200);
  assertNoWords("votes.csv", csv.text);
  for (const id of conducted) {
    const r = await op.req("GET", `/api/votes/${id}/report.csv`);
    expect(r.status).toBe(200);
    assertNoWords(`report.csv ${id}`, r.text);
  }
  const rd = await op.req("GET", `/api/meetings/${MID}/report-data`);
  expect(rd.status).toBe(200);
  assertNoDecision("operator report-data (PDF)", rd.json);
  const vr = await op.req("GET", `/api/meetings/${MID}/votes-report?format=docx&participation=1`);
  expect(vr.status).toBe(200);
  const vrText = await docxText(vr.body);
  expect(vrText).toContain("Wniosek pierwszy");
  assertNoWords("votes-report docx", vrText);
  expect((await op.req("GET", `/api/meetings/${MID}/votes-report`)).status).toBe(200);
  const pr = await op.req("GET", `/api/meetings/${MID}/protocol/export?format=docx`);
  expect(pr.status, pr.text.slice(0, 200)).toBe(200);
  const prText = await docxText(pr.body);
  expect(prText).toContain("Wniosek pierwszy");
  assertNoWords("protocol docx", prText);

  // Ekran przewodniczącego: bez dostępu dla radnego; zmiana przewodniczącego odbiera dostęp od razu.
  expect((await ra.req("GET", `/api/chairperson/${MID}`)).status).toBe(403);
  expect((await ra.req("GET", `/api/meetings/${MID}/state`)).status).toBeGreaterThanOrEqual(401);
  await ch.page.goto(`/chairperson/${MID}`);
  await expect(ch.page.getByText("Wniosek bez kworum").first()).toBeVisible();
  await prisma.meetingParticipant.update({ where: { id: ids.mp_c }, data: { isChairperson: false } });
  await prisma.meetingParticipant.update({ where: { id: ids.mp_a }, data: { isChairperson: true } });
  await expect(ch.page.getByText("Brak dostępu do ekranu przewodniczącego tego posiedzenia.")).toBeVisible();
  await expect(ch.page.getByText("Wniosek bez kworum")).toHaveCount(0);
  expect((await ch.req("GET", `/api/chairperson/${MID}`)).status).toBe(403);
  expect((await ra.req("GET", `/api/chairperson/${MID}`)).status).toBe(200);
  // Nowy przewodniczący w zwykłym widoku radnego - dalej dane radnego.
  assertNoDecision("nowy przewodniczący /api/me/session", (await ra.req("GET", `/api/me/session?m=${MID}`)).json);

  // Odświeżenie: ekran sali po przeładowaniu i nowy odczyt - bez oceny w DOM.
  const settle = async (pg: typeof rb.page, text?: string) => {
    if (text) await expect(pg.getByText(text).first()).toBeVisible({ timeout: 15_000 });
    else await pg.waitForTimeout(2500);
    return pg.locator("body").innerText();
  };
  await rb.page.goto(`/display/${MID}`);
  assertNoWords("display DOM", await settle(rb.page, "Wniosek bez kworum"));
  await rb.page.reload();
  assertNoWords("display DOM po odświeżeniu", await settle(rb.page, "Wniosek bez kworum"));
  await rb.page.goto(`/overlay/${MID}`);
  assertNoWords("overlay DOM", await settle(rb.page));
  await ra.page.goto(`/session?m=${MID}`);
  assertNoWords("participant DOM", await settle(ra.page));

  // Wynik wewnętrzny zachowany do zależności i korekt.
  const stored = await prisma.vote.findMany({ where: { id: { in: [v1, v2, v4, v5] } }, select: { id: true, resultPassed: true } });
  expect(Object.fromEntries(stored.map((s) => [s.id, s.resultPassed]))).toEqual({ [v1]: true, [v2]: false, [v4]: true, [v5]: false });

  await pub.close();
  for (const x of [op, ra, rb, ch]) await x.ctx.close();
});
