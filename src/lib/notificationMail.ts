import { prisma } from "@/lib/db";
import { sendMail } from "@/lib/mail";
import { mailAddressOf } from "@/lib/login";
import { notificationsEmail } from "@/lib/mailTemplates";
import { safeErrorText } from "@/lib/logSafe";
import { isEnabled } from "@/lib/features";

/** Rodzaje powiadomień, które można dostawać także e-mailem. */
export const NOTIFY_KINDS = [
  { key: "MEETING", label: "Zawiadomienia o posiedzeniach" },
  { key: "INQUIRY", label: "Interpelacje i zapytania (np. odpowiedzi)" },
  { key: "INFO", label: "Komunikaty w Informatorze" },
] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number]["key"];

/** Godzina zestawienia dziennego (czas polski). */
const DIGEST_HOUR = 7;
const WINDOW_MS = 3 * 86400_000;

function warsawHour(d: Date): { hour: number; dayStart: Date } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  // Początek bieżącej doby zestawienia (godz. DIGEST_HOUR czasu polskiego) jako moment UTC.
  const offsetMs = d.getTime() - Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
  const dayStart = new Date(Date.UTC(get("year"), get("month") - 1, get("day"), DIGEST_HOUR) + offsetMs);
  return { hour: get("hour") % 24, dayStart };
}

/**
 * Kanał e-mail powiadomień (w aplikacji są zawsze). Natychmiast: wszystkie oczekujące jednej osoby
 * w jednej wiadomości. Zestawienie dzienne: raz dziennie po godz. 7, powiadomienia sprzed tej godziny.
 * Powiadomienia bez zgody na e-mail lub bez adresu oznaczane jako pominięte. Bez SMTP - nic.
 */
export async function processNotificationMail(origin: string): Promise<{ sent: number; skipped: number }> {
  // Moduł „Wysyłka” wyłączony: zadanie wstrzymane. Powiadomienia z tego czasu zostają w aplikacji,
  // a e-mail jest pomijany - po ponownym włączeniu nic nie wychodzi wstecz.
  if (!(await isEnabled("dispatch"))) {
    const r = await prisma.notification.updateMany({ where: { emailedAt: null, emailSkipped: false }, data: { emailSkipped: true } });
    return { sent: 0, skipped: r.count };
  }
  const settings = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { smtpHost: true, organizationName: true } });
  if (!settings?.smtpHost) return { sent: 0, skipped: 0 };
  const pending = await prisma.notification.findMany({
    where: { emailedAt: null, emailSkipped: false, createdAt: { gte: new Date(Date.now() - WINDOW_MS) } },
    include: { user: { select: { id: true, email: true, contactEmail: true, active: true, notifyEmail: true, notifyDigest: true } } },
    orderBy: { createdAt: "asc" },
    take: 2000,
  });
  const kindOf = (k: string): NotifyKind => (k === "INFO" ? "INFO" : k === "MEETING" ? "MEETING" : "INQUIRY");
  const skip: string[] = [];
  const byUser = new Map<string, typeof pending>();
  const now = new Date();
  const { hour, dayStart } = warsawHour(now);
  for (const n of pending) {
    if (!n.user.active || !n.user.email || !n.user.notifyEmail.includes(kindOf(n.kind))) { skip.push(n.id); continue; }
    if (n.user.notifyDigest && (hour < DIGEST_HOUR || n.createdAt >= dayStart)) continue;
    byUser.set(n.userId, [...(byUser.get(n.userId) ?? []), n]);
  }
  if (skip.length) await prisma.notification.updateMany({ where: { id: { in: skip } }, data: { emailSkipped: true } });
  let sent = 0;
  for (const list of byUser.values()) {
    const ids = list.map((n) => n.id);
    // Konto z loginem bez adresu e-mail: powiadomienia tylko w aplikacji.
    const to = mailAddressOf(list[0].user);
    if (!to) {
      await prisma.notification.updateMany({ where: { id: { in: ids } }, data: { emailSkipped: true } });
      continue;
    }
    // Zajęcie przed wysyłką - druga instancja tych samych nie wyśle.
    const claimed = await prisma.notification.updateMany({ where: { id: { in: ids }, emailedAt: null }, data: { emailedAt: now } });
    if (claimed.count !== ids.length) continue;
    const u = list[0].user;
    const { subject, html } = notificationsEmail({ orgName: settings.organizationName || "iOBRADY", origin, digest: u.notifyDigest, items: list.map((n) => ({ title: n.title, link: n.link, at: n.createdAt })) });
    try {
      await sendMail({ to, subject, html, kind: "notification" });
      sent++;
    } catch (e) {
      // Ponowna próba przy kolejnym przebiegu.
      await prisma.notification.updateMany({ where: { id: { in: ids } }, data: { emailedAt: null } });
      console.error(`[powiadomienia] ${safeErrorText(e)}`);
    }
  }
  return { sent, skipped: skip.length };
}

/** Uruchamiane z instrumentation-node - co minutę. Adres aplikacji z NEXTAUTH_URL (odnośniki w wiadomościach). */
export function scheduleNotificationMail() {
  let origin = "";
  try { origin = new URL(process.env.NEXTAUTH_URL || process.env.AUTH_URL || "").origin; } catch { /* brak adresu */ }
  if (!origin) { console.log("[powiadomienia] Brak NEXTAUTH_URL - e-maile z powiadomieniami wyłączone."); return; }
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await processNotificationMail(origin); } catch (e) { console.error(`[powiadomienia] ${safeErrorText(e)}`); } finally { running = false; }
  };
  setInterval(tick, 60_000).unref?.();
}
