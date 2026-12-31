import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Loginy niebędące adresami e-mail: zakładanie konta, import, logowanie (także wielkimi literami),
 * odrzucanie niepoprawnych loginów i duplikatów, pomijanie wysyłki e-mail do takich kont.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/login-names.spec.ts
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP = `ln-op-${RUN}@test.local`;
const LOGIN = `jkowalski.${RUN}`;

test.use({ launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH, args: ["--no-sandbox"] } : {} });

async function login(browser: Browser, name: string, password: string) {
  const ctx = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000" });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.fill("#email", name);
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

test.beforeAll(async () => {
  await prisma.user.create({ data: { email: OP, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Loginów", role: "OPERATOR" } });
});
test.afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.$disconnect();
});

test("login bez adresu e-mail: konto, import, logowanie, walidacja, bez wysyłki poczty", async ({ browser }) => {
  const op = await login(browser, OP, "operator12345");
  const base = { firstName: "Jan", lastName: "Kowalski", password: "radny12345" };
  const created = await op.req("POST", "/api/users", { ...base, email: `  ${LOGIN.toUpperCase()} ` });
  expect(created.status, created.text).toBe(200);
  expect((await prisma.user.findUniqueOrThrow({ where: { id: created.json.id } })).email).toBe(LOGIN);
  // Duplikat (inna wielkość liter) i loginy niepoprawne.
  expect((await op.req("POST", "/api/users", { ...base, email: LOGIN })).status).toBeGreaterThanOrEqual(400);
  for (const bad of ["jan kowalski", "x@", "-jan", "jan.", "józef", "a".repeat(65)])
    expect((await op.req("POST", "/api/users", { ...base, email: bad })).status, bad).toBe(400);
  // Adres e-mail nadal działa jako login.
  expect((await op.req("POST", "/api/users", { ...base, email: `jan.${RUN}@test.local` })).status).toBe(200);
  // Import z loginem.
  const imp = await op.req("POST", "/api/users/import", { rows: [{ firstName: "Anna", lastName: "Nowak", email: `anowak-${RUN}` }] });
  expect(imp.status, imp.text).toBe(200);
  expect(await prisma.user.count({ where: { email: `anowak-${RUN}` } })).toBe(1);

  // Logowanie loginem, także wielkimi literami.
  const p = await login(browser, LOGIN.toUpperCase(), "radny12345");
  expect(new URL(p.page.url()).pathname).not.toMatch(/^\/login/);
  await expect(p.page.locator("#email")).toHaveCount(0);

  // Wysyłka e-mail do konta bez adresu: jasna odmowa zamiast próby wysłania.
  const mail = await op.req("POST", "/api/email/send", { userIds: [created.json.id], subject: "Test", body: "Treść" });
  expect(mail.status).toBe(400);
  expect(mail.text).toContain("nie mają adresu e-mail");
  await p.ctx.close();
  await op.ctx.close();
});
