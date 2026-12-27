import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { openVoteNow } from "@/lib/openVote";
import { checkVoteScope } from "@/lib/voteScope";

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
  if (ids.length > 1) {
    for (const vid of ids) {
      const c = await checkVoteScope(vid);
      const err = c?.issues.find((i) => i.level === "error");
      if (err) return new NextResponse(`${c?.scopeLabel ?? "Głosowanie"}: ${err.text}`, { status: 409 });
    }
  }
  for (const vid of ids) {
    const r = await openVoteNow(vid, session.user.id);
    if (!r.ok) return new NextResponse(r.message, { status: r.status });
  }
  return NextResponse.json({ ok: true, opened: ids.length });
}
