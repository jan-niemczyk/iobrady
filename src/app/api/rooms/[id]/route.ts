import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";

const schema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  /** Domyślny plan sali (wariant musi być zatwierdzony). */
  defaultLayoutId: z.string().max(64).nullable().optional(),
});

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("room patch", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const room = await prisma.room.findUnique({ where: { id } });
    if (!room) throw new HttpError(404, "Nie znaleziono sali.");
    if (parsed.data.defaultLayoutId) {
      const l = await prisma.roomLayout.findFirst({ where: { id: parsed.data.defaultLayoutId, roomId: id } });
      if (!l) throw new HttpError(400, "Plan nie należy do tej sali.");
      if (!l.items) throw new HttpError(409, "Najpierw zatwierdź plan.");
    }
    const r = await prisma.room.update({ where: { id }, data: parsed.data });
    await audit({ action: "ROOM_CHANGED", description: parsed.data.defaultLayoutId !== undefined ? `Sala „${r.name}”: zmieniono domyślny plan` : `Sala „${r.name}”: zmieniono nazwę`, userId: session.user.id, metadata: { roomId: id, changes: parsed.data } });
    return NextResponse.json({ ok: true });
  });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("room delete", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const room = await prisma.room.findUnique({ where: { id } });
    if (!room) throw new HttpError(404, "Nie znaleziono sali.");
    const live = await prisma.vote.count({ where: { status: "OPEN", meeting: { roomId: id } } });
    if (live) throw new HttpError(409, "W tej sali trwa głosowanie.");
    await prisma.room.delete({ where: { id } });
    await audit({ action: "ROOM_CHANGED", description: `Usunięto salę „${room.name}”`, userId: session.user.id, metadata: { roomId: id } });
    return NextResponse.json({ ok: true });
  });
}
