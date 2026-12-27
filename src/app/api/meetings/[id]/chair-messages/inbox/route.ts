import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { groupOfItem, jointGroups } from "@/lib/jointDiscussion";

/**
 * Komunikaty do prowadzącego - strona odbiorcy. Wyłącznie komunikaty, w których osoba jest
 * wskazanym odbiorcą; pobranie oznacza dostarczenie do aktywnego panelu (nie przeczytanie).
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id: meetingId } = await ctx.params;
  const me = session.user.id;
  const msgs = await prisma.chairMessage.findMany({
    where: { meetingId, recipientIds: { has: me }, releasedAt: { not: null } },
    orderBy: { createdAt: "desc" }, take: 30,
    include: { receipts: { where: { userId: me } }, agendaItem: { select: { id: true, order: true, number: true, title: true, unnumbered: true } } },
  });
  if (msgs.length === 0) return NextResponse.json({ messages: [] });
  const undelivered = msgs.filter((m) => m.receipts[0] && !m.receipts[0].deliveredAt).map((m) => m.id);
  if (undelivered.length) await prisma.chairMessageReceipt.updateMany({ where: { userId: me, messageId: { in: undelivered } }, data: { deliveredAt: new Date() } });

  const senders = await prisma.user.findMany({ where: { id: { in: [...new Set(msgs.map((m) => m.senderId))] } }, select: { id: true, firstName: true, lastName: true } });
  const senderName = new Map(senders.map((u) => [u.id, `${u.firstName} ${u.lastName}`]));
  // Komunikaty punktów bieżącej dyskusji (także łącznej) na górze, w porządku obrad.
  const m = await prisma.meeting.findUnique({ where: { id: meetingId }, select: { currentAgendaItemId: true } });
  const g = groupOfItem(await jointGroups(prisma, meetingId), m?.currentAgendaItemId);
  const curIds = new Set(g ? g.items.map((i) => i.id) : m?.currentAgendaItemId ? [m.currentAgendaItemId] : []);
  const rank = (x: typeof msgs[number]) => (x.agendaItem && curIds.has(x.agendaItem.id) ? x.agendaItem.order : 100000);
  const sorted = [...msgs].sort((a, b) => rank(a) - rank(b) || b.createdAt.getTime() - a.createdAt.getTime());
  return NextResponse.json({
    messages: sorted.map((x) => ({
      id: x.id, content: x.content, urgent: x.urgent, sound: x.sound, createdAt: x.createdAt.toISOString(),
      revokedKind: x.revokedKind, sender: senderName.get(x.senderId) ?? "Obsługa",
      item: x.agendaItem ? (x.agendaItem.unnumbered ? x.agendaItem.title : `Pkt ${x.agendaItem.number}`) : null,
      seen: !!x.receipts[0]?.seenAt, ack: !!x.receipts[0]?.ackAt, reply: x.receipts[0]?.reply ?? null,
    })),
  });
}
