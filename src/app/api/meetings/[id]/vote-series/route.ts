import { requireFeature } from "@/lib/features";
import { writeBlockOrder } from "@/lib/voteBlocks";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";

const seriesConfig = z.object({
  title: z.string().trim().min(1, "Podaj nazwę serii.").max(300),
  kind: z.enum(["SERIES", "ELECTION"]).default("SERIES"),
  seats: z.number().int().min(1).max(500).nullable().optional(),
  advanceRule: z.enum(["ALL", "DROP_LAST", "TOP"]).optional(),
  advanceTop: z.number().int().min(1).max(500).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
});
const schema = seriesConfig.extend({ voteIds: z.array(z.string().max(64)).min(1).max(200) });

/**
 * Seria głosowań (rozdz. 15): przygotowane głosowania w ustalonej kolejności. Kolejne otwiera
 * prowadzący - zamknięcie jednego nie uruchamia następnego. Wybory: głosowania na listę kandydatów.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote series create", async () => {
    const session = await requireOperator();
    const { id: meetingId } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const d = parsed.data;
    // Wybory i bloki głosowań to osobne moduły na wspólnym modelu VoteSeries.
    await requireFeature(d.kind === "ELECTION" ? "elections" : "voteBlocks");
    if (new Set(d.voteIds).size !== d.voteIds.length) throw new HttpError(400, "Głosowanie występuje w serii dwa razy.");
    const votes = await prisma.vote.findMany({ where: { id: { in: d.voteIds }, meetingId }, select: { id: true, type: true, status: true, seriesId: true, maxSelections: true, pollMode: true } });
    if (votes.length !== d.voteIds.length) throw new HttpError(400, "Nie znaleziono głosowania w tym posiedzeniu.");
    if (votes.some((v) => v.seriesId)) throw new HttpError(409, "Głosowanie należy już do innej serii.");
    if (d.kind === "SERIES" && votes.some((v) => v.status !== "READY")) throw new HttpError(409, "Do serii dodaje się przygotowane głosowania.");
    if (d.kind === "ELECTION" && votes.some((v) => v.type !== "LIST" || v.pollMode)) throw new HttpError(400, "Wybory prowadzi się głosowaniem na listę kandydatów.");
    if (votes.some((v) => v.status === "CANCELLED")) throw new HttpError(409, "Głosowanie jest anulowane.");
    const seats = d.kind === "ELECTION" ? (d.seats ?? votes[0].maxSelections ?? 1) : null;

    const series = await prisma.$transaction(async (tx) => {
      const s = await tx.voteSeries.create({ data: { meetingId, title: d.title, kind: d.kind, seats, advanceRule: d.advanceRule ?? "ALL", advanceTop: d.advanceTop ?? null, description: d.kind === "SERIES" ? (d.description?.trim() || null) : null } });
      // Blok: wspólna ścieżka kolejności (partie komisji obok siebie, bez przenumerowania historii).
      if (d.kind === "SERIES") await writeBlockOrder(tx, s, d.voteIds);
      else for (const [i, vid] of d.voteIds.entries()) await tx.vote.update({ where: { id: vid }, data: { seriesId: s.id, seriesPos: i + 1 } });
      await audit({ action: "VOTE_SERIES_CHANGED", description: `${d.kind === "ELECTION" ? "Wybory" : "Seria głosowań"} „${d.title}” (${d.voteIds.length} gł.)`, meetingId, userId: session.user.id, metadata: { seriesId: s.id, voteIds: d.voteIds } }, tx);
      return s;
    });
    publishToMeeting(meetingId, { type: "meeting.updated" });
    return NextResponse.json({ ok: true, seriesId: series.id });
  });
}
