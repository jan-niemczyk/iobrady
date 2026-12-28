import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { profileFields } from "./schema";

export async function GET() {
  return guarded("discussion profiles", async () => {
    await requireOperator();
    const profiles = await prisma.discussionProfile.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }] });
    return NextResponse.json({ profiles });
  });
}

export async function POST(req: Request) {
  return guarded("discussion profile create", async () => {
    const session = await requireOperator();
    const parsed = profileFields.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    if (await prisma.discussionProfile.findUnique({ where: { name: parsed.data.name } })) throw new HttpError(409, "Profil o tej nazwie już istnieje.");
    const p = await prisma.$transaction(async (tx) => {
      const p = await tx.discussionProfile.create({ data: parsed.data });
      await audit({ action: "DISCUSSION_PROFILE_CHANGED", description: `Utworzono profil dyskusji „${p.name}”`, userId: session.user.id, metadata: { profileId: p.id } }, tx);
      return p;
    });
    return NextResponse.json({ ok: true, profile: p });
  });
}
