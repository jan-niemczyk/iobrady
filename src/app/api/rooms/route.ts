import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";

/** Sale obrad z wariantami planów (rozdz. 18.3). */
export async function GET() {
  return guarded("rooms list", async () => {
    await requireOperator();
    const rooms = await prisma.room.findMany({
      orderBy: { name: "asc" },
      include: { layouts: { orderBy: { name: "asc" }, select: { id: true, name: true, version: true, approvedAt: true, updatedAt: true } } },
    });
    return NextResponse.json({ rooms });
  });
}

export async function POST(req: Request) {
  return guarded("rooms create", async () => {
    const session = await requireOperator();
    const parsed = z.object({ name: z.string().trim().min(1, "Podaj nazwę sali.").max(200) }).safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const room = await prisma.room.create({ data: { name: parsed.data.name } });
    await audit({ action: "ROOM_CHANGED", description: `Dodano salę „${room.name}”`, userId: session.user.id, metadata: { roomId: room.id } });
    return NextResponse.json({ ok: true, room });
  });
}
