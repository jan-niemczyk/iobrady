import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

/**
 * GET - dokument zawiadomienia z odnośnika w wiadomości (bez logowania: adresat może nie mieć konta).
 * Zapisuje otwarcie odnośnika. To ewidencja otwarcia, nie potwierdzenie zapoznania się z treścią.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) return new NextResponse("Not found", { status: 404 });
  const d = await prisma.noticeDelivery.findUnique({ where: { token }, select: { id: true, pdf: true, firstOpenedAt: true } });
  if (!d?.pdf) return new NextResponse("Not found", { status: 404 });
  const now = new Date();
  await prisma.noticeDelivery.update({ where: { id: d.id }, data: { openCount: { increment: 1 }, lastOpenedAt: now, ...(d.firstOpenedAt ? {} : { firstOpenedAt: now }) } });
  return new NextResponse(Buffer.from(d.pdf), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="zawiadomienie.pdf"', "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}
