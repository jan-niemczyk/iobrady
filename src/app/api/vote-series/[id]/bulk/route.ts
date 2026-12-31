import { NextResponse } from "next/server";
import { z } from "zod";
import { VoteVisibility, MajorityKind, MajorityBase } from "@prisma/client";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError, lockVoteRow } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { requireFeature } from "@/lib/features";

const schema = z.object({
  voteIds: z.array(z.string().max(64)).max(200).optional(),
  visibility: z.nativeEnum(VoteVisibility).optional(),
  majorityKind: z.nativeEnum(MajorityKind).optional(),
  majorityBase: z.nativeEnum(MajorityBase).optional(),
  firstVoteFinal: z.boolean().nullable().optional(),
  exclusionsReduceBase: z.boolean().optional(),
});
const LEGACY: Record<string, string> = { SIMPLE: "SIMPLE", ABSOLUTE: "ABSOLUTE", QUALIFIED_TWO_THIRDS: "QUALIFIED_TWO_THIRDS", QUALIFIED_THREE_FIFTHS: "QUALIFIED_THREE_FIFTHS" };

/** POST - hurtowa zmiana ustawień przygotowanych pozycji bloku (wszystkich albo wskazanych). */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote block bulk", async () => {
    const session = await requireOperator();
    await requireFeature("voteBlocks");
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const { voteIds, ...f } = parsed.data;
    const s = await prisma.voteSeries.findUnique({ where: { id } });
    if (!s || s.kind !== "SERIES") throw new HttpError(404, "Nie znaleziono bloku.");
    const votes = await prisma.vote.findMany({ where: { seriesId: id, status: "READY", ...(voteIds ? { id: { in: voteIds } } : {}) }, select: { id: true, type: true, boothMode: true } });
    const changed: string[] = [];
    await prisma.$transaction(async (tx) => {
      for (const v of votes) {
        await lockVoteRow(tx, v.id);
        const data: Record<string, unknown> = {};
        // Większość i jawność dotyczą głosowań za/przeciw; kworum i lista mają własne zasady.
        if (v.type === "STANDARD" || v.type === "PACKAGE") {
          if (f.majorityKind) { data.majorityKind = f.majorityKind; data.majority = LEGACY[f.majorityKind]; }
          if (f.majorityBase) data.majorityBase = f.majorityBase;
        }
        if (f.visibility && v.type !== "QUORUM") { data.visibility = f.visibility; if (f.visibility === "OPEN" && v.boothMode) data.boothMode = false; }
        if (f.firstVoteFinal !== undefined) data.firstVoteFinal = f.firstVoteFinal;
        if (f.exclusionsReduceBase !== undefined) data.exclusionsReduceBase = f.exclusionsReduceBase;
        if (!Object.keys(data).length) continue;
        const upd = await tx.vote.updateMany({ where: { id: v.id, status: "READY" }, data });
        if (upd.count) changed.push(v.id);
      }
      await audit({ action: "VOTE_SERIES_CHANGED", description: `Blok „${s.title}”: zmiana ustawień (${changed.length} poz.)`, meetingId: s.meetingId, userId: session.user.id, metadata: { seriesId: id, fields: f, voteIds: changed } }, tx);
    });
    publishToMeeting(s.meetingId, { type: "meeting.updated" });
    return NextResponse.json({ ok: true, changed: changed.length });
  });
}
