import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { lockMeetingRow } from "@/lib/meetingLock";

/** POST - rozpoczęcie kolejnej (zaplanowanej) części odroczonego posiedzenia. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("meeting resume", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const seq = await prisma.$transaction(async (tx) => {
      await lockMeetingRow(tx, id);
      const m = await tx.meeting.findUnique({ where: { id }, select: { status: true, number: true, location: true } });
      if (!m) throw new HttpError(404, "Nie znaleziono posiedzenia.");
      if (m.status !== "PAUSED") throw new HttpError(409, "Posiedzenie nie jest odroczone.");
      const now = new Date();
      let next = await tx.meetingSitting.findFirst({ where: { meetingId: id, startedAt: null }, orderBy: { seq: "asc" } });
      if (!next) {
        const last = await tx.meetingSitting.findFirst({ where: { meetingId: id }, orderBy: { seq: "desc" } });
        next = await tx.meetingSitting.create({ data: { meetingId: id, seq: (last?.seq ?? 0) + 1, plannedAt: now, location: last?.location ?? m.location } });
      }
      await tx.meetingSitting.update({ where: { id: next.id }, data: { startedAt: now } });
      await tx.meeting.update({ where: { id }, data: { status: "IN_PROGRESS" } });
      await audit({ action: "MEETING_RESUMED", description: `Rozpoczęto część ${next.seq} posiedzenia ${m.number}`, meetingId: id, userId: session.user.id, metadata: { sitting: next.seq } }, tx);
      return next.seq;
    });
    publishToMeeting(id, { type: "meeting.updated" });
    return NextResponse.json({ ok: true, seq });
  });
}
