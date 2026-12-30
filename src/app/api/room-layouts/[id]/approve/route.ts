import { featureGate } from "@/lib/features";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { checkPlan, sanitizeItems } from "@/lib/roomPlan";

/**
 * POST - zatwierdza szkic: od tej chwili ekrany używają nowej wersji (trwające głosowanie
 * zachowuje swoją migawkę). Kolizje i powtórzone numery blokują zatwierdzenie.
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("POST", "roomPlan", { operatorRead: true }); if (gate) return gate;
  return guarded("layout approve", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const l = await prisma.roomLayout.findUnique({ where: { id }, include: { room: true } });
    if (!l) throw new HttpError(404, "Nie znaleziono planu.");
    const items = sanitizeItems(l.draftItems ?? l.items);
    if (!items) throw new HttpError(400, "Niepoprawny układ.");
    const c = checkPlan(items);
    if (!c.seatCount) throw new HttpError(409, "Plan nie ma miejsc.");
    if (c.collisions.length) throw new HttpError(409, `Miejsca nachodzą na siebie (${c.collisions.length}). Rozsuń je przed zatwierdzeniem.`);
    if (c.duplicateNumbers.length) throw new HttpError(409, `Powtórzone numery miejsc: ${c.duplicateNumbers.slice(0, 10).join(", ")}.`);
    await prisma.roomLayout.update({ where: { id }, data: { items: items as unknown as object, version: { increment: 1 }, approvedAt: new Date() } });
    if (!l.room.defaultLayoutId) await prisma.room.update({ where: { id: l.roomId }, data: { defaultLayoutId: id } });
    await audit({ action: "ROOM_CHANGED", description: `Sala „${l.room.name}”: zatwierdzono plan „${l.name}” (wersja ${l.version + 1})`, userId: session.user.id, metadata: { layoutId: id, seats: c.seatCount } });
    return NextResponse.json({ ok: true, version: l.version + 1 });
  });
}
