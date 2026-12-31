import { HttpError } from "@/lib/booth";
import { setActive, validateDeputy } from "@/lib/seatAdmin";
import { isEnabled } from "@/lib/features";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { audit } from "@/lib/audit";
import { NextResponse } from "next/server";
import { z } from "zod";
import { weightSchema } from "@/lib/weightedVotes";

const patchSchema = z.object({
  hasVotingRight: z.boolean().optional(),
  isInvitedGuest: z.boolean().optional(),
  isChairperson: z.boolean().optional(),
  hasPriorityRight: z.boolean().optional(),
  canUseMiniDisplay: z.boolean().optional(),
  excludedFromMeeting: z.boolean().optional(),
  // null = priorytet globalny; wartość = tylko w tym punkcie porządku
  priorityAgendaItemId: z.string().max(64).nullable().optional(),
  priorityAgendaItemIds: z.array(z.string().max(64)).max(5000).optional(),
  // Rozdz. 4: zastępca miejsca członka (userId członka; null - bez zastępstwa) i przekazanie głosu.
  deputyForUserId: z.string().max(64).nullable().optional(),
  seatHandover: z.boolean().optional(),
  // Rozdz. 24: waga głosu miejsca (moduł „Głosy ważone”); otwarte głosowanie ma własną migawkę.
  voteWeight: weightSchema.optional(),
});

export async function PATCH(req: Request, ctx: { params: Promise<{ mpId: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR")
    return new NextResponse("Unauthorized", { status: 401 });

  const { mpId } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return new NextResponse("Bad request", { status: 400 });

  const mp = await prisma.meetingParticipant.findUnique({ where: { id: mpId } });
  if (!mp) return new NextResponse("Not found", { status: 404 });

  // Gość nigdy nie ma prawa głosu (nie głosuje i nie wlicza się do kworum).
  const data = { ...parsed.data };
  if (data.isInvitedGuest === true || (mp.isInvitedGuest && data.isInvitedGuest !== false)) data.hasVotingRight = false;

  if (data.voteWeight !== undefined && data.voteWeight !== mp.voteWeight && !(await isEnabled("weightedVotes"))) return NextResponse.json({ error: "Funkcja „Głosy ważone” jest wyłączona." }, { status: 403 });

  // Przypisanie zastępcy i przekazanie głosu - moduł „deputies” (usunięcie przypisania zawsze).
  if (((data.deputyForUserId ?? null) !== null || data.seatHandover === true) && !(await isEnabled("deputies"))) return NextResponse.json({ error: "Funkcja „Zastępstwa i upoważnienia” jest wyłączona." }, { status: 403 });

  // Miejsce członka i zastępcy: wspólna walidacja (bez łańcuchów, cykli i dwóch zastępców; organ dopuszcza).
  if (data.deputyForUserId !== undefined && data.deputyForUserId !== null) {
    try { await validateDeputy(mp.meetingId, mpId, data.deputyForUserId); }
    catch (e) { if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status }); throw e; }
  }
  // Zgodność wsteczna: seatHandover na wierszu zastępcy = ręczny wybór reprezentanta miejsca.
  const handover = data.seatHandover;
  delete data.seatHandover;
  const deputyFor = data.deputyForUserId !== undefined ? data.deputyForUserId : mp.deputyForUserId;
  if (handover === true && !deputyFor) return NextResponse.json({ error: "Ta osoba nie jest zastępcą." }, { status: 400 });
  await prisma.meetingParticipant.update({ where: { id: mpId }, data });
  // Usunięcie zastępcy kasuje ręczny wybór wskazujący na niego.
  if (data.deputyForUserId !== undefined && mp.deputyForUserId && mp.deputyForUserId !== data.deputyForUserId)
    await prisma.meetingParticipant.updateMany({ where: { meetingId: mp.meetingId, userId: mp.deputyForUserId, seatActiveUserId: mp.userId }, data: { seatActiveUserId: null } });
  if (handover !== undefined && deputyFor) {
    const owner = await prisma.meetingParticipant.findUnique({ where: { meetingId_userId: { meetingId: mp.meetingId, userId: deputyFor } }, select: { seatActiveUserId: true } });
    if (handover || owner?.seatActiveUserId === mp.userId) {
      try { await setActive(mp.meetingId, deputyFor, handover ? mp.userId : null, session.user.id); }
      catch (e) { if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status }); throw e; }
    }
  }

  const seatChange = data.deputyForUserId !== undefined || handover !== undefined;
  const openVote = seatChange ? await prisma.vote.findFirst({ where: { meetingId: mp.meetingId, status: "OPEN" }, select: { id: true } }) : null;
  await audit({
    action: "PARTICIPANT_RIGHT_CHANGED",
    description: handover === true ? "Przekazano głos z miejsca członka zastępcy"
      : handover === false ? "Przywrócono głos z miejsca członkowi"
      : data.deputyForUserId !== undefined ? (data.deputyForUserId ? "Przypisano zastępcę miejsca" : "Usunięto zastępcę miejsca")
      : `Zmieniono uprawnienia uczestnika`,
    meetingId: mp.meetingId, userId: session.user.id,
    metadata: { mpId, changes: parsed.data },
  });

  publishToMeeting(mp.meetingId, { type: "meeting.updated" });
  // Trwające głosowanie zachowuje reprezentanta z chwili otwarcia.
  return NextResponse.json({ ok: true, ...(openVote ? { fromNextVote: true } : {}) });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ mpId: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR")
    return new NextResponse("Unauthorized", { status: 401 });

  const { mpId } = await ctx.params;
  const mp = await prisma.meetingParticipant.findUnique({ where: { id: mpId } });
  if (!mp) return new NextResponse("Not found", { status: 404 });

  const who = await prisma.user.findUnique({ where: { id: mp.userId }, select: { firstName: true, lastName: true } });
  await prisma.meetingParticipant.delete({ where: { id: mpId } });
  await audit({
    action: "PARTICIPANT_REMOVED",
    description: `Usunięto uczestnika z posiedzenia: ${who ? `${who.firstName} ${who.lastName}` : mp.userId}`,
    meetingId: mp.meetingId, userId: session.user.id,
    metadata: { mpId, participantUserId: mp.userId, wasChairperson: mp.isChairperson, hadVotingRight: mp.hasVotingRight },
  });
  publishToMeeting(mp.meetingId, { type: "meeting.updated" });
  return NextResponse.json({ ok: true });
}
