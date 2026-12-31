import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { setManualIrrelevance } from "@/lib/irrelevance";

const schema = z.object({ irrelevant: z.boolean() });

/** POST - ręczne oznaczenie pozycji jako bezprzedmiotowej albo przywrócenie (bez uzasadnienia). */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote irrelevant manual", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const meetingId = await prisma.$transaction(async (tx) => {
      await setManualIrrelevance(tx, id, parsed.data.irrelevant, session.user.id);
      return (await tx.vote.findUniqueOrThrow({ where: { id }, select: { meetingId: true } })).meetingId;
    });
    publishToMeeting(meetingId, { type: "meeting.updated" });
    return NextResponse.json({ ok: true });
  });
}
