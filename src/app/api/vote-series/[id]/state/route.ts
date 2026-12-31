import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { requireFeature } from "@/lib/features";

const schema = z.object({ action: z.enum(["start", "pause", "resume", "finish"]) });
const LABEL = { start: "Rozpoczęto", pause: "Wstrzymano", resume: "Wznowiono", finish: "Zakończono" } as const;

/**
 * POST - prowadzenie bloku: rozpoczęcie, wstrzymanie, wznowienie (także po zakończeniu, w kolejnej
 * części sesji), zakończenie. Nie zmienia punktów porządku obrad i nie otwiera głosowań.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote block state", async () => {
    const session = await requireOperator();
    await requireFeature("voteBlocks");
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const a = parsed.data.action;
    const s = await prisma.voteSeries.findUnique({ where: { id } });
    if (!s || s.kind !== "SERIES") throw new HttpError(404, "Nie znaleziono bloku.");
    const now = new Date();
    const ok: Record<typeof a, string[]> = { start: ["PREPARED"], pause: ["ACTIVE"], resume: ["PAUSED", "FINISHED"], finish: ["ACTIVE", "PAUSED"] };
    if (!ok[a].includes(s.state)) throw new HttpError(409, "Ta czynność nie pasuje do stanu bloku.");
    if (a === "start" || a === "resume") {
      const other = await prisma.voteSeries.findFirst({ where: { meetingId: s.meetingId, kind: "SERIES", state: "ACTIVE", id: { not: id } }, select: { title: true } });
      if (other) throw new HttpError(409, `Prowadzony jest blok „${other.title}” - najpierw go wstrzymaj albo zakończ.`);
    }
    const data = a === "start" ? { state: "ACTIVE", startedAt: now, pausedAt: null }
      : a === "pause" ? { state: "PAUSED", pausedAt: now }
      : a === "resume" ? { state: "ACTIVE", pausedAt: null, finishedAt: null }
      : { state: "FINISHED", finishedAt: now, pausedAt: null, reorderUnlocked: false, focusVoteId: null };
    await prisma.$transaction(async (tx) => {
      const upd = await tx.voteSeries.updateMany({ where: { id, state: s.state }, data });
      if (!upd.count) throw new HttpError(409, "Stan bloku zmienił się - odśwież widok.");
      await audit({ action: "VOTE_SERIES_STATE", description: `${LABEL[a]} blok „${s.title}”`, meetingId: s.meetingId, userId: session.user.id, metadata: { seriesId: id, action: a } }, tx);
    });
    publishToMeeting(s.meetingId, { type: "meeting.updated" });
    return NextResponse.json({ ok: true });
  });
}
