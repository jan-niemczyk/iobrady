import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

/**
 * Rozdz. 20: obecność innej osoby przy edycji i wykrywanie konfliktu zapisu (bez cichego nadpisania).
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/edit-conflict.spec.ts
 */

const prisma = new PrismaClient();
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const RUN = Date.now().toString(36);
let postId = "";

test.describe.configure({ mode: "serial" });
test.use({ launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH, args: ["--no-sandbox"] } : {} });

async function login(browser: Browser, email: string, password: string) {
  const ctx = await browser.newContext({ baseURL: BASE });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  return { ctx, page };
}

test.afterAll(async () => {
  if (postId) {
    await prisma.infoPost.deleteMany({ where: { id: postId } });
    await prisma.auditLog.deleteMany({ where: { action: "INFO_POST_CHANGED", metadata: { path: ["postId"], equals: postId } } });
  }
  await prisma.user.deleteMany({ where: { email: `ec-${RUN}@test.local` } });
  await prisma.$disconnect();
});

test("Informacja: druga osoba widzi obecność, starsza wersja nie nadpisuje po cichu", async ({ browser }) => {
  test.setTimeout(120_000);
  const bcrypt = (await import("bcryptjs")).default;
  await prisma.user.create({ data: { email: `ec-${RUN}@test.local`, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Ewa", lastName: "Konflikt", role: "OPERATOR" } });
  const a = await login(browser, "operator@demo.local", "operator12345");
  const b = await login(browser, `ec-${RUN}@test.local`, "operator12345");
  const cr = await a.ctx.request.post("/api/info", { data: { title: `Test konfliktu ${RUN}`, body: "<p>Pierwotna</p>", audienceAll: true } });
  expect(cr.ok()).toBe(true);
  postId = (await cr.json()).id;

  await a.page.goto(`/info/${postId}`);
  await b.page.goto(`/info/${postId}`);
  await expect(b.page.getByRole("status").filter({ hasText: "Edytuje także:" })).toContainText("Olga Nowicka", { timeout: 20_000 });
  await expect(a.page.getByRole("status").filter({ hasText: "Edytuje także:" })).toContainText("Ewa Konflikt", { timeout: 20_000 });

  // B zapisuje pierwszy; A - na starszej wersji - dostaje wybór zamiast cichego nadpisania.
  const title = b.page.locator("#if-title");
  await title.fill(`Zmiana B ${RUN}`);
  await b.page.getByRole("button", { name: /^Zapisz/ }).first().click();
  await expect.poll(async () => (await prisma.infoPost.findUnique({ where: { id: postId } }))?.title).toBe(`Zmiana B ${RUN}`);

  await a.page.locator("#if-title").fill(`Zmiana A ${RUN}`);
  await a.page.getByRole("button", { name: /^Zapisz/ }).first().click();
  const dlg = a.page.getByRole("dialog");
  await expect(dlg).toContainText("zmieniła w międzyczasie inna osoba");
  expect((await prisma.infoPost.findUnique({ where: { id: postId } }))?.title).toBe(`Zmiana B ${RUN}`);
  // Wczytanie aktualnej wersji.
  await dlg.getByRole("button", { name: "Wczytaj aktualną wersję" }).click();
  await expect(a.page.locator("#if-title")).toHaveValue(`Zmiana B ${RUN}`);

  // Ponowny konflikt i świadome nadpisanie.
  await title.fill(`Zmiana B2 ${RUN}`);
  await b.page.getByRole("button", { name: /^Zapisz/ }).first().click();
  await expect.poll(async () => (await prisma.infoPost.findUnique({ where: { id: postId } }))?.title).toBe(`Zmiana B2 ${RUN}`);
  await a.page.locator("#if-title").fill(`Zmiana A2 ${RUN}`);
  await a.page.getByRole("button", { name: /^Zapisz/ }).first().click();
  await a.page.getByRole("dialog").getByRole("button", { name: "Zostań przy swojej" }).click();
  await a.page.getByRole("dialog").getByRole("button", { name: "Nadpisz" }).click();
  await expect.poll(async () => (await prisma.infoPost.findUnique({ where: { id: postId } }))?.title).toBe(`Zmiana A2 ${RUN}`);

  // API: nieaktualna wersja daje 409, bez wersji - zapis jak dotąd.
  const stale = await a.ctx.request.patch(`/api/info/${postId}`, { data: { title: "x", baseUpdatedAt: "2020-01-01T00:00:00.000Z" }, failOnStatusCode: false });
  expect(stale.status()).toBe(409);
  expect((await stale.json()).conflict).toBe(true);
  // Wyjście z edycji (przejście na inną stronę) zdejmuje obecność.
  await b.page.goto("/info");
  await expect.poll(async () => a.page.getByRole("status").filter({ hasText: "Edytuje także:" }).count(), { timeout: 30_000 }).toBe(0);
  await b.ctx.close();
});
