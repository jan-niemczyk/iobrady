import { test, expect, type Browser, type APIResponse } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Rozdz. 21: próba posiedzenia i gotowość.
 * Próba kopiuje skład, porządek, materiały i przygotowane głosowania; nie wiąże punktów z projektami
 * uchwał, nie zmienia rejestrów, nie ma widoku publicznego ani zawiadomień, jest poza kalendarzem
 * i zestawieniami obecności. Panel gotowości pokazuje niekompletne głosowania i brak materiału.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/rehearsal.spec.ts
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP_EMAIL = `reh-op-${RUN}@test.local`;
const email = (k: string) => `reh-${k}-${RUN}@test.local`;
const uid: Record<string, string> = {};
let MID = "", RID = "", DRAFT = "";

test.describe.configure({ mode: "serial" });
test.use({ launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH, args: ["--no-sandbox"] } : {} });

async function login(browser: Browser, mail: string, pw: string) {
  const ctx = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000" });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.fill("#email", mail);
  await page.fill("#password", pw);
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  const req = async (method: string, url: string, data?: unknown) => {
    const r: APIResponse = await ctx.request.fetch(url, { method, data, failOnStatusCode: false });
    const text = await r.text();
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* tekst */ }
    return { status: r.status(), text, json };
  };
  return { ctx, page, req };
}

