import { featureGate } from "@/lib/features";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { lockMeetingRow } from "@/lib/meetingLock";
import { publishToMeeting } from "@/lib/events";
import { readAssignments, sanitizeItems, seatsOf } from "@/lib/roomPlan";
import { comparePl } from "@/lib/sortPl";

/**
 * Sala i rozmieszczenie uczestników posiedzenia (rozdz. 18.4).
 * GET - sala, wybrany wariant, zatwierdzona geometria, przydział oraz uczestnicy z grupą.
 * PATCH - { roomId?, roomLayoutId?, seatAssignments? }. W trakcie głosowania nikogo nie przesadzamy (409).
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("GET", "roomPlan", { operatorRead: true }); if (gate) return gate;
  return guarded("seating get", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const m = await prisma.meeting.findUnique({ where: { id }, select: { id: true, roomId: true, roomLayoutId: true, seatAssignments: true, room: { select: { id: true, name: true, defaultLayoutId: true } } } });
    if (!m) throw new HttpError(404, "Nie znaleziono posiedzenia.");
    const layoutId = m.roomLayoutId ?? m.room?.defaultLayoutId ?? null;
    const layout = layoutId ? await prisma.roomLayout.findFirst({ where: { id: layoutId, roomId: m.roomId ?? "" }, select: { id: true, name: true, version: true, items: true } }) : null;
    const participants = await prisma.meetingParticipant.findMany({
      where: { meetingId: id },
      select: { userId: true, hasVotingRight: true, user: { select: { firstName: true, lastName: true, groupId: true, group: { select: { id: true, name: true, shortName: true } } } } },
    });
    participants.sort((a, b) => comparePl(a.user.lastName, b.user.lastName) || comparePl(a.user.firstName, b.user.firstName));
    const openVote = await prisma.vote.findFirst({ where: { meetingId: id, status: "OPEN" }, select: { id: true } });
    return NextResponse.json({
      room: m.room, roomLayoutId: m.roomLayoutId,
      layout: layout ? { id: layout.id, name: layout.name, version: layout.version, items: sanitizeItems(layout.items) ?? [] } : null,
      assignments: readAssignments(m.seatAssignments),
      participants: participants.map((p) => ({ userId: p.userId, name: `${p.user.lastName} ${p.user.firstName}`, hasVotingRight: p.hasVotingRight, group: p.user.group })),
      voteOpen: !!openVote,
    });
  });
}

const schema = z.object({
  roomId: z.string().max(64).nullable().optional(),
  roomLayoutId: z.string().max(64).nullable().optional(),
  seatAssignments: z.object({
    seats: z.record(z.string().max(40), z.string().max(64)),
    locked: z.array(z.string().max(40)).max(500).default([]),
    blocked: z.array(z.string().max(40)).max(500).default([]),
  }).optional(),
});

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("PATCH", "roomPlan", { operatorRead: true }); if (gate) return gate;
  return guarded("seating patch", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const d = parsed.data;
    await prisma.$transaction(async (tx) => {
      await lockMeetingRow(tx, id);
      const m = await tx.meeting.findUnique({ where: { id }, select: { roomId: true, roomLayoutId: true, room: { select: { defaultLayoutId: true } } } });
      if (!m) throw new HttpError(404, "Nie znaleziono posiedzenia.");
      if (await tx.vote.findFirst({ where: { meetingId: id, status: "OPEN" }, select: { id: true } }))
        throw new HttpError(409, "Trwa głosowanie. Rozmieszczenie można zmienić po jego zamknięciu.");
      const data: { roomId?: string | null; roomLayoutId?: string | null; seatAssignments?: object } = {};
      const roomId = d.roomId !== undefined ? d.roomId : m.roomId;
      if (d.roomId !== undefined) {
        if (d.roomId && !(await tx.room.findUnique({ where: { id: d.roomId }, select: { id: true } }))) throw new HttpError(400, "Nie znaleziono sali.");
        data.roomId = d.roomId;
        if (d.roomId !== m.roomId) data.roomLayoutId = null;
      }
      if (d.roomLayoutId !== undefined) {
        if (d.roomLayoutId) {
          const l = await tx.roomLayout.findFirst({ where: { id: d.roomLayoutId, roomId: roomId ?? "" }, select: { items: true } });
          if (!l) throw new HttpError(400, "Plan nie należy do sali posiedzenia.");
          if (!l.items) throw new HttpError(409, "Ten plan nie jest zatwierdzony.");
        }
        data.roomLayoutId = d.roomLayoutId;
      }
      if (d.seatAssignments) {
        const layoutId = data.roomLayoutId !== undefined ? data.roomLayoutId : (m.roomLayoutId ?? m.room?.defaultLayoutId ?? null);
        const l = layoutId ? await tx.roomLayout.findUnique({ where: { id: layoutId }, select: { items: true } }) : null;
        const seatIds = new Set(seatsOf(sanitizeItems(l?.items) ?? []).map((s) => s.id));
        const members = new Set((await tx.meetingParticipant.findMany({ where: { meetingId: id }, select: { userId: true } })).map((p) => p.userId));
        const a = readAssignments(d.seatAssignments);
        for (const [sid, uid] of Object.entries(a.seats)) {
          if (!seatIds.has(sid)) throw new HttpError(400, "Przydział wskazuje miejsce spoza planu.");
          if (!members.has(uid)) throw new HttpError(400, "Przydział wskazuje osobę spoza posiedzenia.");
        }
        if (Object.keys(a.seats).length !== Object.keys(d.seatAssignments.seats).length) throw new HttpError(400, "Ta sama osoba ma kilka miejsc.");
        data.seatAssignments = { seats: a.seats, locked: a.locked.filter((s) => seatIds.has(s)), blocked: a.blocked.filter((s) => seatIds.has(s) && !a.seats[s]) };
      }
      await tx.meeting.update({ where: { id }, data });
      await audit({
        action: "ROOM_CHANGED",
        description: d.seatAssignments ? `Zmieniono rozmieszczenie uczestników (${Object.keys(d.seatAssignments.seats).length} miejsc)` : "Zmieniono salę lub plan posiedzenia",
        meetingId: id, userId: session.user.id, metadata: { roomId: d.roomId, roomLayoutId: d.roomLayoutId },
      }, tx);
    });
    publishToMeeting(id, { type: "meeting.updated" });
    return NextResponse.json({ ok: true });
  });
}
