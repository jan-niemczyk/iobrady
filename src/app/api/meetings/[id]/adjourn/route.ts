import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { lockMeetingRow } from "@/lib/meetingLock";
import { finishActiveSpeaker } from "@/lib/finishActiveSpeaker";
import { applyAttendance } from "@/lib/attendanceEvents";
import { ensureSittings } from "@/lib/sittings";

const schema = z.object({
  /** Termin kontynuacji; może zostać ustalony później. */
  nextAt: z.string().datetime().nullable().optional(),
  location: z.string().trim().max(300).nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});

/**
 * POST - odroczenie dalszej części posiedzenia (rozdz. 5). Kończy bieżącą część, zawiesza
 * rozpatrywany punkt, zapisuje wyjście obecnych z chwilą odroczenia (obecność każdej części
 * ustala się od nowa) i planuje kolejną część. Numer, porządek i numeracja głosowań pozostają.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("meeting adjourn", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const d = parsed.data;
    const now = new Date();
    if (d.nextAt && new Date(d.nextAt) <= now) throw new HttpError(400, "Termin kontynuacji musi być późniejszy.");
    const r = await prisma.$transaction(async (tx) => {
      await lockMeetingRow(tx, id);
      const m = await tx.meeting.findUnique({ where: { id }, select: { status: true, number: true, location: true, activeAttendanceCheckId: true, currentAgendaItemId: true } });
      if (!m) throw new HttpError(404, "Nie znaleziono posiedzenia.");
      if (m.status !== "OPEN" && m.status !== "IN_PROGRESS") throw new HttpError(409, "Odroczyć można tylko trwające posiedzenie.");
      if (await tx.vote.count({ where: { meetingId: id, status: "OPEN" } })) throw new HttpError(409, "Trwa głosowanie - zamknij je przed odroczeniem.");
      if (m.activeAttendanceCheckId) throw new HttpError(409, "Trwa sprawdzanie obecności - zakończ je przed odroczeniem.");
      await ensureSittings(tx, id);
      const cur = await tx.meetingSitting.findFirst({ where: { meetingId: id, startedAt: { not: null }, endedAt: null }, orderBy: { seq: "desc" } });
      if (!cur) throw new HttpError(409, "Brak trwającej części posiedzenia.");
      await finishActiveSpeaker(tx, id);
      await tx.agendaItem.updateMany({ where: { meetingId: id, status: "CURRENT" }, data: { status: "PAUSED" } });
      await tx.meetingSitting.update({ where: { id: cur.id }, data: { endedAt: now, endKind: "ADJOURNED", note: d.note || null } });
      const next = await tx.meetingSitting.create({ data: { meetingId: id, seq: cur.seq + 1, plannedAt: d.nextAt ? new Date(d.nextAt) : null, location: d.location || cur.location || m.location } });
      // Obecność części kończy się z odroczeniem.
      const present = await tx.meetingParticipant.findMany({ where: { meetingId: id, attendance: { status: "PRESENT" } }, select: { id: true, userId: true } });
      for (const p of present) await applyAttendance(tx, { meetingId: id, participantId: p.id, userId: p.userId, present: false, source: "SITTING", byUserId: session.user.id, at: now, reason: "Odroczenie posiedzenia" });
      await tx.meeting.update({ where: { id }, data: { status: "PAUSED", currentAgendaItemId: null, attendanceOpen: false, displayMode: "AUTO", breakUntil: null } });
      await audit({ action: "MEETING_ADJOURNED", description: `Odroczono posiedzenie ${m.number} po części ${cur.seq}${d.nextAt ? `; kontynuacja ${new Date(d.nextAt).toLocaleString("pl-PL", { timeZone: "Europe/Warsaw" })}` : ""}${d.note ? `; ${d.note}` : ""}`, meetingId: id, userId: session.user.id, metadata: { sitting: cur.seq, nextAt: d.nextAt ?? null } }, tx);
      return { ended: cur.seq, next: next.seq };
    });
    publishToMeeting(id, { type: "meeting.updated" });
    publishToMeeting(id, { type: "agenda.changed" });
    return NextResponse.json({ ok: true, ...r });
  });
}
