import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { createHmac } from "crypto";

/**
 * Rozdz. 20: weryfikacja dwuetapowa (TOTP) - włączenie, logowanie z kodem, ochrona przed ponownym
 * użyciem kodu, kody odzyskiwania, wymuszenie dla operatorów, reset przez innego operatora.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/totp.spec.ts
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const A = `tf-a-${RUN}@test.local`;
const B = `tf-b-${RUN}@test.local`;
const PASS = "operator12345";
let prevRequired = false;

test.describe.configure({ mode: "serial" });
test.use({ launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH, args: ["--no-sandbox"] } : {} });

function b32(s: string): Buffer {
  const A32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, v = 0; const out: number[] = [];
  for (const ch of s.replace(/[^A-Z2-7]/g, "")) { v = (v << 5) | A32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function totp(secret: string, offset = 0): string {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = createHmac("sha1", b32(secret)).update(msg).digest(); const o = h[h.length - 1] & 15;
  return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000).padStart(6, "0");
}

async function open(browser: Browser) {
  const ctx = await browser.newContext({ baseURL: BASE });
  const page = await ctx.newPage();
  const req = async (method: string, url: string, data?: unknown) => {
    const r = await ctx.request.fetch(url, { method, data, failOnStatusCode: false });
    const text = await r.text(); let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* tekst */ }
    return { status: r.status(), text, json };
  };
  return { ctx, page, req };
}
async function login(browser: Browser, email: string, code?: string) {
  const s = await open(browser);
  await s.page.goto("/login");
  await s.page.fill("#email", email);
  await s.page.fill("#password", PASS);
  await s.page.click('button[type="submit"]');
  if (code !== undefined) {
    await s.page.locator("#code").waitFor();
    await s.page.fill("#code", code);
    await s.page.click('button[type="submit"]');
  }
  return s;
}
const loggedIn = (s: Awaited<ReturnType<typeof open>>) => s.page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 8000 }).then(() => true, () => false);

test.beforeAll(async () => {
  prevRequired = (await prisma.settings.findUnique({ where: { id: "singleton" } }))?.totpRequiredOperators ?? false;
  for (const [email, name] of [[A, "Adam"], [B, "Beata"]]) await prisma.user.create({ data: { email, passwordHash: await bcrypt.hash(PASS, 10), firstName: name, lastName: "Dwuetap", role: "OPERATOR" } });
});
test.afterAll(async () => {
  await prisma.settings.update({ where: { id: "singleton" }, data: { totpRequiredOperators: prevRequired } }).catch(() => {});
  await prisma.user.deleteMany({ where: { email: { in: [A, B] } } });
  await prisma.$disconnect();
});

test("2FA: włączenie, logowanie z kodem, powtórzony kod, kody odzyskiwania", async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await login(browser, A);
  expect(await loggedIn(a)).toBe(true);
  const st = (await a.req("POST", "/api/account/2fa", { action: "start" })).json;
  expect(st.qr).toContain("<svg");
  expect((await a.req("POST", "/api/account/2fa", { action: "confirm", code: "000000" })).status).toBe(400);
  const conf = await a.req("POST", "/api/account/2fa", { action: "confirm", code: totp(st.secret) });
  expect(conf.status).toBe(200);
  const recovery: string[] = conf.json.recoveryCodes;
  expect(recovery.length).toBe(10);
  const u = await prisma.user.findUniqueOrThrow({ where: { email: A } });
  expect(u.totpSecret).not.toContain(st.secret); // zaszyfrowany
  expect(u.totpRecovery).not.toContain(recovery[0]); // tylko skróty

  // Bez kodu nie ma sesji; zły kod - komunikat.
  const s1 = await login(browser, A);
  await expect(s1.page.locator("#code")).toBeVisible();
  expect(s1.page.url()).toContain("/login");
  await s1.page.fill("#code", "123456");
  await s1.page.click('button[type="submit"]');
  await expect(s1.page.locator("#login-error")).toContainText("Nieprawidłowy kod");

  // Kod z następnego kroku (poprzedni został zużyty przy włączeniu), potem ten sam kod drugi raz - odrzucony.
  const next = totp(st.secret, 1);
  const s2 = await login(browser, A, next);
  expect(await loggedIn(s2)).toBe(true);
  const s3 = await login(browser, A, next);
  await expect(s3.page.locator("#login-error")).toContainText("Nieprawidłowy kod");

  // Kod odzyskiwania działa jeden raz.
  const s4 = await login(browser, A, recovery[0].toLowerCase());
  expect(await loggedIn(s4)).toBe(true);
  const s5 = await login(browser, A, recovery[0]);
  await expect(s5.page.locator("#login-error")).toContainText("Nieprawidłowy kod");
  expect((await s4.req("GET", "/api/account/2fa")).json.recoveryLeft).toBe(9);

  // Wyłączenie wymaga hasła i kodu.
  expect((await s4.req("POST", "/api/account/2fa", { action: "disable", code: totp(st.secret, 1), password: "zle-haslo" })).status).toBe(400);
});

test("2FA: wymuszenie dla operatorów i reset przez innego operatora", async ({ browser }) => {
  test.setTimeout(120_000);
  // A ma 2FA z poprzedniego testu; B nie ma.
  const aSecretUser = await prisma.user.findUniqueOrThrow({ where: { email: A } });
  expect(aSecretUser.totpEnabledAt).not.toBeNull();
  await prisma.settings.update({ where: { id: "singleton" }, data: { totpRequiredOperators: true } });
  const b = await login(browser, B);
  await b.page.waitForURL((u) => u.pathname.startsWith("/account"));
  expect(b.page.url()).toContain("2fa=1");
  expect((await b.req("GET", "/api/rooms")).status).toBe(403);
  await b.page.goto("/dashboard");
  await b.page.waitForURL((u) => u.pathname.startsWith("/account"));
  await expect(b.page.getByText("Weryfikacja dwuetapowa jest wymagana dla tego konta.")).toBeVisible();
  // Wymaganej nie da się wyłączyć - konfiguracja odblokowuje resztę.
  const st = (await b.req("POST", "/api/account/2fa", { action: "start" })).json;
  expect((await b.req("POST", "/api/account/2fa", { action: "confirm", code: totp(st.secret) })).status).toBe(200);
  await expect.poll(async () => (await b.req("GET", "/api/rooms")).status, { timeout: 10_000 }).toBe(200);
  expect((await b.req("POST", "/api/account/2fa", { action: "disable", code: totp(st.secret, 1), password: PASS })).status).toBe(409);
  await prisma.settings.update({ where: { id: "singleton" }, data: { totpRequiredOperators: false } });

  // B resetuje 2FA konta A (utrata telefonu); A loguje się samym hasłem.
  const aId = aSecretUser.id;
  expect((await b.req("PATCH", `/api/users/${(await prisma.user.findUniqueOrThrow({ where: { email: B } })).id}`, { resetTotp: true })).status).toBe(400); // nie własne
  expect((await b.req("PATCH", `/api/users/${aId}`, { resetTotp: true, totpRequired: true })).status).toBe(200);
  const a = await login(browser, A);
  await a.page.waitForURL((u) => u.pathname.startsWith("/account"));
  expect((await prisma.user.findUniqueOrThrow({ where: { id: aId } })).totpEnabledAt).toBeNull();
  expect(await prisma.auditLog.count({ where: { action: "TOTP_CHANGED", metadata: { path: ["targetUserId"], equals: aId } } })).toBeGreaterThan(0);
});
