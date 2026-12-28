import { test, expect, type Browser } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import net from "net";

/**
 * Rozdz. 19: subskrypcje kalendarza (zakresy i uprawnienia), stałe grupy odbiorców, wysyłka
 * zawiadomień ze statusem dla każdego adresata i ewidencją otwarcia, kanał e-mail powiadomień.
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/calendar-notices.spec.ts
 */

const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const OP_EMAIL = `cn-op-${RUN}@test.local`;
const A_EMAIL = `cn-a-${RUN}@test.local`;
const B_EMAIL = `cn-b-${RUN}@test.local`;
const M1 = `cn1${RUN}`.slice(0, 16);
const M2 = `cn2${RUN}`.slice(0, 16);
const SMTP_PORT = 2600 + Math.floor(Math.random() * 300);
let unitId = "";
let prevSmtp: { smtpHost: string | null; smtpPort: number | null; smtpSecure: boolean; smtpUser: string | null; smtpFrom: string | null } | null = null;

/** Minimalny serwer SMTP: przyjmuje wszystko, odrzuca adresatów zaczynających się od „odrzuc”. */
const mails: { to: string[]; data: string }[] = [];
const smtp = net.createServer((sock) => {
  let to: string[] = [], data = "", inData = false;
  sock.write("220 test\r\n");
  let buf = "";
  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let i;
    while ((i = buf.indexOf("\r\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (inData) {
        if (line === ".") { inData = false; mails.push({ to, data }); to = []; data = ""; sock.write("250 ok\r\n"); } else data += line + "\n";
        continue;
      }
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === "EHLO" || cmd === "HELO") sock.write("250 test\r\n");
      else if (cmd === "MAIL") sock.write("250 ok\r\n");
      else if (cmd === "RCPT") { if (/odrzuc/i.test(line)) sock.write("550 brak skrzynki\r\n"); else { to.push(line.replace(/^.*<|>.*$/g, "")); sock.write("250 ok\r\n"); } }
      else if (cmd === "DATA") { inData = true; sock.write("354 dalej\r\n"); }
      else if (cmd === "QUIT") { sock.write("221 bye\r\n"); sock.end(); }
      else sock.write("250 ok\r\n");
    }
  });
});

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
  const req = async (method: string, url: string, data?: unknown) => {
    const r = await ctx.request.fetch(url, { method, data, failOnStatusCode: false });
    const text = await r.text();
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = JSON.parse(text); } catch { /* tekst */ }
    return { status: r.status(), text, json };
  };
  return { ctx, page, req };
}
const anon = async (path: string) => { const r = await fetch(new URL(path, BASE)); return { status: r.status, text: await r.text(), type: r.headers.get("content-type") ?? "" }; };

test.beforeAll(async () => {
  await new Promise<void>((res) => smtp.listen(SMTP_PORT, "127.0.0.1", () => res()));
  prevSmtp = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { smtpHost: true, smtpPort: true, smtpSecure: true, smtpUser: true, smtpFrom: true } });
  await prisma.settings.update({ where: { id: "singleton" }, data: { smtpHost: "127.0.0.1", smtpPort: SMTP_PORT, smtpSecure: false, smtpUser: null, smtpFrom: "iobrady@test.local" } });
  await prisma.user.create({ data: { email: OP_EMAIL, passwordHash: await bcrypt.hash("operator12345", 10), firstName: "Operator", lastName: "Kal", role: "OPERATOR" } });
  const a = await prisma.user.create({ data: { email: A_EMAIL, passwordHash: await bcrypt.hash("radny12345", 10), firstName: "Anna", lastName: "Kal", role: "PARTICIPANT" } });
  await prisma.user.create({ data: { email: B_EMAIL, passwordHash: await bcrypt.hash("radny12345", 10), firstName: "Bogdan", lastName: "Kal", role: "PARTICIPANT" } });
  unitId = (await prisma.orgUnit.create({ data: { name: `Komisja ${RUN}`, kind: "COMMITTEE" } })).id;
  await prisma.meeting.create({ data: { id: M1, number: `K1/${RUN}`, name: "Komisja z Anną", scheduledAt: new Date(Date.now() + 86400_000), status: "PREPARED", location: "Sala 1" } });
  await prisma.meeting.create({ data: { id: M2, number: `K2/${RUN}`, name: "Posiedzenie bez Anny", scheduledAt: new Date(Date.now() + 2 * 86400_000), status: "PREPARED" } });
  await prisma.meetingOrgUnit.create({ data: { meetingId: M1, orgUnitId: unitId } });
  await prisma.meetingParticipant.create({ data: { meetingId: M1, userId: a.id, hasVotingRight: true } });
});

