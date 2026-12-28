import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { newDisplayToken } from "@/lib/displayAccess";
import { publishToMeeting } from "@/lib/events";

const schema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  /** Posiedzenie prezentowane pod tym adresem; null - brak. */
  meetingId: z.string().max(64).nullable().optional(),
  /** Nowy token: dotychczasowy adres przestaje działać. */
  regenerateToken: z.boolean().optional(),
});

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("screen patch", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const d = parsed.data;
    const cur = await prisma.displayScreen.findUnique({ where: { id } });
    if (!cur) throw new HttpError(404, "Nie znaleziono ekranu.");
    if (d.meetingId && !(await prisma.meeting.findUnique({ where: { id: d.meetingId }, select: { id: true } }))) throw new HttpError(400, "Nie znaleziono posiedzenia.");
    const s = await prisma.displayScreen.update({
      where: { id },
      data: { name: d.name, meetingId: d.meetingId, ...(d.regenerateToken ? { token: newDisplayToken() } : {}) },
      include: { meeting: { select: { number: true, name: true } } },
    });
    const what = d.regenerateToken ? "nowy adres" : d.meetingId !== undefined ? (s.meeting ? `pokazuje posiedzenie ${s.meeting.number}` : "bez posiedzenia") : "zmiana nazwy";
    await audit({ action: "SCREEN_CHANGED", description: `Stały ekran „${s.name}”: ${what}`, meetingId: d.meetingId ?? undefined, userId: session.user.id, metadata: { screenId: id, changes: { ...d } } });
    if (cur.meetingId) publishToMeeting(cur.meetingId, { type: "meeting.updated" });
    if (s.meetingId && s.meetingId !== cur.meetingId) publishToMeeting(s.meetingId, { type: "meeting.updated" });
    return NextResponse.json({ ok: true, screen: s });
  });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("screen delete", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const cur = await prisma.displayScreen.findUnique({ where: { id } });
    if (!cur) throw new HttpError(404, "Nie znaleziono ekranu.");
    await prisma.displayScreen.delete({ where: { id } });
    await audit({ action: "SCREEN_CHANGED", description: `Usunięto stały ekran „${cur.name}”`, userId: session.user.id, metadata: { screenId: id } });
    return NextResponse.json({ ok: true });
  });
}
