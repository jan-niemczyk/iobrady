import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { profileFields } from "../schema";

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("discussion profile patch", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = profileFields.partial().safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const cur = await prisma.discussionProfile.findUnique({ where: { id } });
    if (!cur) throw new HttpError(404, "Nie znaleziono profilu.");
    if (parsed.data.name && parsed.data.name !== cur.name && await prisma.discussionProfile.findUnique({ where: { name: parsed.data.name } })) throw new HttpError(409, "Profil o tej nazwie już istnieje.");
    const p = await prisma.$transaction(async (tx) => {
      const p = await tx.discussionProfile.update({ where: { id }, data: parsed.data });
      await audit({ action: "DISCUSSION_PROFILE_CHANGED", description: `Zmieniono profil dyskusji „${p.name}”`, userId: session.user.id, metadata: { profileId: id, fields: Object.keys(parsed.data) } }, tx);
      return p;
    });
    return NextResponse.json({ ok: true, profile: p });
  });
}

/** DELETE - usuwa profil i jego przypisania (grupy, posiedzenia, punkty wracają do profilu wyższego poziomu). */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("discussion profile delete", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const cur = await prisma.discussionProfile.findUnique({ where: { id } });
    if (!cur) throw new HttpError(404, "Nie znaleziono profilu.");
    await prisma.$transaction(async (tx) => {
      await tx.orgUnit.updateMany({ where: { discussionProfileId: id }, data: { discussionProfileId: null } });
      await tx.meeting.updateMany({ where: { discussionProfileId: id }, data: { discussionProfileId: null } });
      await tx.agendaItem.updateMany({ where: { discussionProfileId: id }, data: { discussionProfileId: null } });
      await tx.discussionProfile.delete({ where: { id } });
      await audit({ action: "DISCUSSION_PROFILE_CHANGED", description: `Usunięto profil dyskusji „${cur.name}”`, userId: session.user.id, metadata: { profileId: id } }, tx);
    });
    return NextResponse.json({ ok: true });
  });
}
