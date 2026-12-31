import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { requireFeature } from "@/lib/features";
import { blockVotes, moveInBlocks, writeBlockOrder } from "@/lib/voteBlocks";
import { deriveVote } from "@/lib/voteDerive";

const schema = z.discriminatedUnion("action", [
  /** Przeniesienie przed/po/na miejsce (index od 0) w tym albo innym bloku; toSeriesId: null - poza blok. */
  z.object({ action: z.literal("move"), voteId: z.string().max(64), toSeriesId: z.string().max(64).nullable().optional(), index: z.number().int().min(0).max(1000) }),
  z.object({ action: z.literal("add"), voteIds: z.array(z.string().max(64)).min(1).max(200), index: z.number().int().min(0).max(1000).optional() }),
  /** Kopia przygotowanej pozycji wstawiona tuż po niej. */
  z.object({ action: z.literal("duplicate"), voteId: z.string().max(64) }),
]);

/** POST - operacje na pozycjach bloku głosowań. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote block items", async () => {
    const session = await requireOperator();
    await requireFeature("voteBlocks");
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const d = parsed.data;
    const s = await prisma.voteSeries.findUnique({ where: { id } });
    if (!s || s.kind !== "SERIES") throw new HttpError(404, "Nie znaleziono bloku.");
    let created: { voteId: string; differences: string[] } | null = null;
    if (d.action === "duplicate") {
      const cur = await prisma.vote.findFirst({ where: { id: d.voteId, seriesId: id }, select: { id: true } });
      if (!cur) throw new HttpError(404, "Pozycja nie należy do tego bloku.");
      const r = await deriveVote(d.voteId, "COPY", session.user.id);
      if (!r.ok) throw new HttpError(r.status, r.message);
      created = { voteId: r.voteId, differences: r.differences };
    }
    await prisma.$transaction(async (tx) => {
      const order = (await blockVotes(tx, id)).map((v) => v.id);
      if (d.action === "move") {
        const to = d.toSeriesId === undefined ? s : d.toSeriesId === null ? null : await tx.voteSeries.findUnique({ where: { id: d.toSeriesId } });
        if (d.toSeriesId && !to) throw new HttpError(404, "Nie znaleziono bloku docelowego.");
        await moveInBlocks(tx, s, d.voteId, to, d.index);
      } else if (d.action === "add") {
        const at = Math.min(d.index ?? order.length, order.length);
        await writeBlockOrder(tx, s, [...order.slice(0, at), ...d.voteIds, ...order.slice(at)], { checkLock: false });
      } else if (created) {
        const at = order.indexOf(d.voteId) + 1;
        await writeBlockOrder(tx, s, [...order.slice(0, at), created.voteId, ...order.slice(at)], { checkLock: false });
      }
      await audit({ action: "VOTE_SERIES_CHANGED", description: `Blok „${s.title}”: ${d.action === "move" ? "przeniesiono pozycję" : d.action === "add" ? "dodano pozycje" : "zduplikowano pozycję"}`, meetingId: s.meetingId, userId: session.user.id, metadata: { seriesId: id, ...d } }, tx);
    });
    publishToMeeting(s.meetingId, { type: "meeting.updated" });
    return NextResponse.json({ ok: true, ...(created ?? {}) });
  });
}
