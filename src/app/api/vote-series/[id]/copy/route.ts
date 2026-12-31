import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { requireFeature } from "@/lib/features";
import { blockVotes } from "@/lib/voteBlocks";
import { deriveVote } from "@/lib/voteDerive";

/**
 * POST - kopia całego bloku: nowe przygotowane pozycje w tej samej kolejności. Powiązania
 * bezprzedmiotowości przenoszone wyłącznie między nowymi ID; zewnętrzne są pomijane i wskazane.
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote block copy", async () => {
    const session = await requireOperator();
    await requireFeature("voteBlocks");
    const { id } = await ctx.params;
    const s = await prisma.voteSeries.findUnique({ where: { id } });
    if (!s || s.kind !== "SERIES") throw new HttpError(404, "Nie znaleziono bloku.");
    const src = await prisma.$transaction((tx) => blockVotes(tx, id));
    const map = new Map<string, string>();
    const differences: string[] = [];
    for (const v of src) {
      const r = await deriveVote(v.id, "COPY", session.user.id);
      if (!r.ok) throw new HttpError(r.status, r.message);
      map.set(v.id, r.voteId);
      differences.push(...r.differences);
    }
    const links = await prisma.voteIrrelevance.findMany({
      where: { OR: [{ sourceVoteId: { in: [...map.keys()] } }, { targetVoteId: { in: [...map.keys()] } }] },
      include: { source: { select: { number: true, title: true } }, target: { select: { number: true, title: true } } },
    });
    const skipped = links.filter((l) => !(map.has(l.sourceVoteId) && map.has(l.targetVoteId)))
      .map((l) => `${l.source.number != null ? `nr ${l.source.number} ` : ""}„${l.source.title}” → „${l.target.title}” (${l.onOutcome === "ADOPTED" ? "przyjęcie" : "odrzucenie"})`);
    const copy = await prisma.$transaction(async (tx) => {
      const n = await tx.voteSeries.create({ data: { meetingId: s.meetingId, title: `Kopia: ${s.title}`.slice(0, 300), kind: "SERIES", description: s.description } });
      for (const [i, v] of src.entries()) await tx.vote.update({ where: { id: map.get(v.id)! }, data: { seriesId: n.id, seriesPos: i + 1 } });
      const inner = links.filter((l) => map.has(l.sourceVoteId) && map.has(l.targetVoteId));
      if (inner.length) await tx.voteIrrelevance.createMany({ data: inner.map((l) => ({ meetingId: s.meetingId, sourceVoteId: map.get(l.sourceVoteId)!, targetVoteId: map.get(l.targetVoteId)!, onOutcome: l.onOutcome, note: l.note })) });
      await audit({ action: "VOTE_SERIES_CHANGED", description: `Skopiowano blok „${s.title}” (${src.length} poz.)`, meetingId: s.meetingId, userId: session.user.id, metadata: { seriesId: n.id, sourceSeriesId: id, map: Object.fromEntries(map), skipped } }, tx);
      return n;
    });
    publishToMeeting(s.meetingId, { type: "meeting.updated" });
    return NextResponse.json({ ok: true, seriesId: copy.id, voteIds: src.map((v) => map.get(v.id)), skippedLinks: skipped, differences: [...new Set(differences)] });
  });
}
