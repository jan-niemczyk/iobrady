import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { requireFeature } from "@/lib/features";

const schema = z.object({ voteId: z.string().max(64).nullable() });

/**
 * POST - pozycja wskazana w widoku bloku. Prezentacja podświetla wyłącznie jej punkt porządku
 * (bez tytułu, karty i zapowiedzi głosowania). Bez wpisu do historii - to stan roboczy obsługi.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote series focus", async () => {
    await requireOperator();
    await requireFeature("voteBlocks");
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const s = await prisma.voteSeries.findUnique({ where: { id }, select: { meetingId: true, kind: true, focusVoteId: true } });
    if (!s || s.kind !== "SERIES") throw new HttpError(404, "Nie znaleziono bloku.");
    const voteId = parsed.data.voteId;
    if (voteId) {
      const v = await prisma.vote.findFirst({ where: { id: voteId, seriesId: id }, select: { id: true } });
      if (!v) throw new HttpError(400, "Pozycja nie należy do bloku.");
    }
    if (s.focusVoteId !== voteId) {
      await prisma.voteSeries.update({ where: { id }, data: { focusVoteId: voteId } });
      publishToMeeting(s.meetingId, { type: "meeting.updated" });
    }
    return NextResponse.json({ ok: true });
  });
}
