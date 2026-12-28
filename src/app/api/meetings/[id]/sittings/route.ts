import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { sittingsOf } from "@/lib/sittings";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("sittings list", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    return NextResponse.json({ sittings: await sittingsOf(id) });
  });
}

const schema = z.object({
  seq: z.number().int().min(1),
  plannedAt: z.string().datetime().nullable().optional(),
  location: z.string().trim().max(300).nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});

/** PATCH - termin i miejsce zaplanowanej części, uwaga do części (godziny faktyczne zapisuje system). */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("sittings patch", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const d = parsed.data;
    const s = await prisma.meetingSitting.findUnique({ where: { meetingId_seq: { meetingId: id, seq: d.seq } } });
    if (!s) throw new HttpError(404, "Nie ma takiej części posiedzenia.");
    if (s.startedAt && (d.plannedAt !== undefined || d.location !== undefined)) throw new HttpError(409, "Ta część już się odbyła - termin wynika z godzin obrad.");
    const data: { plannedAt?: Date | null; location?: string | null; note?: string | null } = {};
    if (d.plannedAt !== undefined) data.plannedAt = d.plannedAt ? new Date(d.plannedAt) : null;
    if (d.location !== undefined) data.location = d.location || null;
    if (d.note !== undefined) data.note = d.note || null;
    await prisma.$transaction(async (tx) => {
      await tx.meetingSitting.update({ where: { id: s.id }, data });
      await audit({ action: "MEETING_UPDATED", description: `Zmieniono część ${s.seq} posiedzenia${data.plannedAt ? `: termin ${data.plannedAt.toLocaleString("pl-PL", { timeZone: "Europe/Warsaw" })}` : ""}`, meetingId: id, userId: session.user.id, metadata: { sitting: s.seq, fields: Object.keys(data) } }, tx);
    });
    publishToMeeting(id, { type: "meeting.updated" });
    return NextResponse.json({ ok: true });
  });
}
