import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { chairCandidates } from "@/lib/chairMessages";
import { getOnlineGlobalIds, getOnlineUserIds } from "@/lib/events";
import { groupOfItem, jointGroups } from "@/lib/jointDiscussion";

/** Komunikaty do prowadzącego - strona nadawcy (obsługa posiedzenia). Widzi wyłącznie własne. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });
  const { id: meetingId } = await ctx.params;
  const online = new Set([...getOnlineUserIds(meetingId), ...getOnlineGlobalIds()]);
  const candidates = (await chairCandidates(meetingId)).map((c) => ({ ...c, online: online.has(c.userId) }));
  const sent = await prisma.chairMessage.findMany({
    where: { meetingId, senderId: session.user.id },
    orderBy: { createdAt: "desc" }, take: 50,
    include: { receipts: true, agendaItem: { select: { number: true, title: true, unnumbered: true } } },
  });
  const nameOf = new Map(candidates.map((c) => [c.userId, c.name]));
  return NextResponse.json({
    candidates,
    sent: sent.map((m) => ({
      id: m.id, content: m.content, urgent: m.urgent, createdAt: m.createdAt.toISOString(),
      releasedAt: m.releasedAt?.toISOString() ?? null, revokedKind: m.revokedKind,
      item: m.agendaItem ? (m.agendaItem.unnumbered ? m.agendaItem.title : `Pkt ${m.agendaItem.number}`) : null,
      receipts: m.receipts.map((r) => ({
        userId: r.userId, name: nameOf.get(r.userId) ?? "-", online: online.has(r.userId),
        deliveredAt: r.deliveredAt?.toISOString() ?? null, seenAt: r.seenAt?.toISOString() ?? null,
        ackAt: r.ackAt?.toISOString() ?? null, reply: r.reply, repliedAt: r.repliedAt?.toISOString() ?? null,
      })),
    })),
  });
}

const schema = z.object({
  content: z.string().trim().min(1).max(1000),
  recipientIds: z.array(z.string().max(64)).min(1).max(20),
  urgent: z.boolean().optional().default(false),
  sound: z.boolean().optional().default(false),
  agendaItemId: z.string().max(64).nullable().optional(),
});

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });
  const { id: meetingId } = await ctx.params;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return new NextResponse("Podaj treść i odbiorców.", { status: 400 });
  const d = parsed.data;
  const allowed = new Set((await chairCandidates(meetingId)).map((c) => c.userId));
  const recipients = [...new Set(d.recipientIds)];
  if (recipients.some((r) => !allowed.has(r))) return new NextResponse("Odbiorca nie pełni funkcji prowadzącego ani przewodniczącego komisji.", { status: 400 });

  let releasedAt: Date | null = new Date();
  if (d.agendaItemId) {
    const item = await prisma.agendaItem.findFirst({ where: { id: d.agendaItemId, meetingId }, select: { id: true } });
    if (!item) return new NextResponse("Punkt nie należy do posiedzenia.", { status: 400 });
    // Przygotowany do punktu: widoczny dopiero po jego rozpoczęciu (albo od razu, gdy już trwa).
    const m = await prisma.meeting.findUnique({ where: { id: meetingId }, select: { currentAgendaItemId: true } });
    const g = groupOfItem(await jointGroups(prisma, meetingId), m?.currentAgendaItemId);
    const live = m?.currentAgendaItemId === item.id || !!g?.items.some((i) => i.id === item.id);
    releasedAt = live ? new Date() : null;
  }
  const msg = await prisma.chairMessage.create({
    data: {
      meetingId, senderId: session.user.id, recipientIds: recipients, content: d.content,
      urgent: d.urgent, sound: d.urgent && d.sound, agendaItemId: d.agendaItemId ?? null, releasedAt,
      receipts: { create: recipients.map((userId) => ({ userId })) },
    },
  });
  return NextResponse.json({ ok: true, id: msg.id, released: !!releasedAt });
}
