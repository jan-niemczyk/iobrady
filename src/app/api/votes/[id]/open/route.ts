import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { openVotesNow } from "@/lib/openVote";

/**
 * Otwarcie głosowania. Głosowanie z partii (jednoczesne głosowania komisji) otwiera jedną czynnością
 * wszystkie przygotowane głosowania tej partii - najpierw kontrola wszystkich, potem otwarcie.
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR")
    return new NextResponse("Unauthorized", { status: 401 });

  const { id } = await ctx.params;
  const vote = await prisma.vote.findUnique({ where: { id }, select: { batchId: true } });
  if (!vote) return new NextResponse("Not found", { status: 404 });

  const ids = vote.batchId
    ? (await prisma.vote.findMany({ where: { batchId: vote.batchId, status: { in: ["READY", "DRAFT"] } }, orderBy: { createdAt: "asc" }, select: { id: true } })).map((v) => v.id)
    : [id];
  // Partia komisji: jedna transakcja i wspólny moment otwarcia; błąd jednej komisji nie otwiera żadnej.
  const r = await openVotesNow(ids.length ? ids : [id], session.user.id);
  if (!r.ok) return new NextResponse(r.message, { status: r.status });
  return NextResponse.json({ ok: true, opened: ids.length || 1, numbers: r.numbers });
}
