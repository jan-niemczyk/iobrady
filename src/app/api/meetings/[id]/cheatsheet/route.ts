import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { canManageMeeting } from "@/lib/canManage";
import { groupOfItem, jointGroups } from "@/lib/jointDiscussion";
import { memoView } from "@/lib/memos";

/** Ściąga prowadzącego dla bieżącego punktu (przy dyskusji łącznej - wszystkich jej punktów w porządku obrad). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id: meetingId } = await ctx.params;
  if (!(await canManageMeeting(session, meetingId))) return NextResponse.json({ items: [] });
  const m = await prisma.meeting.findUnique({ where: { id: meetingId }, select: { currentAgendaItemId: true } });
  if (!m?.currentAgendaItemId) return NextResponse.json({ items: [] });
  const g = groupOfItem(await jointGroups(prisma, meetingId), m.currentAgendaItemId);
  const items = await prisma.agendaItem.findMany({
    where: { id: { in: g ? g.items.map((i) => i.id) : [m.currentAgendaItemId] } },
    orderBy: { order: "asc" }, select: { id: true, number: true, title: true, unnumbered: true },
  });
  const memos = await prisma.agendaItemMemo.findMany({ where: { agendaItemId: { in: items.map((i) => i.id) }, kind: "CHAIR_HINT" }, orderBy: { createdAt: "asc" } });
  const views = await memoView(memos, session.user.id);
  return NextResponse.json({
    items: items.map((i) => ({ id: i.id, label: i.unnumbered ? null : `Pkt ${i.number}`, title: i.title, hints: views.filter((v) => v.agendaItemId === i.id) }))
      .filter((i) => i.hints.length > 0),
  });
}
