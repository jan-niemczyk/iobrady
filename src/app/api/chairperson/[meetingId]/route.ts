import { readResultWeights } from "@/lib/weightedVotes";
import { auth } from "@/lib/auth";
import { currentSeats } from "@/lib/seatsServer";
import { countsForSeat } from "@/lib/seats";
import { canManageMeeting } from "@/lib/canManage";
import { prisma } from "@/lib/db";
import { evaluateQuorum } from "@/lib/quorum";
import { comparePl } from "@/lib/sortPl";
import { listMatches } from "@/lib/jointDiscussion";
import { NextResponse } from "next/server";
import { getFeatures } from "@/lib/features";
import { irrelevanceView } from "@/lib/irrelevance";

export const dynamic = "force-dynamic";

/**
 * Endpoint danych dla widoku przewodniczącego (`/chairperson/[meetingId]`).
 * Dostęp: OPERATOR oraz uczestnik oznaczony jako przewodniczący TEGO posiedzenia (isChairperson).
 *
 * Widok read-only - pokazuje stan posiedzenia w czytelnej formie:
 *  - aktualny punkt + kolejne punkty agendy,
 *  - listę mówców z licznikiem aktualnego wystąpienia,
 *  - aktywne i ostatnie głosowania (wraz z wynikami w czasie rzeczywistym),
 *  - kworum i obecność,
 *  - komunikaty operatora.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ meetingId: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { meetingId } = await ctx.params;
  if (!(await canManageMeeting(session, meetingId)))
    return new NextResponse("Forbidden", { status: 403 });

  const m = await prisma.meeting.findUnique({
    where: { id: meetingId },
    include: {
      agenda: { orderBy: { order: "asc" } },
      participants: { include: { user: { include: { group: true } }, attendance: true } },
      votes: {
        orderBy: { openedAt: "desc" },
        take: 10,
        include: {
          options: { orderBy: { order: "asc" } },
          ballots: { select: { userId: true, choice: true, selections: { select: { optionId: true } } } },
        },
      },
      speakerLists: {
        include: {
          entries: {
            include: { user: { include: { group: true } } },
            orderBy: { order: "asc" },
          },
          agendaItem: true,
        },
      },
      messages: { where: { hiddenAt: null }, orderBy: { publishedAt: "desc" }, take: 5 },
      currentAgendaItem: true,
      clubClocks: true,
    },
  });
  if (!m) return new NextResponse("Not found", { status: 404 });

  const settings = await prisma.settings.findUnique({ where: { id: "singleton" } });

  const seats = await currentSeats(m.participants);
  const eligible = m.participants.filter((p) => p.hasVotingRight && countsForSeat(p.userId, seats));
  const presentEligible = eligible.filter((p) => p.attendance?.status === "PRESENT");
  const nameByUserId = new Map(m.participants.map((p) => [p.userId, `${p.user.lastName} ${p.user.firstName}`]));
  const nameOf = (uid: string | null) => (uid ? nameByUserId.get(uid) ?? null : null);
  const quorum = evaluateQuorum(m, eligible.length, presentEligible.length);

  // Reasumpcja (etap 5): numer głosowania źródłowego na ekranie przewodniczącego.
  const srcIds = [...new Set(m.votes.map((v) => v.sourceKind === "RESUMPTION" ? v.sourceVoteId : null).filter((x): x is string => !!x))];
  const srcNumbers = new Map((srcIds.length ? await prisma.vote.findMany({ where: { id: { in: srcIds } }, select: { id: true, number: true } }) : []).map((x) => [x.id, x.number]));
  const resumptionOf = (v: { sourceKind: string | null; sourceVoteId: string | null }) => (v.sourceKind === "RESUMPTION" && v.sourceVoteId ? srcNumbers.get(v.sourceVoteId) ?? null : null);
  const activeVote = m.votes.find((v) => v.status === "OPEN") ?? null;
  const lastClosedVote = m.votes.find((v) => v.status === "CLOSED") ?? null;

  // Lista mówców dla aktualnego punktu
  // Dyskusja łączna: lista mówców punktu prowadzącego.
  const curItem = m.currentAgendaItemId ? await prisma.agendaItem.findUnique({ where: { id: m.currentAgendaItemId }, select: { id: true, discussionLeadId: true, separateDiscussion: true } }) : null;
  const activeSpeakerList = curItem
    ? m.speakerLists.find((sl) => listMatches(sl, curItem))
    : null;

  // Wszystkie głosowania przypisane do aktualnego punktu
  const votesForCurrentItem = m.currentAgendaItemId
    ? m.votes.filter((v) => (v as { agendaItemId: string | null }).agendaItemId === m.currentAgendaItemId)
    : [];

  // Payload aktywnego głosowania (z listą niegłosujących) - budowany async przed odpowiedzią
  let activeVotePayload: {
    id: string; number: number | null; title: string; type: string; visibility: string;
    eligibleCount: number; presentCount: number;
    liveYes: number | null; liveNo: number | null; liveAbstain: number | null;
    liveCastCount: number; liveOptions: { label: string; count: number }[];
    notVoted: { name: string; groupShort: string | null }[];
  } | null = null;

  if (activeVote) {
    const yes = activeVote.ballots.filter((b) => b.choice === "YES").length;
    const no = activeVote.ballots.filter((b) => b.choice === "NO").length;
    const abstain = activeVote.ballots.filter((b) => b.choice === "ABSTAIN").length;
    const isSecret = activeVote.visibility === "SECRET";
    const markerCount = isSecret
      ? await prisma.secretBallotMarker.count({ where: { voteId: activeVote.id } })
      : 0;
    const cast = isSecret ? markerCount : activeVote.ballots.length;
    const perOption = activeVote.options.map((o) => ({
      label: o.label,
      count: activeVote.ballots.reduce((acc, b) =>
        acc + b.selections.filter((s) => s.optionId === o.id).length, 0),
    }));

    const eligiblePresent = await prisma.meetingParticipant.findMany({
      where: {
        meetingId: m.id,
        hasVotingRight: true,
        excludedFromMeeting: false,
        NOT: { excludedFromVoteIds: { has: activeVote.id } },
        attendance: { status: "PRESENT" },
      },
      include: { user: { include: { group: true } } },
    });
    let votedUserIds: Set<string>;
    if (isSecret) {
      const markers = await prisma.secretBallotMarker.findMany({
        where: { voteId: activeVote.id }, select: { userId: true },
      });
      votedUserIds = new Set(markers.map((mk) => mk.userId));
    } else {
      votedUserIds = new Set(activeVote.ballots.map((b) => b.userId).filter(Boolean) as string[]);
    }
    const notVoted = eligiblePresent
      .filter((p) => !votedUserIds.has(p.userId))
      .map((p) => ({
        name: `${p.user.lastName} ${p.user.firstName}`,
        groupShort: p.user.group?.shortName ?? null,
      }))
      .sort((a, b) => comparePl(a.name, b.name));

    activeVotePayload = {
      id: activeVote.id,
      number: activeVote.number,
      title: activeVote.title,
      type: activeVote.type,
      visibility: activeVote.visibility,
      eligibleCount: activeVote.resultEligibleCount ?? 0,
      presentCount: activeVote.resultPresentCount ?? 0,
      liveYes: activeVote.visibility === "OPEN" ? yes : null,
      liveNo: activeVote.visibility === "OPEN" ? no : null,
      liveAbstain: activeVote.visibility === "OPEN" ? abstain : null,
      liveCastCount: cast,
      liveOptions: activeVote.visibility === "OPEN" ? perOption : [],
      notVoted,
    };
  }

  // Kolejka wniosków formalnych (osobna lista na poziomie posiedzenia).
  const formalQueue = m.speakerLists.find((sl) => sl.kind === "FORMAL_MOTIONS");
  const formalMotions = formalQueue
    ? formalQueue.entries
        .filter((e) => e.status === "WAITING" || e.status === "SPEAKING")
        .map((e) => ({
          id: e.id,
          userName: e.speakerName ?? (e.user ? `${e.user.firstName} ${e.user.lastName}` : "-"),
          groupShort: e.speakerClubShort ?? e.user?.group?.shortName ?? null,
          status: e.status,
          startedAt: e.startedAt?.toISOString() ?? null,
          timeLimitSec: e.timeLimitSec,
          timeAdjustmentSec: e.timeAdjustmentSec ?? 0,
        }))
    : [];

  // Indeks bieżącego punktu (np. 5 / 12).
  const orderedAgenda = m.agenda.filter((a) => !a.hiddenFromDisplay);
  const currentIdx = m.currentAgendaItemId
    ? orderedAgenda.findIndex((a) => a.id === m.currentAgendaItemId)
    : -1;

  // Licznik netto dyskusji (na żywo: elapsed + czas trwającej wypowiedzi).
  const runningExtra = m.discussionRunningSince
    ? Math.floor((Date.now() - m.discussionRunningSince.getTime()) / 1000)
    : 0;
  const discussionClock = m.discussionClockEnabled
    ? {
        mode: m.discussionClockMode,
        scope: m.discussionClockScope,
        budgetSec: m.discussionBudgetSec,
        elapsedSec: m.discussionElapsedSec + runningExtra,
        running: m.discussionRunningSince != null,
      }
    : null;

  const isBreak = m.displayMode === "BREAK" || m.status === "PAUSED";

  // Blok głosowań (etap 7): przebieg prowadzonego (albo wstrzymanego) bloku z treścią, organem,
  // większością, kworum, skutkami i wynikiem. Bez wskazania operatora (jego wybór jest prywatny).
  const features = await getFeatures();
  const KIND: Record<string, string> = { SIMPLE: "zwykła", ABSOLUTE: "bezwzględna", QUALIFIED_TWO_THIRDS: "kwalifikowana 2/3", QUALIFIED_THREE_FIFTHS: "kwalifikowana 3/5" };
  const blockRow = features.voteBlocks
    ? (await prisma.voteSeries.findMany({ where: { meetingId, kind: "SERIES", state: { in: ["ACTIVE", "PAUSED"] } }, orderBy: { createdAt: "asc" }, select: { id: true, title: true, state: true } }))
        .sort((a, b) => (a.state === "ACTIVE" ? 0 : 1) - (b.state === "ACTIVE" ? 0 : 1))[0] ?? null
    : null;
  const block = blockRow ? await (async () => {
    const bv = await prisma.vote.findMany({
      where: { seriesId: blockRow.id }, orderBy: [{ seriesPos: "asc" }, { createdAt: "asc" }],
      select: { id: true, title: true, number: true, status: true, type: true, visibility: true, description: true, skippedAt: true, majorityKind: true, scopeLabel: true, agendaItemId: true,
        resultYes: true, resultNo: true, resultAbstain: true, resultCastCount: true, resultPassed: true, pollMode: true, options: { orderBy: { order: "asc" }, select: { label: true } } },
    });
    const irr = await irrelevanceView(prisma, meetingId);
    const item = (id: string | null) => m.agenda.find((a) => a.id === id) ?? null;
    return {
      title: blockRow.title, state: blockRow.state,
      remaining: bv.filter((v) => v.status === "READY").length, total: bv.length,
      items: bv.map((v, i) => {
        const a = item(v.agendaItemId);
        const links = irr.links.get(v.id) ?? null;
        return {
          id: v.id, pos: i + 1, number: v.number, title: v.title, status: v.status, skipped: !!v.skippedAt, description: v.description,
          item: a ? (a.unnumbered || !a.number ? a.title : `${a.number}. ${a.title}`) : null,
          scope: v.scopeLabel, secret: v.visibility === "SECRET", type: v.type,
          majority: v.type === "STANDARD" && !v.pollMode ? KIND[v.majorityKind] ?? v.majorityKind : null,
          options: v.options.map((o) => o.label),
          effects: links ? { adopted: links.adopted.length, rejected: links.rejected.length } : null,
          causes: (irr.causes.get(v.id) ?? []).map((c) => c.sourceNumber),
          result: v.status === "CLOSED" ? { yes: v.resultYes ?? 0, no: v.resultNo ?? 0, abstain: v.resultAbstain ?? 0, cast: v.resultCastCount ?? 0, passed: v.resultPassed } : null,
        };
      }),
    };
  })() : null;

  // Pytania przed głosowaniem (opcja): otwarte zapisy i kolejka; przewodniczący może je otwierać i zamykać.
  const qLists = features.preVoteQuestions ? m.speakerLists.filter((sl) => sl.kind === "QUESTIONS") : [];
  const qList = qLists.find((l) => l.questionsOpen) ?? qLists.find((l) => l.entries.some((e) => e.status === "WAITING" || e.status === "SPEAKING")) ?? null;
  const qVote = qList?.voteId ? await prisma.vote.findUnique({ where: { id: qList.voteId }, select: { id: true, title: true } }) : null;
  const qCandidates = features.preVoteQuestions && m.currentAgendaItemId
    ? await prisma.vote.findMany({ where: { meetingId, agendaItemId: m.currentAgendaItemId, status: "READY", OR: [{ seriesId: null }, { series: { kind: { not: "SERIES" } } }] }, orderBy: { createdAt: "asc" }, select: { id: true, title: true } })
    : [];
  const questions = features.preVoteQuestions ? {
    enabled: true,
    candidates: qCandidates,
    active: qList && qVote ? {
      voteId: qVote.id, voteTitle: qVote.title, open: qList.questionsOpen,
      entries: qList.entries.filter((e) => e.status === "WAITING" || e.status === "SPEAKING").map((e) => ({
        id: e.id, userName: e.speakerName ?? (e.user ? `${e.user.firstName} ${e.user.lastName}` : "-"), status: e.status,
        startedAt: e.startedAt?.toISOString() ?? null, timeLimitSec: e.timeLimitSec, timeAdjustmentSec: e.timeAdjustmentSec ?? 0,
      })),
    } : null,
  } : null;

  return NextResponse.json({
    organization: {
      name: settings?.organizationName ?? null,
      logoUrl: settings?.presentationLogoUrl ?? null,
    },
    formalMotions,
    formalMotionsEnabled: m.allowFormalMotionsAnytime,
    block,
    questions,
    discussionClock,
    isBreak,
    breakUntil: m.breakUntil?.toISOString() ?? null,
    breakMessage: m.displayCustomMessage && isBreak ? m.displayCustomMessage : null,
    agendaProgress: { current: currentIdx >= 0 ? currentIdx + 1 : null, total: orderedAgenda.length },
    meeting: {
      id: m.id,
      number: m.number,
      name: m.name,
      status: m.status,
      scheduledAt: m.scheduledAt.toISOString(),
    },
    counts: {
      eligible: eligible.length,
      present: presentEligible.length,
      absent: eligible.length - presentEligible.length,
    },
    quorum: {
      met: quorum.met,
      need: quorum.requiredCount,
    },
    currentItem: m.currentAgendaItem
      ? { number: m.currentAgendaItem.number, title: m.currentAgendaItem.title, status: m.currentAgendaItem.status, unnumbered: m.currentAgendaItem.unnumbered }
      : null,
    upcomingItems: m.agenda
      .filter((a) => a.status === "PENDING" || a.status === "PAUSED")
      .slice(0, 6)
      .map((a) => ({ id: a.id, number: a.number, title: a.title, status: a.status, unnumbered: a.unnumbered })),
    speakerList: activeSpeakerList
      ? {
          entries: activeSpeakerList.entries.map((e) => ({
            id: e.id,
            userName: e.speakerName ?? (e.user ? `${e.user.firstName} ${e.user.lastName}` : "-"),
            groupShort: e.speakerClubShort ?? e.user?.group?.shortName ?? null,
            functionTitle: e.speakerRole ?? e.user?.functionTitle ?? null,
            isGuest: e.guestId != null,
            entryType: e.entryType,
            priority: e.priority,
            status: e.status,
            startedAt: e.startedAt?.toISOString() ?? null,
            timeLimitSec: e.timeLimitSec,
            timeAdjustmentSec: e.timeAdjustmentSec,
          })),
        }
      : null,
    activeVote: activeVotePayload,
    lastClosedVote: lastClosedVote
      ? {
          id: lastClosedVote.id,
          number: lastClosedVote.number,
          title: lastClosedVote.title,
          type: lastClosedVote.type,
          visibility: lastClosedVote.visibility,
          resultYes: lastClosedVote.resultYes ?? 0,
          resultNo: lastClosedVote.resultNo ?? 0,
          resultAbstain: lastClosedVote.resultAbstain ?? 0,
          resultCastCount: lastClosedVote.resultCastCount ?? 0,
          resultPassed: lastClosedVote.resultPassed,
          resultQuorumMet: lastClosedVote.resultQuorumMet,
          // Rozdz. 24: sumy wag głosowania ważonego.
          weights: lastClosedVote.weighted && lastClosedVote.type === "STANDARD" ? readResultWeights(lastClosedVote.resultWeights) : null,
          resumptionOf: resumptionOf(lastClosedVote),
          closedAt: lastClosedVote.closedAt?.toISOString() ?? null,
          options: lastClosedVote.options.map((o) => ({
            label: o.label, count: o.resultCount ?? 0,
            positionNumber: o.positionNumber ?? null,
            yes: o.resultYes ?? 0, no: o.resultNo ?? 0, abstain: o.resultAbstain ?? 0,
          })),
          named: lastClosedVote.visibility === "OPEN" ? {
            yes: lastClosedVote.ballots.filter((b) => b.choice === "YES").map((b) => nameOf(b.userId)).filter(Boolean).sort((a, b) => comparePl(a!, b!)),
            no: lastClosedVote.ballots.filter((b) => b.choice === "NO").map((b) => nameOf(b.userId)).filter(Boolean).sort((a, b) => comparePl(a!, b!)),
            abstain: lastClosedVote.ballots.filter((b) => b.choice === "ABSTAIN").map((b) => nameOf(b.userId)).filter(Boolean).sort((a, b) => comparePl(a!, b!)),
          } : null,
        }
      : null,
    votesForCurrentItem: votesForCurrentItem.map((v) => {
      // dla OPEN liczymy ballots na żywo; dla CLOSED bierzemy snapshot
      const yes = v.status === "OPEN" ? v.ballots.filter((b) => b.choice === "YES").length : (v.resultYes ?? 0);
      const no = v.status === "OPEN" ? v.ballots.filter((b) => b.choice === "NO").length : (v.resultNo ?? 0);
      const abstain = v.status === "OPEN" ? v.ballots.filter((b) => b.choice === "ABSTAIN").length : (v.resultAbstain ?? 0);
      const cast = v.status === "OPEN" ? v.ballots.length : (v.resultCastCount ?? 0);
      return {
        id: v.id,
        number: v.number,
        title: v.title,
        status: v.status,
        type: v.type,
        visibility: v.visibility,
        resultYes: yes,
        resultNo: no,
        resultAbstain: abstain,
        resultCastCount: cast,
        resultPassed: v.resultPassed,
        resumptionOf: resumptionOf(v),
      };
    }),
    messages: m.messages.map((msg) => ({ id: msg.id, content: msg.content, publishedAt: msg.publishedAt.toISOString() })),
  });
}
