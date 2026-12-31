import { auth } from "@/lib/auth";
import { publishToMeeting } from "@/lib/events";
import { prisma } from "@/lib/db";
import { deriveVote } from "@/lib/voteDerive";
import { NextResponse } from "next/server";
import { z } from "zod";

const schema = z.object({ kind: z.enum(["COPY", "RESUMPTION", "RETRY"]) });

/** POST /api/votes/[id]/derive - kopia, reasumpcja albo ponowienie techniczne (pozycja przygotowana). */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return new NextResponse("Bad request", { status: 400 });
  const r = await deriveVote(id, parsed.data.kind, session.user.id);
  if (!r.ok) return new NextResponse(r.message, { status: r.status });
  const v = await prisma.vote.findUnique({ where: { id: r.voteId }, select: { meetingId: true } });
  if (v) publishToMeeting(v.meetingId, { type: "meeting.updated" });
  return NextResponse.json(r);
}
