import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { applyOrder } from "@/lib/agendaNumbering";
import { blocks, sameSet } from "@/lib/agendaOrder";

const schema = z.object({ ids: z.array(z.string().max(64)).max(1000), expected: z.array(z.string().max(64)).max(1000) });

/**
 * POST - zatwierdzenie nowej kolejności z trybu edycji (także w trakcie obrad). `expected` to kolejność,
 * od której operator zaczął edycję: gdy w międzyczasie porządek się zmienił - 409, nic nie zapisujemy.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("agenda reorder", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const all = await prisma.agendaItem.findMany({ where: { meetingId: id }, orderBy: { order: "asc" }, select: { id: true, number: true, title: true, isSubItem: true } });
    const cur = all.map((x) => x.id);
    if (cur.join() !== parsed.data.expected.join()) throw new HttpError(409, "Porządek zmienił się w trakcie edycji. Odśwież i wprowadź zmianę ponownie.");
    if (!sameSet(cur, parsed.data.ids)) throw new HttpError(400, "Lista punktów nie odpowiada porządkowi.");
    if (cur.join() === parsed.data.ids.join()) return NextResponse.json({ ok: true, changed: false });
    // Podpunkt nie może trafić na początek porządku bez punktu nadrzędnego.
    const byId = new Map(all.map((x) => [x.id, x]));
    const next = parsed.data.ids.map((x) => byId.get(x)!);
    if (next[0]?.isSubItem && !all[0]?.isSubItem) throw new HttpError(400, "Podpunkt nie może rozpoczynać porządku.");
    const before = blocks(all).map((b) => b[0].number).join(", ");
    await prisma.$transaction(async (tx) => {
      await applyOrder(tx, id, parsed.data.ids);
      await audit({ action: "AGENDA_CHANGED", description: `Zatwierdzono nową kolejność porządku obrad`, meetingId: id, userId: session.user.id, metadata: { kind: "reorder", before, order: next.map((x) => `${x.number} ${x.title.slice(0, 40)}`) } }, tx);
    });
    publishToMeeting(id, { type: "agenda.changed" });
    return NextResponse.json({ ok: true, changed: true });
  });
}