test.beforeAll(async () => {
  await prisma.user.create({ data: { email: OP_EMAIL, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Próby", role: "OPERATOR" } });
  const hash = await bcrypt.hash("radny12345", 10);
  for (const k of ["a", "b", "c"]) {
    const u = await prisma.user.create({ data: { email: email(k), passwordHash: hash, firstName: `Radna${k}`, lastName: `Próbna${k}`, role: "PARTICIPANT" } });
    uid[k] = u.id;
  }
  const d = await prisma.resolutionDraft.create({ data: { number: `P-${RUN}`, seq: 900001, period: `test|${RUN}`, year: 2026, title: "Projekt próbny", proposer: "Test", submittedAt: new Date() } });
  DRAFT = d.id;
  const m = await prisma.meeting.create({
    data: {
      id: `reh${RUN}`, number: `R/${RUN}`, name: `Sesja próbna ${RUN}`, scheduledAt: new Date(Date.now() + 86400_000), status: "PREPARED",
      participants: { create: [
        { userId: uid.a, isChairperson: true }, { userId: uid.b }, { userId: uid.c, hasVotingRight: false, isInvitedGuest: true },
      ] },
    },
  });
  MID = m.id;
  const item = await prisma.agendaItem.create({ data: { meetingId: MID, order: 1, number: "1", title: "Projekt uchwały", resolutionDraftId: DRAFT } });
  await prisma.agendaItem.create({ data: { meetingId: MID, order: 2, number: "2", title: "Wolne wnioski" } });
  await prisma.vote.create({ data: { meetingId: MID, agendaItemId: item.id, title: "Głosowanie nad projektem", status: "READY" } });
  await prisma.vote.create({ data: { meetingId: MID, title: "Wybór bez kandydatów", type: "LIST", status: "READY" } });
});

test.afterAll(async () => {
  const ids = [MID, RID].filter(Boolean);
  if (ids.length) await prisma.meeting.deleteMany({ where: { id: { in: ids } } });
  await prisma.resolutionDraft.deleteMany({ where: { id: DRAFT || "-" } });
  await prisma.maintenanceRun.deleteMany({ where: { detail: `test ${RUN}` } });
  await prisma.user.deleteMany({ where: { email: { in: [OP_EMAIL, ...["a", "b", "c"].map(email)] } } });
  await prisma.$disconnect();
});

test("próba: kopia bez rejestrów, publicznego widoku, zawiadomień i kalendarza", async ({ browser }) => {
  const op = await login(browser, OP_EMAIL, "operator12345");

  // Gotowość oryginału: lista bez kandydatur (błąd), projekt bez materiału (uwaga), połączenia.
  const ready = await op.req("GET", `/api/meetings/${MID}/readiness`);
  expect(ready.status).toBe(200);
  const texts = (ready.json.issues as { level: string; text: string; area: string }[]);
  expect(texts.some((i) => i.level === "error" && i.text.includes("Wybór bez kandydatów") && i.text.includes("brak kandydatur"))).toBe(true);
  expect(texts.some((i) => i.area === "Materiały" && i.text.includes("bez materiału"))).toBe(true);
  expect(texts.some((i) => i.area === "Połączenia")).toBe(true);
  expect(ready.json.counts).toMatchObject({ items: 2, votes: 2, voters: 2 });

  // Utworzenie próby.
  const r = await op.req("POST", `/api/meetings/${MID}/rehearsal`);
  expect(r.status).toBe(200);
  RID = r.json.id;
  const reh = await prisma.meeting.findUnique({ where: { id: RID }, include: { participants: true, agenda: { orderBy: { order: "asc" } }, votes: true } });
  expect(reh?.isRehearsal).toBe(true);
  expect(reh?.rehearsalOfId).toBe(MID);
  expect(reh?.name.startsWith("Próba - ")).toBe(true);
  expect(reh?.publicEnabled).toBe(false);
  expect(reh?.participants.length).toBe(3);
  expect(reh?.participants.find((p) => p.userId === uid.a)?.isChairperson).toBe(true);
  expect(reh?.participants.find((p) => p.userId === uid.c)?.hasVotingRight).toBe(false);
  expect(reh?.agenda.map((a) => a.title)).toEqual(["Projekt uchwały", "Wolne wnioski"]);
  expect(reh?.agenda.every((a) => a.resolutionDraftId === null)).toBe(true);
  expect(reh?.votes.length).toBe(2);
  expect(reh?.votes.every((v) => v.status === "READY")).toBe(true);
  // Próby nie da się zrobić z próby.
  expect((await op.req("POST", `/api/meetings/${RID}/rehearsal`)).status).toBe(400);

  // Rejestry: punkt próby nie dostaje projektu, głosowanie próby nie jest głosowaniem końcowym.
  const itemId = reh!.agenda[0].id;
  expect((await op.req("PATCH", `/api/agenda/${itemId}`, { resolutionDraftId: DRAFT })).status).toBe(400);
  const vClosed = await prisma.vote.update({ where: { id: reh!.votes.find((v) => v.type === "STANDARD")!.id }, data: { status: "CLOSED", closedAt: new Date(), resultPassed: true } });
  const fin = await op.req("PATCH", `/api/resolutions/drafts/${DRAFT}`, { finalVoteId: vClosed.id });
  expect(fin.status).toBe(409);
  expect((await prisma.resolutionDraft.findUnique({ where: { id: DRAFT } }))?.finalVoteId).toBeNull();

  // Widok publiczny i zawiadomienia.
  expect((await op.req("PATCH", `/api/meetings/${RID}`, { publicEnabled: true })).status).toBe(409);
  const notice = await op.req("POST", `/api/meetings/${RID}/notices`, {});
  expect([409, 404]).toContain(notice.status);

  // Źródła kopii i archiwum nie pokazują próby.
  const src = await op.req("GET", `/api/meetings/${MID}/copy`);
  expect((src.json.meetings as { id: string }[]).some((m) => m.id === RID)).toBe(false);

  // Panel operatora: znacznik próby i link do posiedzenia właściwego; oryginał ma czynność próby.
  await op.page.goto(`/meetings/${RID}`);
  await expect(op.page.locator(".page-kicker .badge", { hasText: "Próba" })).toBeVisible();
  await expect(op.page.getByRole("link", { name: "posiedzenie właściwe" })).toHaveAttribute("href", `/meetings/${MID}`);
  await expect(op.page.getByTestId("readiness")).toBeVisible();
  await op.page.goto(`/meetings/${MID}`);
  await op.page.locator("header.page-header").getByRole("button", { name: "Więcej" }).click();
  await expect(op.page.getByRole("button", { name: "Utwórz próbę posiedzenia" })).toBeVisible();
  await op.ctx.close();
});

test("stan kopii zapasowych w ustawieniach", async ({ browser }) => {
  await prisma.maintenanceRun.create({ data: { kind: "BACKUP", ok: false, detail: `test ${RUN}` } });
  const op = await login(browser, OP_EMAIL, "operator12345");
  await op.page.goto("/settings");
  await op.page.getByRole("tab", { name: "Bezpieczeństwo" }).click();
  const box = op.page.getByTestId("maintenance-status");
  await expect(box).toBeVisible();
  await expect(box).toContainText(`test ${RUN}`);
  await op.ctx.close();
});
