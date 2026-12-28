import { timingSafeEqual } from "crypto";
import { prisma } from "@/lib/db";
import { ensureDisplayToken } from "@/lib/displayAccess";

/**
 * Stałe ekrany (rozdz. 18.1): adres `/screen/<id>?t=<token>` przypisany do sali albo kanału
 * transmisji. Token ekranu jest niezależny od tokenów posiedzeń i operator może go unieważnić.
 * Ekran pokazuje wyłącznie posiedzenie wskazane przez operatora - inne posiedzenia go nie przełączają.
 */
function same(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function screenByToken(id: string, token: string | null | undefined) {
  if (!token) return null;
  const s = await prisma.displayScreen.findUnique({ where: { id } });
  return s && same(token, s.token) ? s : null;
}

/** Adres ekranu przypisanego posiedzenia (z tokenem ekranu posiedzenia) albo null. */
export async function screenTarget(s: { kind: string; meetingId: string | null }): Promise<{ meetingId: string; src: string } | null> {
  if (!s.meetingId) return null;
  const token = await ensureDisplayToken(s.meetingId);
  if (!token) return null;
  const base = s.kind === "OVERLAY" ? "overlay" : "display";
  return { meetingId: s.meetingId, src: `/${base}/${s.meetingId}?t=${encodeURIComponent(token)}` };
}
