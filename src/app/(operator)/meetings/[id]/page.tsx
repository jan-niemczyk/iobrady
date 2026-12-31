import { voteFigures } from "@/lib/voteFigures";
import { getFeatures, isEnabled } from "@/lib/features";
import { ensureDisplayToken } from "@/lib/displayAccess";
import { currentSeats } from "@/lib/seatsServer";
import { countsForSeat } from "@/lib/seats";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { configuredOrigin } from "@/lib/http";
import { evaluateQuorum } from "@/lib/quorum";
import { MEETING_STATUS_LABEL, formatDateTime } from "@/lib/labels";
import { MeetingStatus } from "@prisma/client";
import { MeetingPanelClient } from "@/components/operator/MeetingPanelClient";

export const dynamic = "force-dynamic";

export default async function MeetingPanelPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const meeting = await prisma.meeting.findUnique({
    where: { id },
    include: {
      agenda: { orderBy: { order: "asc" }, include: { resolutionDraft: { select: { id: true, number: true } }, opinionsHere: { where: { supersededById: null, supersededAt: null }, select: { id: true } } } },
      participants: {
        include: { user: { include: { group: true } }, attendance: true },
        orderBy: { user: { lastName: "asc" } },
      },
      votes: { orderBy: { openedAt: "desc" }, take: 10, include: { options: { orderBy: { order: "asc" } }, _count: { select: { ballots: true, secretMarkers: true } } } },
      speakerLists: { include: { entries: { include: { user: { include: { group: true } } }, orderBy: { order: "asc" } } } },
      messages: { orderBy: { publishedAt: "desc" }, take: 10 },
      currentAgendaItem: true,
    },
  });

  if (!meeting) notFound();

  const seats = await currentSeats(meeting.participants);
  const eligible = meeting.participants.filter((p) => p.hasVotingRight && countsForSeat(p.userId, seats));
  const presentEligible = eligible.filter((p) => p.attendance?.status === "PRESENT");
  const quorum = evaluateQuorum(meeting, eligible.length, presentEligible.length);

  // Plik serializowany do klienta - zawiera tylko bezpieczne pola
  const initialState = {
    id: meeting.id,
    displayToken: await ensureDisplayToken(meeting.id),
    number: meeting.number,
    name: meeting.name,
    status: meeting.status,
    scheduledAt: meeting.scheduledAt.toISOString(),
    location: meeting.location ?? null,
    publicOrigin: configuredOrigin(),
    isRehearsal: meeting.isRehearsal,
    rehearsalOfId: meeting.rehearsalOfId,
    openedAt: meeting.openedAt?.toISOString() ?? null,
    attendanceMode: meeting.attendanceMode,
    attendanceOpen: meeting.attendanceOpen,
    allowFormalMotionsAnytime: meeting.allowFormalMotionsAnytime,
    autoCloseVotes: meeting.autoCloseVotes,
    activeAttendanceCheckId: meeting.activeAttendanceCheckId,
    attendanceSelfCheckEnabled: meeting.attendanceSelfCheckEnabled,
    currentAgendaItemId: meeting.currentAgendaItemId,
    settings: {
      quorumRule: meeting.quorumRule,
      quorumValue: meeting.quorumValue,
      autoOpenSpeakerList: meeting.autoOpenSpeakerList,
      displaySummaryAfterClose: meeting.displaySummaryAfterClose,
      agendaAutoDisplayMode: meeting.agendaAutoDisplayMode,
      publicEnabled: meeting.publicEnabled,
    },
    display: {
      mode: meeting.displayMode,
      customMessage: meeting.displayCustomMessage,
      messageOnOverlay: meeting.displayMessageOnOverlay,
      pinnedVoteId: meeting.displayPinnedVoteId,
      pinVoteId: meeting.displayPinVoteId,
      breakUntil: meeting.breakUntil?.toISOString() ?? null,
      pinnedAgendaItemId: meeting.displayPinnedAgendaItemId,
      showCastCount: meeting.displayShowCastCount,
      showByName: meeting.displayShowByName,
      showIndividualVotes: meeting.displayShowIndividualVotes,
      candidatePage: meeting.displayCandidatePage,
      candidateSort: meeting.displayCandidateSort,
    },
    agenda: meeting.agenda.map((a) => ({
      id: a.id, order: a.order, number: a.number, title: a.title, status: a.status, manuallyCompleted: a.manuallyCompleted, hasRun: !!a.startedAt,
      isSubItem: a.isSubItem, unnumbered: a.unnumbered, hiddenFromDisplay: a.hiddenFromDisplay,
      description: a.description, presenter: a.presenter, committee: a.committee, speechLimitSec: a.speechLimitSec,
      discussionLeadId: a.discussionLeadId, separateDiscussion: a.separateDiscussion,
      resolutionDraftId: a.resolutionDraftId, draftNumber: a.resolutionDraft?.number ?? null, opinionCount: a.opinionsHere.length,
    })),
    counts: {
      total: meeting.participants.length,
      eligible: eligible.length,
      nonVoting: meeting.participants.length - eligible.length,
      present: meeting.participants.filter((p) => p.attendance?.status === "PRESENT").length,
      presentEligible: presentEligible.length,
    },
    quorum,
    participants: meeting.participants.map((p) => ({
      id: p.id,
      userId: p.userId,
      name: `${p.user.firstName} ${p.user.lastName}`,
      hasVotingRight: p.hasVotingRight,
      isInvitedGuest: p.isInvitedGuest,
      groupName: p.user.group?.name ?? null,
      groupShort: p.user.group?.shortName ?? null,
      groupColor: p.user.group?.color ?? null,
      attendance: p.attendance?.status ?? null,
    })),
    votes: meeting.votes.map((v) => ({
      id: v.id,
      title: v.title,
      description: v.description,
      number: v.number,
      adHoc: v.adHoc, contextLabel: v.contextLabel,
      agendaItemId: v.agendaItemId,
      type: v.type,
      visibility: v.visibility,
      status: v.status,
      pinRequired: v.pinRequired,
      pinCode: v.pinCode,
      firstVoteFinal: v.firstVoteFinal, boothMode: v.boothMode,
      majority: v.majority,
      majorityKind: v.majorityKind,
      majorityBase: v.majorityBase,
      minSelections: v.minSelections,
      maxSelections: v.maxSelections,
      openedAt: v.openedAt?.toISOString() ?? null,
      closedAt: v.closedAt?.toISOString() ?? null,
      resultEligibleCount: v.resultEligibleCount,
      resultPresentCount: v.resultPresentCount,
      resultCastCount: v.resultCastCount,
      liveCastCount: v.visibility === "SECRET" ? v._count.secretMarkers : v._count.ballots,
      resultPassed: v.resultPassed,
      resultQuorumMet: v.resultQuorumMet,
      resultArithmetic: v.resultArithmetic,
      autoCloseAt: v.status === "OPEN" ? v.autoCloseAt?.toISOString() ?? null : null,
      figures: v.status === "CLOSED" ? voteFigures(v) : null,
      resultYes: v.resultYes,
      resultNo: v.resultNo,
      resultAbstain: v.resultAbstain,
      options: v.options.map((o) => ({ id: o.id, order: o.order, label: o.label, resultCount: o.resultCount, positionNumber: o.positionNumber })),
    })),
    messages: meeting.messages.map((m) => ({
      id: m.id, content: m.content, publishedAt: m.publishedAt.toISOString(),
      hidden: !!m.hiddenAt,
    })),
    speakerLists: meeting.speakerLists.map((sl) => ({
      id: sl.id,
      agendaItemId: sl.agendaItemId,
      selfSignupEnabled: sl.selfSignupEnabled,
      allowRegular: sl.allowRegular,
      allowAdVocem: sl.allowAdVocem,
      allowFormalMotion: sl.allowFormalMotion,
      visibleToParticipants: sl.visibleToParticipants,
      defaultTimeLimitSec: sl.defaultTimeLimitSec,
      // przełącznik limitu listy - zapamiętany na całe posiedzenie
      limitEnabled: meeting.speechLimitEnabled,
      entries: sl.entries.map((e) => ({
        id: e.id,
        userId: e.userId,
        userName: e.speakerName ?? (e.user ? `${e.user.firstName} ${e.user.lastName}` : "-"),
        groupShort: e.speakerClubShort ?? e.user?.group?.shortName ?? null,
        isGuest: e.guestId != null,
        order: e.order,
        entryType: e.entryType,
        priority: e.priority,
        status: e.status,
        timeLimitSec: e.timeLimitSec,
        limitEnabled: e.limitEnabled,
        timeAdjustmentSec: e.timeAdjustmentSec,
        startedAt: e.startedAt?.toISOString() ?? null,
        endedAt: e.endedAt?.toISOString() ?? null,
        consumedSec: e.consumedSec,
      })),
    })),
  };

  return <MeetingPanelClient initial={{ ...initialState, features: await getFeatures(), resolutionsEnabled: await isEnabled("resolutions") }} />;
}
