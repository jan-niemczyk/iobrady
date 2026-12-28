import { NextResponse } from "next/server";
import { z } from "zod";
import { unlink } from "fs/promises";
import path from "path";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { publishToMeeting } from "@/lib/events";

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("slide rename", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = z.object({ name: z.string().trim().min(1).max(200) }).safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Podaj nazwę planszy.");
    const s = await prisma.displaySlide.update({ where: { id }, data: { name: parsed.data.name } }).catch(() => null);
    if (!s) throw new HttpError(404, "Nie znaleziono planszy.");
    await audit({ action: "SCREEN_CHANGED", description: `Zmieniono nazwę planszy na „${s.name}”`, userId: session.user.id, metadata: { slideId: id } });
    return NextResponse.json({ ok: true });
  });
}

/** DELETE - usuwa planszę; ekrany, które ją pokazywały, wracają do bieżącego widoku. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("slide delete", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const s = await prisma.displaySlide.findUnique({ where: { id } });
    if (!s) throw new HttpError(404, "Nie znaleziono planszy.");
    const shown = await prisma.meeting.findMany({ where: { displaySlideId: id }, select: { id: true } });
    await prisma.$transaction([
      prisma.meeting.updateMany({ where: { displaySlideId: id }, data: { displaySlideId: null, displayUpdatedAt: new Date() } }),
      prisma.displaySlide.delete({ where: { id } }),
    ]);
    const name = s.imageUrl.replace("/api/uploads/", "");
    if (/^[A-Za-z0-9._-]+$/.test(name)) await unlink(path.join(process.cwd(), "public", "uploads", name)).catch(() => {});
    for (const m of shown) publishToMeeting(m.id, { type: "meeting.updated" });
    await audit({ action: "SCREEN_CHANGED", description: `Usunięto planszę „${s.name}”`, userId: session.user.id, metadata: { slideId: id } });
    return NextResponse.json({ ok: true });
  });
}
