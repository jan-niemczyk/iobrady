import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";

/**
 * Zmiana stanu komunikatu. Nadawca: wycofanie albo oznaczenie jako nieaktualny. Odbiorca:
 * wyświetlenie, potwierdzenie "Przyjąłem" i odpowiedź (gotowa albo własny tekst).
 */
const schema = z.union([
  z.object({ revoke: z.enum(["WITHDRAWN", "OUTDATED"]) }),
  z.object({ seen: z.literal(true) }),
  z.object({ ack: z.literal(true) }),
  z.object({ reply: z.string().trim().min(1).max(300) }),
]);

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return new NextResponse("Bad request", { status: 400 });
  const msg = await prisma.chairMessage.findUnique({ where: { id }, select: { senderId: true, recipientIds: true, revokedKind: true } });
  if (!msg) return new NextResponse("Not found", { status: 404 });
  const me = session.user.id;
  const d = parsed.data;

  if ("revoke" in d) {
    if (msg.senderId !== me) return new NextResponse("Forbidden", { status: 403 });
    await prisma.chairMessage.update({ where: { id }, data: { revokedKind: d.revoke, revokedAt: new Date() } });
    return NextResponse.json({ ok: true });
  }
  if (!msg.recipientIds.includes(me)) return new NextResponse("Forbidden", { status: 403 });
  const now = new Date();
  // Wyświetlenie zapisujemy raz (pierwsze); potwierdzenie i odpowiedź także oznaczają wyświetlenie.
  await prisma.chairMessageReceipt.updateMany({ where: { messageId: id, userId: me, seenAt: null }, data: { seenAt: now } });
  if ("ack" in d) await prisma.chairMessageReceipt.update({ where: { messageId_userId: { messageId: id, userId: me } }, data: { ackAt: now } });
  if ("reply" in d) await prisma.chairMessageReceipt.update({ where: { messageId_userId: { messageId: id, userId: me } }, data: { reply: d.reply, repliedAt: now } });
  return NextResponse.json({ ok: true });
}
