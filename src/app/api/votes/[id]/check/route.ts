import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { checkVoteScope } from "@/lib/voteScope";

/** Lista uprawnionych i niezgodności konfiguracji przed otwarciem (także całej partii komisji). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const vote = await prisma.vote.findUnique({ where: { id }, select: { batchId: true } });
  if (!vote) return new NextResponse("Not found", { status: 404 });
  const ids = vote.batchId
    ? (await prisma.vote.findMany({ where: { batchId: vote.batchId }, orderBy: { createdAt: "asc" }, select: { id: true } })).map((v) => v.id)
    : [id];
  const checks = [];
  for (const vid of ids) checks.push(await checkVoteScope(vid));
  return NextResponse.json({ checks: checks.filter(Boolean) });
}
