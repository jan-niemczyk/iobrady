import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

/**
 * Podwójne zatwierdzenie oddania głosu (własne i globalne) oraz zależność tablicy imiennej od licznika.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/vote-confirm.spec.ts
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const OP_EMAIL = `vc-op-${RUN}@test.local`;
const P_EMAIL = `vc-p-${RUN}@test.local`;
const MID = `vc${RUN}`.slice(0, 16);
let prevAll = false;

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
    const text = await r.text();
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* tekst */ }
    return { status: r.status(), json };
  };
  return { ctx, page, req };
}

test.beforeAll(async () => {
  prevAll = (await prisma.settings.findUnique({ where: { id: "singleton" } }))?.voteConfirmAll ?? false;
  await prisma.user.create({ data: { email: OP_EMAIL, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Potw", role: "OPERATOR" } });
  await prisma.meeting.create({ data: { id: MID, number: `C/${RUN}`, name: "Posiedzenie potwierdzeń", scheduledAt: new Date(Date.now() + 3600_000), status: "PREPARED" } });
  const p = await prisma.user.create({ data: { email: P_EMAIL, passwordHash: await bcrypt.hash("radny12345", 10), firstName: "Radny", lastName: "Potw", role: "PARTICIPANT" } });
  await prisma.meetingParticipant.create({ data: { meetingId: MID, userId: p.id, hasVotingRight: true } });
});

test.afterAll(async () => {
  await prisma.settings.update({ where: { id: "singleton" }, data: { voteConfirmAll: prevAll } }).catch(() => {});
  await prisma.meeting.deleteMany({ where: { id: MID } });
  await prisma.user.deleteMany({ where: { email: { in: [OP_EMAIL, P_EMAIL] } } });
  await prisma.$disconnect();
});

test("tablica imienna tylko przy liczniku; potwierdzenie głosu własne i globalne", async ({ browser }) => {
  const op = await login(browser, OP_EMAIL, "operator12345");
  const disp = `/api/meetings/${MID}/display`;
  expect((await op.req("PATCH", disp, { displayShowCastCount: false })).status).toBe(200);
  expect((await op.req("PATCH", disp, { displayShowByName: true })).status).toBe(409);
  expect((await op.req("PATCH", disp, { displayShowCastCount: true, displayShowByName: true })).status).toBe(200);
  expect((await op.req("PATCH", disp, { displayShowCastCount: false })).status).toBe(200);
  expect((await prisma.meeting.findUniqueOrThrow({ where: { id: MID } })).displayShowByName).toBe(false);

  expect((await op.req("PATCH", "/api/settings", { voteConfirmAll: false })).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/open`)).status).toBe(200);
  expect((await op.req("POST", `/api/meetings/${MID}/attendance/bulk`, { status: "PRESENT", allEligible: true })).status).toBe(200);
  const radny = await login(browser, P_EMAIL, "radny12345");

  // Własne ustawienie na stronie Konto.
  await radny.page.goto("/account");
  await radny.page.getByLabel("Potwierdzaj oddanie głosu").check();
  await expect.poll(async () => (await prisma.user.findUniqueOrThrow({ where: { email: P_EMAIL } })).voteConfirm).toBe(true);

  const vote = async (title: string) => {
    const id = (await op.req("POST", `/api/meetings/${MID}/votes`, { title, type: "STANDARD", visibility: "OPEN", majorityKind: "SIMPLE", majorityBase: "OF_VOTERS" })).json.voteId as string;
    expect((await op.req("POST", `/api/votes/${id}/open`)).status).toBe(200);
    return id;
  };
  const ballots = (voteId: string) => prisma.ballot.count({ where: { voteId } });

  const v1 = await vote("Pierwsze");
  await radny.page.goto("/session");
  await radny.page.getByRole("button", { name: "Za", exact: true }).click();
  const dlg = radny.page.getByRole("alertdialog");
  await expect(dlg).toContainText("Oddać głos: ZA?");
  await dlg.getByRole("button", { name: "Zmień wybór" }).click();
  await radny.page.waitForTimeout(500);
  expect(await ballots(v1)).toBe(0);
  await radny.page.getByRole("button", { name: "Przeciw", exact: true }).click();
  await expect(dlg).toContainText("Oddać głos: PRZECIW?");
  await dlg.getByRole("button", { name: "Potwierdzam" }).click();
  await expect.poll(() => prisma.ballot.findFirst({ where: { voteId: v1 }, select: { choice: true } })).toEqual({ choice: "NO" });
  expect((await op.req("POST", `/api/votes/${v1}/close`)).status).toBe(200);

  // Bez potwierdzenia: głos od razu.
  await radny.page.goto("/account");
  await radny.page.getByLabel("Potwierdzaj oddanie głosu").uncheck();
  await expect.poll(async () => (await prisma.user.findUniqueOrThrow({ where: { email: P_EMAIL } })).voteConfirm).toBe(false);
  const v2 = await vote("Drugie");
  await radny.page.goto("/session");
  await radny.page.getByRole("button", { name: "Za", exact: true }).click();
  await expect.poll(() => ballots(v2)).toBe(1);
  expect((await op.req("POST", `/api/votes/${v2}/close`)).status).toBe(200);

  // Globalnie włączone: przełącznik radnego zablokowany, potwierdzenie obowiązuje.
  expect((await op.req("PATCH", "/api/settings", { voteConfirmAll: true })).status).toBe(200);
  await radny.page.goto("/account");
  await expect(radny.page.getByLabel("Potwierdzaj oddanie głosu")).toBeDisabled();
  await expect(radny.page.getByLabel("Potwierdzaj oddanie głosu")).toBeChecked();
  const v3 = await vote("Trzecie");
  await radny.page.goto("/session");
  await radny.page.getByRole("button", { name: "Wstrzymuję się", exact: true }).click();
  await expect(dlg).toContainText("Oddać głos: WSTRZYMUJĘ SIĘ?");
  await dlg.getByRole("button", { name: "Potwierdzam" }).click();
  await expect.poll(() => ballots(v3)).toBe(1);
  expect((await op.req("POST", `/api/votes/${v3}/close`)).status).toBe(200);
});
