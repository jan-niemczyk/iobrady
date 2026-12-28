import { test, expect, type Browser, type APIResponse } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Stałe adresy ekranów i plansze (rozdz. 18.1): ekran pokazuje tylko wskazane posiedzenie,
 * token można unieważnić, wgranie planszy jej nie wyświetla, ukrycie wraca do bieżącego widoku.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/screens.spec.ts
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP_EMAIL = `sc-op-${RUN}@test.local`;
const MIDS = [`sca${RUN}`.slice(0, 16), `scb${RUN}`.slice(0, 16)];
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const cleanup: { screens: string[]; slides: string[] } = { screens: [], slides: [] };

test.describe.configure({ mode: "serial" });
test.use({ launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH, args: ["--no-sandbox"] } : {} });

async function login(browser: Browser) {
  const ctx = await browser.newContext({ baseURL: BASE });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.fill("#email", OP_EMAIL);
  await page.fill("#password", "operator12345");
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  const req = async (method: string, url: string, data?: unknown) => {
    const r: APIResponse = await ctx.request.fetch(url, { method, data, failOnStatusCode: false });
    const text = await r.text();
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* tekst */ }
    return { status: r.status(), text, json };
  };
  return { ctx, req };
}

test.beforeAll(async () => {
  await prisma.user.create({ data: { email: OP_EMAIL, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Ekranów", role: "OPERATOR" } });
  for (const [i, id] of MIDS.entries())
    await prisma.meeting.create({ data: { id, number: `E${i}/${RUN}`, name: `Posiedzenie ${i + 1}`, scheduledAt: new Date(Date.now() + 3600_000), status: "PREPARED" } });
});

test.afterAll(async () => {
  await prisma.displayScreen.deleteMany({ where: { id: { in: cleanup.screens } } });
  await prisma.displaySlide.deleteMany({ where: { id: { in: cleanup.slides } } });
  await prisma.meeting.deleteMany({ where: { id: { in: MIDS } } });
  await prisma.user.deleteMany({ where: { email: OP_EMAIL } });
  await prisma.$disconnect();
});

test("stały adres: wskazane posiedzenie, unieważnienie tokenu, plansza na żądanie", async ({ browser, request }) => {
  const op = await login(browser);
  const mk = async (name: string) => {
    const r = await op.req("POST", "/api/screens", { name, kind: "DISPLAY" });
    expect(r.status, r.text).toBe(200);
    cleanup.screens.push(r.json.screen.id);
    return r.json.screen as { id: string; token: string };
  };
  const a = await mk("Sala A"), b = await mk("Sala B");
  const target = async (s: { id: string; token: string }) => request.get(`${BASE}/api/screen-target/${s.id}?t=${s.token}`);

  expect((await (await target(a)).json()).target).toBeNull();
  expect((await request.get(`${BASE}/api/screen-target/${a.id}?t=${"x".repeat(24)}`)).status()).toBe(404);
  // Równoległe posiedzenia: każdy ekran pokazuje swoje.
  expect((await op.req("PATCH", `/api/screens/${a.id}`, { meetingId: MIDS[0] })).status).toBe(200);
  expect((await op.req("PATCH", `/api/screens/${b.id}`, { meetingId: MIDS[1] })).status).toBe(200);
  expect((await (await target(a)).json()).target.meetingId).toBe(MIDS[0]);
  expect((await (await target(b)).json()).target.meetingId).toBe(MIDS[1]);
  // Strona stałego adresu bez sesji.
  expect((await request.get(`${BASE}/screen/${a.id}?t=${a.token}`)).status()).toBe(200);

  // Plansza: wgranie nie wyświetla.
  const up = await op.ctx.request.post(`${BASE}/api/display-slides`, { multipart: { name: "Hymn", file: { name: "a.png", mimeType: "image/png", buffer: PNG } } });
  expect(up.status()).toBe(200);
  const slide = (await up.json()).slide;
  cleanup.slides.push(slide.id);
  const disp = async (mid: string) => (await op.req("GET", `/api/display/${mid}`)).json;
  expect((await disp(MIDS[0])).slide).toBeNull();
  expect((await op.req("PATCH", `/api/meetings/${MIDS[0]}/display`, { displaySlideId: slide.id })).status).toBe(200);
  expect((await disp(MIDS[0])).slide.name).toBe("Hymn");
  expect((await disp(MIDS[1])).slide).toBeNull();
  // Wybranie innego trybu zdejmuje planszę.
  expect((await op.req("PATCH", `/api/meetings/${MIDS[0]}/display`, { displayMode: "AGENDA_LIST" })).status).toBe(200);
  expect((await disp(MIDS[0])).slide).toBeNull();
  // Usunięcie planszy chowa ją z ekranów.
  expect((await op.req("PATCH", `/api/meetings/${MIDS[0]}/display`, { displaySlideId: slide.id })).status).toBe(200);
  expect((await op.req("DELETE", `/api/display-slides/${slide.id}`)).status).toBe(200);
  expect((await disp(MIDS[0])).slide).toBeNull();

  // Nowy token: stary adres przestaje działać.
  expect((await op.req("PATCH", `/api/screens/${a.id}`, { regenerateToken: true })).status).toBe(200);
  expect((await target(a)).status()).toBe(404);
  expect((await request.get(`${BASE}/screen/${a.id}?t=${a.token}`)).status()).toBe(404);
});