test.afterAll(async () => {
  smtp.close();
  if (prevSmtp) await prisma.settings.update({ where: { id: "singleton" }, data: prevSmtp }).catch(() => {});
  await prisma.meeting.deleteMany({ where: { id: { in: [M1, M2] } } });
  await prisma.recipientGroup.deleteMany({ where: { name: { startsWith: `Grupa ${RUN}` } } });
  await prisma.orgUnit.deleteMany({ where: { id: unitId } });
  await prisma.user.deleteMany({ where: { email: { in: [OP_EMAIL, A_EMAIL, B_EMAIL] } } });
  await prisma.$disconnect();
});

test("subskrypcje kalendarza: zakresy, uprawnienia, odwołanie, nowy adres", async ({ browser }) => {
  const op = await login(browser, OP_EMAIL, "operator12345");
  const a = await login(browser, A_EMAIL, "radny12345");
  const b = await login(browser, B_EMAIL, "radny12345");
  const feed = async (who: typeof a, scope: string, orgUnitId?: string) => {
    expect((await who.req("POST", "/api/account/calendar-feeds", { scope, orgUnitId })).status).toBe(200);
    const list = (await who.req("GET", "/api/account/calendar-feeds")).json.feeds as { id: string; scope: string; url: string }[];
    const f = list.find((x) => x.scope === scope)!;
    return { ...f, path: new URL(f.url).pathname };
  };
  const aMine = await feed(a, "MINE");
  let ics = await anon(aMine.path);
  expect(ics.status).toBe(200);
  expect(ics.type).toContain("text/calendar");
  expect(ics.text).toContain(`UID:${M1}-1@iobrady`);
  expect(ics.text).toContain("LOCATION:Sala 1");
  expect(ics.text).not.toContain(M2);
  expect((await a.req("POST", "/api/account/calendar-feeds", { scope: "MINE" })).status).toBe(409);

  // Cały kalendarz radnego: tylko dostępne mu posiedzenia; publiczne także.
  const bAll = await feed(b, "ALL");
  expect((await anon(bAll.path)).text).not.toContain(M1);
  await prisma.meeting.update({ where: { id: M2 }, data: { publicEnabled: true } });
  expect((await anon(bAll.path)).text).toContain(`UID:${M2}-1@iobrady`);

  // Organ: operator widzi posiedzenie organu, nie widzi spoza organu.
  const opUnit = await feed(op, "ORG_UNIT", unitId);
  ics = await anon(opUnit.path);
  expect(ics.text).toContain(`UID:${M1}-1@iobrady`);
  expect(ics.text).not.toContain(M2);

  // Zmiana miejsca i odwołanie - ten sam UID, bez duplikatu.
  await prisma.meeting.update({ where: { id: M1 }, data: { location: "Sala 2", status: "CANCELLED" } });
  ics = await anon(aMine.path);
  expect(ics.text.split(`UID:${M1}-1@iobrady`).length).toBe(2);
  expect(ics.text).toContain("LOCATION:Sala 2");
  expect(ics.text).toContain("STATUS:CANCELLED");
  await prisma.meeting.update({ where: { id: M1 }, data: { status: "PREPARED" } });

  // Nowy adres: stary przestaje działać. Konto nieaktywne: 404.
  expect((await a.req("PATCH", `/api/account/calendar-feeds/${aMine.id}`)).status).toBe(200);
  expect((await anon(aMine.path)).status).toBe(404);
  // Cudzej subskrypcji nie da się usunąć.
  expect((await b.req("DELETE", `/api/account/calendar-feeds/${aMine.id}`)).status).toBe(404);
  await prisma.user.update({ where: { email: B_EMAIL }, data: { active: false } });
  expect((await anon(bAll.path)).status).toBe(404);
  await prisma.user.update({ where: { email: B_EMAIL }, data: { active: true } });
});

