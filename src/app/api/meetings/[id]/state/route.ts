import { readOpenWeights, readResultWeights } from "@/lib/weightedVotes";
import { voteFigures } from "@/lib/voteFigures";
import { irrelevanceView } from "@/lib/irrelevance";
import { resumptionState } from "@/lib/resumption";
import { getFeatures } from "@/lib/features";
import { ensureDisplayToken } from "@/lib/displayAccess";
import { currentSeats } from "@/lib/seatsServer";
import { countsForSeat, isSeatAttached } from "@/lib/seats";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { configuredOrigin } from "@/lib/http";
import { evaluateQuorum } from "@/lib/quorum";
import { voteBases } from "@/lib/voteBases";
import { getOnlineUserIds, getOnlineGlobalIds } from "@/lib/events";
import { NextResponse } from "next/server";
import { sittingsOf } from "@/lib/sittings";
import { listStats } from "@/lib/discussionProfile";
import { seriesElection } from "@/lib/voteSeries";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  // Pełny stan posiedzenia (z danymi wrażliwymi: PIN, nazwiska, wyniki) jest panelem operatora.
  // Radny korzysta z /api/me/session (tylko jego posiedzenie). Blokujemy IDOR i wyciek PIN.
  if (session.user.role !== "OPERATOR") return new NextResponse("Forbidden", { status: 403 });
  const { id } = await ctx.params;

  const meeting = await prisma.meeting.findUnique({
    where: { id },
    include: {
      agenda: { orderBy: { order: "asc" }, include: { resolutionDraft: { select: { id: true, number: true } }, opinionsHere: { where: { supersededById: null, supersededAt: null }, select: { id: true } } } },
      participants: { include: { user: { include: { group: true } }, attendance: true }, orderBy: { user: { lastName: "asc" } } },
      votes: { orderBy: { openedAt: "desc" }, include: { options: { orderBy: { order: "asc" } }, _count: { select: { ballots: true, secretMarkers: true } }, roster: { where: { hasVotingRight: true }, select: { userId: true } }, corrections: { orderBy: { createdAt: "asc" } } } },
      orgUnits: { include: { orgUnit: { select: { id: true, name: true, shortName: true } } } },
      speakerLists: {
        include: {
          entries: {
            include: { user: { include: { group: true } } },
            orderBy: { order: "asc" },
          },
        },
      },
      messages: { orderBy: { publishedAt: "desc" }, take: 10 },
    },
  });
  if (!meeting) return new NextResponse("Not found", { status: 404 });

  // Rozdz. 4: miejsce członka i zastępcy liczy się raz (reprezentant w tej chwili).
  const seats = await currentSeats(meeting.participants);
  const features = await getFeatures();
  const eligible = meeting.participants.filter((p) => p.hasVotingRight && countsForSeat(p.userId, seats));
  const presentEligible = eligible.filter((p) => p.attendance?.status === "PRESENT");
  const quorum = evaluateQuorum(meeting, eligible.length, presentEligible.length);
  const onlineIds = new Set([...getOnlineUserIds(id), ...getOnlineGlobalIds()]);

  // Trwające sprawdzenie obecności - liczba potwierdzonych (z prawem głosu) na żywo, do kafelka "Obecni".
  let checkPresentEligible: number | null = null;
  if (meeting.activeAttendanceCheckId) {
    const chk = await prisma.attendanceCheck.findUnique({
      where: { id: meeting.activeAttendanceCheckId },
      select: { status: true, entries: { select: { userId: true, present: true } } },
    });
    if (chk && chk.status === "OPEN") {
      const eligibleIds = new Set(eligible.map((p) => p.userId));
      checkPresentEligible = chk.entries.filter((e) => e.present && e.userId && eligibleIds.has(e.userId)).length;
    }
  }

  return NextResponse.json({
    id: meeting.id, displayToken: await ensureDisplayToken(meeting.id), number: meeting.number, name: meeting.name, status: meeting.status,
    scheduledAt: meeting.scheduledAt.toISOString(),
    location: meeting.location ?? null,
    sittings: await sittingsOf(meeting.id),
    nameInflected: meeting.nameInflected ?? null,
    locationInflected: meeting.locationInflected ?? null,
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
      discussionProfileId: meeting.discussionProfileId,
    },
    display: {
      mode: meeting.displayMode,
      boardVisible: meeting.displayBoardVisible,
      slideId: meeting.displaySlideId,
      customMessage: meeting.displayCustomMessage,
      messageOnOverlay: meeting.displayMessageOnOverlay,
      messageObsStyle: meeting.displayMessageObsStyle,
      pinnedVoteId: meeting.displayPinnedVoteId,
      pinVoteId: meeting.displayPinVoteId,
      breakUntil: meeting.breakUntil?.toISOString() ?? null,
      pinnedAgendaItemId: meeting.displayPinnedAgendaItemId,
      showCastCount: meeting.displayShowCastCount,
      showByName: meeting.displayShowByName,
      showIndividualVotes: meeting.displayShowIndividualVotes,
      candidatePage: meeting.displayCandidatePage,
      candidateSort: meeting.displayCandidateSort,
      // Plan sali (rozdz. 18.2): dostępny tylko przy włączonym ustawieniu instancji.
      roomPlanAvailable: features.roomPlan && (await prisma.settings.findUnique({ where: { id: "singleton" }, select: { roomPlanEnabled: true } }))?.roomPlanEnabled === true,
      roomPlan: meeting.displayRoomPlan,
      planPrefs: { tiles: meeting.displayPlanTiles, scale: meeting.displayPlanScale, dot: meeting.displayPlanDot, numbers: meeting.displayPlanNumbers, tables: meeting.displayPlanTables },
      roomId: meeting.roomId,
    },
    agenda: meeting.agenda.map(a => ({ id: a.id, order: a.order, number: a.number, title: a.title, status: a.status, manuallyCompleted: a.manuallyCompleted, hasRun: !!a.startedAt, isSubItem: a.isSubItem, unnumbered: a.unnumbered, hiddenFromDisplay: a.hiddenFromDisplay, description: a.description, presenter: a.presenter, proposer: a.proposer, committee: a.committee, withdrawnNote: a.withdrawnNote, speechLimitSec: a.speechLimitSec, discussionLeadId: a.discussionLeadId, separateDiscussion: a.separateDiscussion, resolutionDraftId: a.resolutionDraftId, draftNumber: a.resolutionDraft?.number ?? null, opinionCount: a.opinionsHere.length })),
    counts: {
      total: meeting.participants.length,
      eligible: eligible.length,
      nonVoting: meeting.participants.length - eligible.length,
      present: meeting.participants.filter(p => p.attendance?.status === "PRESENT").length,
      presentEligible: presentEligible.length,
      checkPresentEligible,
      // Etap 3: skład organu (miejsca), ludzie obecni na sali, miejsca reprezentowane, połączone urządzenia.
      seats: meeting.participants.filter((p) => p.hasVotingRight && !isSeatAttached(p) && !p.isInvitedGuest).length,
      presentPeople: meeting.participants.filter((p) => p.attendance?.status === "PRESENT").length,
      representedSeats: presentEligible.length,
      connected: meeting.participants.filter((p) => onlineIds.has(p.userId)).length,
      withSeats: seats.size > 0,
    },
    quorum,
    participants: meeting.participants.map(p => ({
      id: p.id, userId: p.userId,
      name: `${p.user.firstName} ${p.user.lastName}`,
      hasVotingRight: p.hasVotingRight, isInvitedGuest: p.isInvitedGuest,
      groupName: p.user.group?.name ?? null,
      groupShort: p.user.group?.shortName ?? null,
      groupColor: p.user.group?.color ?? null,
      attendance: p.attendance?.status ?? null,
      online: onlineIds.has(p.userId),
      // Miejsce członka i zastępcy: kto teraz reprezentuje (ACTING / REPLACED / IDLE) i druga osoba.
      seat: seats.get(p.userId) ?? null,
      deputyForUserId: p.deputyForUserId,
    })),
    orgUnits: meeting.orgUnits.map((o) => o.orgUnit).sort((a, b) => a.name.localeCompare(b.name, "pl")),
    resolutionsEnabled: features.resolutions,
    // Dostępność modułów i opcji (docs/MODULY.md) - ukrywanie elementów panelu.
    features,
    // Rozdz. 2: skład, obecność i kworum każdej grupy posiedzenia (osoba liczona raz w grupie).
    unitStats: await (async () => {
      if (meeting.orgUnits.length === 0) return [];
      const rows = await prisma.meetingParticipantUnit.findMany({
        where: { participant: { meetingId: id, excludedFromMeeting: false }, orgUnitId: { in: meeting.orgUnits.map((o) => o.orgUnitId) } },
        select: { orgUnitId: true, hasVotingRight: true, participant: { select: { userId: true, hasVotingRight: true, attendance: { select: { status: true } } } } },
      });
      return meeting.orgUnits.map((o) => {
        const members = rows.filter((r) => r.orgUnitId === o.orgUnitId);
        const voting = members.filter((r) => r.hasVotingRight && r.participant.hasVotingRight && countsForSeat(r.participant.userId, seats));
        const present = voting.filter((r) => r.participant.attendance?.status === "PRESENT").length;
        const q = evaluateQuorum(meeting, voting.length, present);
        return { id: o.orgUnitId, name: o.orgUnit.name, members: members.length, voting: voting.length, present, required: q.requiredCount, met: q.met };
      }).sort((a, b) => a.name.localeCompare(b.name, "pl"));
    })(),
    votes: await (async () => {
      // Reasumpcje (etap 5): powiązanie, skuteczne rozstrzygnięcie łańcucha i konflikt - tylko panel operatora.
      const inChain = meeting.votes.filter((v) => v.sourceKind === "RESUMPTION" || meeting.votes.some((x) => x.sourceVoteId === v.id && x.sourceKind === "RESUMPTION"));
      const chains = new Map<string, Awaited<ReturnType<typeof resumptionState>>>();
      for (const v of inChain) if (![...chains.values()].some((c) => c.ids.includes(v.id))) { const st = await resumptionState(prisma, v.id); chains.set(st.rootId, st); }
      const chainOf = (id: string) => [...chains.values()].find((c) => c.ids.includes(id)) ?? null;
      const numberOf = (id: string | null) => meeting.votes.find((x) => x.id === id)?.number ?? null;
      // Bezprzedmiotowość (etap 6): przyczyny z numerami źródeł, konflikty i powiązania - tylko operator.
      const irr = await irrelevanceView(prisma, meeting.id);
      return meeting.votes.map(v => ({
      skippedAt: v.skippedAt?.toISOString() ?? null,
      excludedNames: meeting.participants.filter((p) => p.excludedFromVoteIds.includes(v.id)).map((p) => `${p.user.firstName} ${p.user.lastName}`),
      updatedAt: v.updatedAt.toISOString(),
      irrelevance: {
        manual: v.irrelevantManual,
        causes: (irr.causes.get(v.id) ?? []).map((c) => ({ sourceVoteId: c.sourceVoteId, sourceNumber: c.sourceNumber, sourceTitle: c.sourceTitle, outcome: c.outcome })),
        conflict: irr.conflicts.has(v.id),
        links: irr.links.get(v.id) ?? null,
      },
      sourceVoteId: v.sourceVoteId, sourceKind: v.sourceKind, sourceNumber: numberOf(v.sourceVoteId),
      resumption: (() => {
        const c = chainOf(v.id);
        if (!c) return null;
        return { effective: c.effectiveId === v.id, effectiveNumber: numberOf(c.effectiveId), conflict: c.conflict };
      })(),
      corrections: v.corrections.map((c) => ({ id: c.id, kind: c.kind, before: c.before, after: c.after, userName: c.userName, createdAt: c.createdAt.toISOString() })),
      // Zakres grup (rozdz. 3): komisja, partia jednoczesnych głosowań, uprawnieni z migawki.
      scopeLabel: v.scopeLabel, batchId: v.batchId, orgUnitIds: v.orgUnitIds, scopeJoint: v.scopeJoint,
      seriesId: v.seriesId, seriesPos: v.seriesPos, roundKind: v.roundKind,
      eligibleUserIds: (v.orgUnitIds.length > 0 || v.rosterBound) && v.status !== "READY" && v.status !== "DRAFT" ? v.roster.map((r) => r.userId).filter((x): x is string => !!x) : null,
      // Kworum głosowania z migawki (skład właściwego organu), dla trwających i zakończonych.
      voteQuorum: v.resultFullBodyCount != null || v.resultEligibleCount != null ? (() => {
        // Rozdz. 24: kworum głosowania ważonego od sumy wag (gdy tak ustawiono).
        const ow = v.weighted && v.quorumByWeight ? readOpenWeights(v.openParams) : null;
        if (ow) {
          const full = v.exclusionsReduceBase ? ow.eligible : ow.fullBody, pres = v.exclusionsReduceBase ? ow.present : ow.fullBodyPresent;
          const q = evaluateQuorum(meeting, full, pres);
          return { required: q.requiredCount, present: pres, met: q.met, byWeight: true };
        }
        const b = voteBases(v);
        const q = evaluateQuorum(meeting, b.fullBody, b.present);
        return { required: q.requiredCount, present: b.present, met: q.met };
      })() : null,
      weighted: v.weighted, quorumByWeight: v.quorumByWeight, majorityByWeight: v.majorityByWeight, splitVoting: v.splitVoting,
      resultWeights: v.status === "CLOSED" ? readResultWeights(v.resultWeights) : null,
      id: v.id, title: v.title, description: v.description, createdAt: v.createdAt.toISOString(),
      number: v.number, adHoc: v.adHoc, contextLabel: v.contextLabel, pinRequired: v.pinRequired, pinCode: v.pinCode, firstVoteFinal: v.firstVoteFinal, boothMode: v.boothMode,
      agendaItemId: v.agendaItemId,
      type: v.type, visibility: v.visibility, status: v.status,
      majority: v.majority,
      majorityKind: v.majorityKind,
      majorityBase: v.majorityBase,
      minSelections: v.minSelections, maxSelections: v.maxSelections, pollMode: v.pollMode,
      openedAt: v.openedAt?.toISOString() ?? null,
      closedAt: v.closedAt?.toISOString() ?? null,
      resultEligibleCount: v.resultEligibleCount,
      resultPresentCount: v.resultPresentCount,
      resultCastCount: v.resultCastCount,
      // Liczba oddanych głosów NA ŻYWO (dla trwających): tajne = markery, jawne/kworum = balloty.
      liveCastCount: v.visibility === "SECRET" ? v._count.secretMarkers : v._count.ballots,
      resultPassed: v.resultPassed, resultQuorumMet: v.resultQuorumMet, resultArithmetic: v.resultArithmetic,
      autoCloseAt: v.status === "OPEN" ? v.autoCloseAt?.toISOString() ?? null : null,
      figures: v.status === "CLOSED" ? voteFigures(v) : null,
      resultYes: v.resultYes, resultNo: v.resultNo, resultAbstain: v.resultAbstain,
      requireAllPositions: v.requireAllPositions, exclusionsReduceBase: v.exclusionsReduceBase,
      options: v.options.map(o => ({ id: o.id, order: o.order, label: o.label, description: o.description, resultCount: o.resultCount, positionNumber: o.positionNumber, packageYes: o.resultYes, packageNo: o.resultNo, packageAbstain: o.resultAbstain })),
    }));
    })(),
    messages: meeting.messages.map(m => ({
      id: m.id, content: m.content, publishedAt: m.publishedAt.toISOString(),
      hidden: !!m.hiddenAt,
    })),
    // Serie głosowań i wybory (rozdz. 15): kolejność, stan wyborów i propozycja kolejnej tury.
    voteSeries: await Promise.all((await prisma.voteSeries.findMany({ where: { meetingId: meeting.id }, orderBy: { createdAt: "asc" } })).map(async (vs) => ({
      id: vs.id, title: vs.title, kind: vs.kind, seats: vs.seats, description: vs.description, state: vs.state, reorderUnlocked: vs.reorderUnlocked, focusVoteId: vs.focusVoteId,
      startedAt: vs.startedAt?.toISOString() ?? null, pausedAt: vs.pausedAt?.toISOString() ?? null, finishedAt: vs.finishedAt?.toISOString() ?? null, advanceRule: vs.advanceRule, advanceTop: vs.advanceTop, withdrawn: vs.withdrawn,
      election: vs.kind === "ELECTION" ? await seriesElection(prisma, vs.id) : null,
    }))),
    speakerLists: await Promise.all(meeting.speakerLists.map(async (sl) => ({
      id: sl.id,
      // Profil dyskusji (rozdz. 9): wykorzystany i pozostały czas, liczba wystąpień.
      stats: await listStats(prisma, sl),
      agendaItemId: sl.agendaItemId,
      jointLeadId: sl.jointLeadId,
      kind: sl.kind, voteId: sl.voteId, questionsOpen: sl.questionsOpen,
      selfSignupEnabled: sl.selfSignupEnabled,
      allowRegular: sl.allowRegular,
      allowAdVocem: sl.allowAdVocem,
      allowFormalMotion: sl.allowFormalMotion,
      visibleToParticipants: sl.visibleToParticipants,
      defaultTimeLimitSec: sl.defaultTimeLimitSec,
      // przełącznik limitu listy - zapamiętany na całe posiedzenie
      limitEnabled: meeting.speechLimitEnabled,
      entries: sl.entries.map(e => ({
        id: e.id,
        userId: e.userId,
        userName: e.speakerName ?? (e.user ? `${e.user.firstName} ${e.user.lastName}` : "-"),
        groupShort: e.speakerClubShort ?? e.user?.group?.shortName ?? null,
        speakerRole: e.speakerRole ?? null,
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
        ordinal: e.ordinal,
        limitWarning: e.limitWarning,
      })),
    }))),
  });
}
