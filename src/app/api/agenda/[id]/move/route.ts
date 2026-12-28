import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { applyOrder, ORDER_PROTECTED } from "@/lib/agendaNumbering";
import { moveStep, moveTo } from "@/lib/agendaOrder";

const schema = z.object({
  direction: z.enum(["up", "down"]).optional(),
  afterId: z.string().max(64).optional(), // przenieś TEN punkt (z podpunktami) tuż za wskazanym punktem
  toStart: z.boolean().optional(),
});

/**
 * Przeniesienie punktu przed obradami. Punkt zwykły przenosi się razem z podpunktami, podpunkt
 * w obrębie swojego punktu. Po rozpoczęciu obrad - 409: kolejność zmienia się w trybie edycji
 * z zatwierdzeniem (POST /api/meetings/[id]/agenda/reorder).
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR")
    return new NextResponse("Unauthorized", { status: 401 });

  const { id } = await ctx.params;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return new NextResponse("Bad request", { status: 400 });

  const item = await prisma.agendaItem.findUnique({ where: { id }, include: { meeting: { select: { status: true } } } });
  if (!item) return new NextResponse("Not found", { status: 404 });
  if (ORDER_PROTECTED.has(item.meeting.status))
    return new NextResponse("Obrady trwają: zmień kolejność w trybie edycji i zatwierdź ją.", { status: 409 });

  const all = await prisma.agendaItem.findMany({ where: { meetingId: item.meetingId }, orderBy: { order: "asc" }, select: { id: true, isSubItem: true } });
  let next = all;
  if (parsed.data.afterId !== undefined || parsed.data.toStart) next = moveTo(all, [id], parsed.data.toStart ? null : parsed.data.afterId ?? null);
  else if (parsed.data.direction) next = moveStep(all, id, parsed.data.direction === "up" ? -1 : 1);
  else return new NextResponse("Bad request", { status: 400 });

  if (next.some((x, i) => x.id !== all[i].id)) {
    await prisma.$transaction((tx) => applyOrder(tx, item.meetingId, next.map((x) => x.id)));
    publishToMeeting(item.meetingId, { type: "agenda.changed" });
  }
  return NextResponse.json({ ok: true });
}