test("grupa odbiorców, wysyłka zawiadomienia ze statusami i otwarciem; e-mail powiadomień", async ({ browser }) => {
  test.setTimeout(180_000); // kanał e-mail powiadomień działa w przebiegu co minutę
  const op = await login(browser, OP_EMAIL, "operator12345");
  const a = await login(browser, A_EMAIL, "radny12345");
  const aId = (await prisma.user.findUniqueOrThrow({ where: { email: A_EMAIL } })).id;

  // Stała grupa: kontakt bez konta i adresat wpisany ręcznie.
  const members = [
    { key: `user:${aId}`, source: "user", name: "Anna Kal", functionTitle: "", institution: "", address: "", salutation: "", email: A_EMAIL },
    { key: "manual:1", source: "manual", name: "Redakcja", functionTitle: "", institution: "Gazeta", address: "", salutation: "", email: `redakcja-${RUN}@test.local` },
    { key: "manual:2", source: "manual", name: "Skrzynka zła", functionTitle: "", institution: "Urząd", address: "", salutation: "", email: `odrzuc-${RUN}@test.local` },
    { key: "manual:3", source: "manual", name: "Bez adresu", functionTitle: "", institution: "Sołectwo", address: "Wieś 1", salutation: "" },
  ];
  const gid = (await op.req("POST", "/api/recipient-groups", { name: `Grupa ${RUN}`, members })).json.id as string;
  const opts = (await op.req("GET", `/api/notices/recipient-options?meeting=${M1}`)).json;
  const g = opts.groups.find((x: { id: string }) => x.id === gid);
  expect(g.members.length).toBe(4);
  expect(g.members[1].email).toBe(`redakcja-${RUN}@test.local`);

  const noticeId = (await op.req("POST", `/api/meetings/${M1}/notices`, {})).json.id as string;
  expect((await op.req("PATCH", `/api/notices/${noticeId}`, { recipients: members })).status).toBe(200);
  const sent = await op.req("POST", `/api/notices/${noticeId}/send`, { subject: "Zawiadomienie testowe", body: "W załączeniu zawiadomienie." });
  expect(sent.status).toBe(200);
  expect(sent.json).toMatchObject({ sent: 2, failed: 1, withoutEmail: 1 });
  const dels = (await op.req("GET", `/api/notices/${noticeId}/deliveries`)).json.deliveries as { email: string; status: string; error: string | null; openCount: number }[];
  expect(dels.map((d) => d.status).sort()).toEqual(["FAILED", "SENT", "SENT"]);
  expect(dels.find((d) => d.status === "FAILED")!.email).toBe(`odrzuc-${RUN}@test.local`);
  const toRed = mails.find((m) => m.to.includes(`redakcja-${RUN}@test.local`))!;
  expect(toRed.data).toContain("application/pdf");
  expect(toRed.to).toEqual([`redakcja-${RUN}@test.local`]); // osobna wiadomość - adresat nie widzi pozostałych
  const link = /\/api\/notice-file\/[A-Za-z0-9_-]+/.exec(toRed.data.replace(/=\r?\n/g, "").replace(/=3D/g, "="))![0];
  const file = await anon(link);
  expect(file.status).toBe(200);
  expect(file.type).toContain("application/pdf");
  await anon(link);
  const red = await prisma.noticeDelivery.findFirstOrThrow({ where: { noticeId, email: `redakcja-${RUN}@test.local` } });
  expect(red.openCount).toBe(2);
  expect(red.firstOpenedAt).not.toBeNull();

  // Kanał w aplikacji dla konta; zawiadomienie poszło e-mailem, więc powiadomienie nie jest dublowane.
  const n = await prisma.notification.findFirstOrThrow({ where: { userId: aId, kind: "MEETING" } });
  expect(n.emailSkipped).toBe(true);

  // Preferencje: e-mail dla komunikatów, od razu. Powiadomienie INFO trafia e-mailem (przebieg co minutę).
  expect((await a.req("PATCH", "/api/account/preferences", { notifyEmail: ["INFO"], notifyDigest: false })).status).toBe(200);
  await prisma.notification.create({ data: { userId: aId, kind: "INFO", title: `Komunikat ${RUN}`, link: "/session/informacje" } });
  await prisma.notification.create({ data: { userId: aId, kind: "INQUIRY", title: `Interpelacja ${RUN}`, link: "/session/interpelacje" } });
  await expect.poll(() => mails.filter((m) => m.to.includes(A_EMAIL) && m.data.includes(`Komunikat ${RUN}`)).length, { timeout: 75_000, intervals: [2000] }).toBe(1);
  await expect.poll(async () => (await prisma.notification.findFirstOrThrow({ where: { userId: aId, title: `Interpelacja ${RUN}` } })).emailSkipped, { timeout: 75_000, intervals: [2000] }).toBe(true);
  expect(mails.some((m) => m.data.includes(`Interpelacja ${RUN}`))).toBe(false);
});
