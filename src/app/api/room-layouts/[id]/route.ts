import { featureGate } from "@/lib/features";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { sanitizeItems } from "@/lib/roomPlan";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("GET", "roomPlan", { operatorRead: true }); if (gate) return gate;
  return guarded("layout get", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const l = await prisma.roomLayout.findUnique({ where: { id }, include: { room: { select: { id: true, name: true, defaultLayoutId: true } } } });
    if (!l) throw new HttpError(404, "Nie znaleziono planu.");
    return NextResponse.json({ layout: l });
  });
}

/** PATCH - zapis szkicu (nie zmienia tego, co oglądają uczestnicy) albo zmiana nazwy. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("PATCH", "roomPlan", { operatorRead: true }); if (gate) return gate;
  return guarded("layout patch", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const parsed = z.object({ name: z.string().trim().min(1).max(200).optional(), draftItems: z.unknown().optional() }).safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const data: { name?: string; draftItems?: object } = {};
    if (parsed.data.name) data.name = parsed.data.name;
    if (parsed.data.draftItems !== undefined) {
      const items = sanitizeItems(parsed.data.draftItems);
      if (!items) throw new HttpError(400, "Niepoprawny układ (zakres współrzędnych, maks. 500 miejsc).");
      data.draftItems = items as unknown as object;
    }
    const r = await prisma.roomLayout.updateMany({ where: { id }, data });
    if (!r.count) throw new HttpError(404, "Nie znaleziono planu.");
    return NextResponse.json({ ok: true });
  });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("DELETE", "roomPlan", { operatorRead: true }); if (gate) return gate;
  return guarded("layout delete", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const l = await prisma.roomLayout.findUnique({ where: { id }, include: { room: true } });
    if (!l) throw new HttpError(404, "Nie znaleziono planu.");
    await prisma.$transaction([
      prisma.room.updateMany({ where: { id: l.roomId, defaultLayoutId: id }, data: { defaultLayoutId: null } }),
      prisma.roomLayout.delete({ where: { id } }),
    ]);
    await audit({ action: "ROOM_CHANGED", description: `Sala „${l.room.name}”: usunięto plan „${l.name}”`, userId: session.user.id, metadata: { layoutId: id } });
    return NextResponse.json({ ok: true });
  });
}
