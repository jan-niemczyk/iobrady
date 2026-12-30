import { featureGate } from "@/lib/features";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { buildFeedIcs, feedMeetings, type FeedScope } from "@/lib/calendarFeed";
import { serverError } from "@/lib/http";

/**
 * GET - subskrypcja kalendarza (bez sesji: klient kalendarza zna tylko adres). Token wskazuje
 * właściciela i zakres; treść zawsze w granicach jego bieżących uprawnień. Nieznany token,
 * konto nieaktywne albo usunięta subskrypcja - 404.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const gate = await featureGate("GET", "calendar"); if (gate) return gate;
  const { token: raw } = await ctx.params;
  const token = raw.replace(/\.ics$/i, "");
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) return new NextResponse("Not found", { status: 404 });
  const feed = await prisma.calendarFeed.findUnique({ where: { token }, include: { user: { select: { id: true, role: true, active: true } } } });
  if (!feed || !feed.user.active || (feed.user.role !== "OPERATOR" && feed.user.role !== "PARTICIPANT")) return new NextResponse("Not found", { status: 404 });
  try {
    const [settings, unit] = await Promise.all([
      prisma.settings.findUnique({ where: { id: "singleton" }, select: { organizationName: true } }),
      feed.orgUnitId ? prisma.orgUnit.findUnique({ where: { id: feed.orgUnitId }, select: { name: true } }) : null,
    ]);
    const scope = feed.scope as FeedScope;
    const name = scope === "ORG_UNIT" ? `Posiedzenia - ${unit?.name ?? "organ"}` : scope === "MINE" ? "Moje posiedzenia" : `Posiedzenia - ${settings?.organizationName || "iOBRADY"}`;
    const body = await buildFeedIcs(name, await feedMeetings(feed.user, scope, feed.orgUnitId));
    await prisma.calendarFeed.update({ where: { id: feed.id }, data: { lastAccessAt: new Date() } });
    return new NextResponse(body, { headers: { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "no-store" } });
  } catch (e) { return serverError("calendar-feed", e); }
}
