import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { requireFeature } from "@/lib/features";
import { recomputeIrrelevance, setIrrelevanceLinks } from "@/lib/irrelevance";

const schema = z.object({
  adopted: z.array(z.string().max(64)).max(500).default([]),
  rejected: z.array(z.string().max(64)).max(500).default([]),
  note: z.string().max(2000).nullable().optional(),
});

/** PUT - powiązania bezprzedmiotowości wychodzące z głosowania (moduł „Bloki głosowań”). */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote irrelevance links", async () => {
    const session = await requireOperator();
    await requireFeature("voteBlocks");
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const meetingId = await prisma.$transaction(async (tx) => {
      await setIrrelevanceLinks(tx, id, parsed.data, session.user.id);
      const v = await tx.vote.findUniqueOrThrow({ where: { id }, select: { meetingId: true } });
      await recomputeIrrelevance(tx, v.meetingId, session.user.id);
      return v.meetingId;
    });
    publishToMeeting(meetingId, { type: "meeting.updated" });
    return NextResponse.json({ ok: true });
  });
}
