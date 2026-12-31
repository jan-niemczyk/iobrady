import { getFeatures } from "@/lib/features";
import { prisma } from "@/lib/db";
import { currentSeats } from "@/lib/seatsServer";

/** Dane edytora składu posiedzenia (strona uczestników posiedzenia i planer w panelu). */
export async function loadMeetingParticipantsData(meetingId: string) {
  const [meeting, allUsers, orgUnits] = await Promise.all([
    prisma.meeting.findUnique({
      where: { id: meetingId },
      include: {
        orgUnits: { select: { orgUnitId: true } },
        participants: { include: { attendance: true, user: { include: { group: true } } }, orderBy: { user: { lastName: "asc" } } },
        agenda: { where: { hiddenFromDisplay: false }, orderBy: { order: "asc" } },
      },
    }),
    prisma.user.findMany({
      where: { role: "PARTICIPANT", active: true },
      include: { group: true },
      orderBy: { lastName: "asc" },
    }),
    prisma.orgUnit.findMany({
      where: { active: true },
      orderBy: { name: "asc" },
      include: { _count: { select: { members: true } } },
    }),
  ]);
  if (!meeting) return null;
  const assignedUserIds = new Set(meeting.participants.map((p) => p.userId));
  const seats = await currentSeats(meeting.participants);
  const f = await getFeatures();
  return {
    features: { deputies: f.deputies, jointCommittees: f.jointCommittees, weightedVotes: f.weightedVotes },
    meetingId: meeting.id,
    meetingName: meeting.name,
    meetingNumber: meeting.number,
    assigned: meeting.participants.map((p) => ({
      id: p.id, userId: p.userId,
      name: `${p.user.firstName} ${p.user.lastName}`,
      groupShort: p.user.group?.shortName ?? null,
      groupColor: p.user.group?.color ?? null,
      hasVotingRight: p.hasVotingRight,
      hasPriorityRight: p.hasPriorityRight,
      voteWeight: p.voteWeight,
      priorityAgendaItemId: p.priorityAgendaItemId,
      priorityAgendaItemIds: (p as { priorityAgendaItemIds?: string[] }).priorityAgendaItemIds ?? [],
      excludedFromMeeting: p.excludedFromMeeting,
      isInvitedGuest: p.isInvitedGuest,
      isChairperson: p.isChairperson,
      canUseMiniDisplay: (p as { canUseMiniDisplay?: boolean }).canUseMiniDisplay ?? false,
      deputyForUserId: p.deputyForUserId,
      seatHandover: !!p.deputyForUserId && meeting.participants.some((m) => m.userId === p.deputyForUserId && m.seatActiveUserId === p.userId),
      proxySeatUserId: p.proxySeatUserId,
      seatRole: seats.get(p.userId)?.role ?? null,
    })),
    agenda: meeting.agenda.map((a) => ({ id: a.id, number: a.number, title: a.title })),
    meetingStatus: meeting.status,
    orgUnits: orgUnits.map((t) => ({ id: t.id, name: t.name, memberCount: t._count.members, linked: meeting.orgUnits.some((o) => o.orgUnitId === t.id) })),
    available: allUsers
      .filter((u) => !assignedUserIds.has(u.id))
      .map((u) => ({
        id: u.id,
        name: `${u.firstName} ${u.lastName}`,
        email: u.email,
        groupShort: u.group?.shortName ?? null,
        groupColor: u.group?.color ?? null,
      })),
  };
}

export type MeetingParticipantsData = NonNullable<Awaited<ReturnType<typeof loadMeetingParticipantsData>>>;
