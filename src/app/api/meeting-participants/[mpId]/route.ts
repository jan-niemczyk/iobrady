import { isEnabled } from "@/lib/features";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { audit } from "@/lib/audit";
import { NextResponse } from "next/server";
import { z } from "zod";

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

  // Przypisanie zastępcy i przekazanie głosu - moduł „deputies” (usunięcie przypisania zawsze).
  if (((data.deputyForUserId ?? null) !== null || data.seatHandover === true) && !(await isEnabled("deputies"))) return NextResponse.json({ error: "Funkcja „Zastępstwa i upoważnienia” jest wyłączona." }, { status: 403 });

  // Miejsce członka i zastępcy: jedna para na miejsce, bez łańcuchów; gość nie zastępuje.
  if (data.deputyForUserId !== undefined && data.deputyForUserId !== null) {
    const target = data.deputyForUserId;
    if (target === mp.userId) return NextResponse.json({ error: "Osoba nie może zastępować samej siebie." }, { status: 400 });
    const [member, otherDeputy, mineDeputy] = await Promise.all([
      prisma.meetingParticipant.findUnique({ where: { meetingId_userId: { meetingId: mp.meetingId, userId: target } }, select: { deputyForUserId: true, isInvitedGuest: true } }),
      prisma.meetingParticipant.findFirst({ where: { meetingId: mp.meetingId, deputyForUserId: target, NOT: { id: mpId } }, select: { id: true } }),
      prisma.meetingParticipant.findFirst({ where: { meetingId: mp.meetingId, deputyForUserId: mp.userId }, select: { id: true } }),
    ]);
    if (!member || member.isInvitedGuest) return NextResponse.json({ error: "Zastępować można członka tego posiedzenia." }, { status: 400 });
    if (member.deputyForUserId) return NextResponse.json({ error: "Wskazana osoba sama jest zastępcą." }, { status: 409 });
    if (otherDeputy) return NextResponse.json({ error: "To miejsce ma już zastępcę." }, { status: 409 });
    if (mineDeputy) return NextResponse.json({ error: "Ta osoba ma własnego zastępcę." }, { status: 409 });
    if (mp.isInvitedGuest) return NextResponse.json({ error: "Gość nie może być zastępcą." }, { status: 400 });
  }
  if (data.deputyForUserId === null) data.seatHandover = false;
  if (data.seatHandover === true) {
    const deputyFor = data.deputyForUserId !== undefined ? data.deputyForUserId : mp.deputyForUserId;
    if (!deputyFor) return NextResponse.json({ error: "Ta osoba nie jest zastępcą." }, { status: 400 });
    const hasRight = data.hasVotingRight ?? mp.hasVotingRight;
    const excluded = data.excludedFromMeeting ?? mp.excludedFromMeeting;
    if (!hasRight || excluded) return NextResponse.json({ error: "Zastępca bez prawa głosu w tym posiedzeniu nie może przejąć głosu." }, { status: 409 });
  }

  await prisma.meetingParticipant.update({ where: { id: mpId }, data });

  const seatChange = data.deputyForUserId !== undefined || data.seatHandover !== undefined;
  const openVote = seatChange ? await prisma.vote.findFirst({ where: { meetingId: mp.meetingId, status: "OPEN" }, select: { id: true } }) : null;
  await audit({
    action: "PARTICIPANT_RIGHT_CHANGED",
    description: data.seatHandover === true ? "Przekazano głos z miejsca członka zastępcy"
      : data.seatHandover === false && mp.seatHandover ? "Przywrócono głos z miejsca członkowi"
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
