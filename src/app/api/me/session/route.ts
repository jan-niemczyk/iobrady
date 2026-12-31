import { myWeightCard } from "@/lib/weightedVotesServer";
import { auth } from "@/lib/auth";
import { decisionFor, optionDecisionFor } from "@/lib/resultAudience";
import { prisma } from "@/lib/db";
import { groupOfItem, jointGroups } from "@/lib/jointDiscussion";
import { NextResponse } from "next/server";
import { MeetingStatus } from "@prisma/client";
import { meetingNameWithDate } from "@/lib/meetingName";
import { isEnabled } from "@/lib/features";

export async function GET(req: Request) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });

  const url = new URL(req.url);
  const preferredMeetingId = url.searchParams.get("m");

  const active = await prisma.meetingParticipant.findFirst({
    where: {
      userId: session.user.id,
      excludedFromMeeting: false,
      // Jeśli podano wybrane posiedzenie (?m=) i jest otwarte - trzymaj się go, nie przeskakuj na pierwsze.
      ...(preferredMeetingId ? { meetingId: preferredMeetingId } : {}),
      meeting: { status: { in: [MeetingStatus.OPEN, MeetingStatus.IN_PROGRESS, MeetingStatus.PAUSED] } },
    },
    include: {
      meeting: {
        include: {
          currentAgendaItem: {
            include: {
              speakerList: {
                include: {
                  entries: {
                    include: { user: true },
                    orderBy: { order: "asc" },
                  },
                },
              },
            },
          },
          votes: { where: { status: "OPEN" }, take: 1, include: { options: { orderBy: { order: "asc" } }, agendaItem: true } },
        },
      },
      attendance: true,
      user: true,
    },
  });

  if (!active) return NextResponse.json({ activeVote: null, attendance: null });

  const appSettings = await prisma.settings.findUnique({ where: { id: "singleton" } });
  // Podwójne zatwierdzenie głosu: globalnie albo z wyboru użytkownika.
  const confirmCast = !!appSettings?.voteConfirmAll || !!(await prisma.user.findUnique({ where: { id: session.user.id }, select: { voteConfirm: true } }))?.voteConfirm;

  // Dyskusja łączna: bieżący punkt korzysta z listy mówców punktu prowadzącego, a materiały
  // obejmują wszystkie punkty grupy (rozdz. 8).
  const cur = active.meeting.currentAgendaItem;
  const joint = cur && !cur.separateDiscussion ? groupOfItem(await jointGroups(prisma, active.meetingId), cur.id) : null;
  if (cur && cur.discussionLeadId && !cur.separateDiscussion) {
    cur.speakerList = await prisma.speakerList.findUnique({
      where: { jointLeadId: cur.discussionLeadId },
      include: { entries: { include: { user: true }, orderBy: { order: "asc" } } },
    });
  }

  // czy bieżący użytkownik już oddał głos w aktywnym głosowaniu
  const open = active.meeting.votes[0] ?? null;
  let alreadyVoted = false;
  let myChoice: "YES" | "NO" | "ABSTAIN" | null = null;
  let mySelectedOptionIds: string[] = [];
  let myPackageChoices: { optionId: string; choice: "YES" | "NO" | "ABSTAIN" }[] = [];
  let ownBallot: { splitYes: number | null; splitNo: number | null; splitAbstain: number | null; choice: string | null } | null = null;
  let pinAuthorized = false;
  // Tryb kotarkowy: stan udziału radnego (bez treści głosu). Karta (activeVote) trafia do
  // telefonu wyłącznie, gdy operator udostępnił ją tej osobie, a głos nie został jeszcze przyjęty.
  let booth: { voteId: string; title: string; canVote: boolean; granted: boolean; voted: boolean; busy: boolean } | null = null;
  if (open) {
    if (open.pinRequired) {
      const pa = await prisma.votePinAuth.findUnique({
        where: { voteId_userId: { voteId: open.id, userId: session.user.id } },
      });
      pinAuthorized = !!pa;
    }
    if (open.visibility === "SECRET") {
      // Tajne: nie ma ballota z wyborem. Sprawdzamy tylko anonimowy marker (fakt oddania).
      const marker = await prisma.secretBallotMarker.findUnique({
        where: { voteId_userId: { voteId: open.id, userId: session.user.id } },
      });
      if (marker) alreadyVoted = true;
      // myChoice celowo pozostaje null - radny nie widzi co oddał
      if (open.boothMode) {
        booth = {
          voteId: open.id,
          title: open.title,
          canVote: await (async () => {
            const bound = open.orgUnitIds.length > 0 || open.rosterBound;
            const row = bound ? await prisma.voteRoster.findFirst({ where: { voteId: open.id, userId: session.user.id, hasVotingRight: true }, select: { seatRole: true } }) : null;
            return (active.hasVotingRight || row?.seatRole === "ACTING") && !active.excludedFromVoteIds.includes(open.id) && active.attendance?.status === "PRESENT" && (!bound || !!row);
          })(),
          granted: open.boothUserId === session.user.id && !alreadyVoted,
          voted: alreadyVoted,
          busy: !!open.boothUserId,
        };
      }
    } else {
      const ballot = await prisma.ballot.findUnique({
        where: { voteId_userId: { voteId: open.id, userId: session.user.id } },
        include: { selections: true },
      });
      if (ballot) {
        alreadyVoted = true;
        ownBallot = ballot;
        myChoice = ballot.choice ?? null;
        mySelectedOptionIds = ballot.selections.map((s) => s.optionId);
        myPackageChoices = ballot.selections
          .filter((s) => s.choice != null)
          .map((s) => ({ optionId: s.optionId, choice: s.choice as "YES" | "NO" | "ABSTAIN" }));
      }
    }
  }

  // Głosowania komisji: które organy głosują i czy ta osoba ma choć jedną kartę (rozdz. 3).
  const openAll = open
    ? await prisma.vote.findMany({ where: { meetingId: active.meetingId, status: "OPEN" }, select: { id: true, scopeLabel: true, orgUnitIds: true, rosterBound: true }, orderBy: { number: "asc" } })
    : [];
  const openScopes = openAll.map((v) => v.scopeLabel).filter((x): x is string => !!x);
  let canVoteOpen = false;
  for (const v of openAll) {
    if (active.excludedFromVoteIds.includes(v.id) || active.excludedFromMeeting) continue;
    if (v.orgUnitIds.length === 0 && !v.rosterBound) { if (active.hasVotingRight) { canVoteOpen = true; break; } continue; }
    if (await prisma.voteRoster.findFirst({ where: { voteId: v.id, userId: session.user.id, hasVotingRight: true }, select: { id: true } })) { canVoteOpen = true; break; }
  }

  // Komunikaty operatora: tylko skierowane do wszystkich albo do grupy (klubu) tej osoby (IA-04).
  const myGroupId = active.user?.groupId ?? null;
  const messages = await prisma.message.findMany({
    where: {
      meetingId: active.meetingId, hiddenAt: null,
      OR: [{ visibleToAll: true }, ...(myGroupId ? [{ visibleGroupIds: { has: myGroupId } }] : [])],
    },
    orderBy: { publishedAt: "desc" }, take: 5,
  });

  // Załączniki bieżącego punktu - te same zasady co pobieranie (/api/attachments/[id]/download):
  // radny będący uczestnikiem posiedzenia widzi pliki oznaczone jako widoczne dla uczestników.
  const currentItemAttachments = active.meeting.currentAgendaItemId
    ? await prisma.attachment.findMany({
        where: { agendaItemId: { in: joint ? joint.items.map((i) => i.id) : [active.meeting.currentAgendaItemId] }, meetingId: active.meetingId, ...(active.seatRestrictions?.includes("MATERIALS") ? { visibleToPublic: true, meeting: { publicEnabled: true } } : { visibleToParticipants: true }) },
        orderBy: { createdAt: "asc" },
        select: { id: true, fileName: true, mimeType: true, sizeBytes: true },
      })
    : [];

  // ostatnio zamknięte głosowanie - do pokazania wyników po zamknięciu
  const lastClosed = await prisma.vote.findFirst({
    where: { meetingId: active.meetingId, status: "CLOSED" },
    orderBy: { closedAt: "desc" },
    include: { options: { orderBy: { order: "asc" } } },
  });
  let lastMyChoice: "YES" | "NO" | "ABSTAIN" | null = null;
  if (lastClosed) {
    // Tylko dla jawnych - dla tajnych userId jest wyzerowane, więc nie odczytamy
    if (lastClosed.visibility === "OPEN") {
      const b = await prisma.ballot.findUnique({
        where: { voteId_userId: { voteId: lastClosed.id, userId: session.user.id } },
      });
      lastMyChoice = b?.choice ?? null;
    }
  }

  // Aktywne sprawdzenie obecności (migawka) - dla samodzielnego potwierdzania przez radnego.
  let attendanceCheck: { active: boolean; selfEnabled: boolean; myPresent: boolean } | null = null;
  if (active.meeting.activeAttendanceCheckId) {
    const myEntry = await prisma.attendanceCheckEntry.findUnique({
      where: { checkId_userId: { checkId: active.meeting.activeAttendanceCheckId, userId: session.user.id } },
      select: { present: true },
    }).catch(() => null);
    attendanceCheck = {
      active: true,
      selfEnabled: active.meeting.attendanceSelfCheckEnabled,
      myPresent: myEntry?.present ?? false,
    };
  }

  // Kolejka wniosków formalnych (osobna lista FORMAL_MOTIONS) - widoczna dla WSZYSTKICH radnych.
  const formalQueue = await prisma.speakerList.findFirst({
    where: { meetingId: active.meetingId, kind: "FORMAL_MOTIONS" },
    include: { entries: { where: { status: { in: ["WAITING", "SPEAKING"] } }, orderBy: { order: "asc" }, include: { user: true } } },
  });
  const formalMotions = formalQueue
    ? {
        listId: formalQueue.id,
        entries: formalQueue.entries.map((e) => ({
          id: e.id,
          userName: e.speakerName ?? (e.user ? `${e.user.firstName} ${e.user.lastName}` : "-"),
          isMe: e.userId === session.user.id,
          order: e.order,
          status: e.status,
          groupShort: e.speakerClubShort ?? null,
          timeLimitSec: e.timeLimitSec,
          timeAdjustmentSec: e.timeAdjustmentSec,
          startedAt: e.startedAt?.toISOString() ?? null,
        })),
      }
    : null;

  // Pytania przed głosowaniem (opcja): tylko zapis i punkt porządku jako kontekst - bez tytułu
  // i karty planowanego głosowania. Kolejka widoczna, gdy zapisy są otwarte albo uczestnik w niej czeka.
  let questions: { listId: string; open: boolean; context: string | null; myEntryId: string | null; myStatus: string | null } | null = null;
  if (await isEnabled("preVoteQuestions")) {
    const ql = await prisma.speakerList.findMany({
      where: { meetingId: active.meetingId, kind: "QUESTIONS" },
      include: { entries: { where: { userId: session.user.id, status: { in: ["WAITING", "SPEAKING"] } }, select: { id: true, status: true } } },
    });
    const pick = ql.find((l) => l.questionsOpen) ?? ql.find((l) => l.entries.length > 0);
    if (pick) {
      const v = pick.voteId ? await prisma.vote.findUnique({ where: { id: pick.voteId }, select: { agendaItem: { select: { number: true, title: true, unnumbered: true } } } }) : null;
      const a = v?.agendaItem;
      questions = { listId: pick.id, open: pick.questionsOpen, context: a ? (a.unnumbered || !a.number ? a.title : `pkt ${a.number}. ${a.title}`) : null,
        myEntryId: pick.entries[0]?.id ?? null, myStatus: pick.entries[0]?.status ?? null };
    }
  }

  return NextResponse.json({
    participantId: active.id,
    questions,
    meetingId: active.meetingId,
    attendanceCheck,
    formalMotions,
    meetingName: meetingNameWithDate(active.meeting.name, active.meeting.scheduledAt),
    meetingNumber: active.meeting.number,
    hasVotingRight: active.hasVotingRight,
    isChairperson: active.isChairperson && !active.excludedFromMeeting, hasPriorityRight: active.hasPriorityRight,
    canUseMiniDisplay: active.canUseMiniDisplay,
    myFirstName: active.user?.firstName ?? "",
    myLastName: active.user?.lastName ?? "",
    isInvitedGuest: active.isInvitedGuest,
    attendance: active.attendance?.status ?? null,
    attendanceOpen: active.meeting.attendanceOpen,
    currentAgendaItem: active.meeting.currentAgendaItem
      ? {
          number: active.meeting.currentAgendaItem.number, title: active.meeting.currentAgendaItem.title, attachments: currentItemAttachments,
          joint: joint ? { label: joint.label, items: joint.items.map((i) => ({ number: i.unnumbered ? null : i.number, title: i.title })) } : null,
        }
      : null,
    speakerList: active.meeting.currentAgendaItem?.speakerList
      ? {
          id: active.meeting.currentAgendaItem.speakerList.id,
          selfSignupEnabled: active.meeting.currentAgendaItem.speakerList.selfSignupEnabled,
          allowRegular: active.meeting.currentAgendaItem.speakerList.allowRegular,
          allowAdVocem: active.meeting.currentAgendaItem.speakerList.allowAdVocem,
          allowFormalMotion: active.meeting.currentAgendaItem.speakerList.allowFormalMotion,
          visibleToParticipants: active.meeting.currentAgendaItem.speakerList.visibleToParticipants,
          defaultTimeLimitSec: active.meeting.currentAgendaItem.speakerList.defaultTimeLimitSec,
          mySignedUp: active.meeting.currentAgendaItem.speakerList.entries.some(
            (e) => e.userId === session.user.id && (e.status === "WAITING" || e.status === "SPEAKING"),
          ),
          // Lista ukryta dla uczestników (visibleToParticipants=false): tylko własne wpisy (IA-04).
          entries: active.meeting.currentAgendaItem.speakerList.entries
            .filter((e) => active.meeting.currentAgendaItem!.speakerList!.visibleToParticipants || e.userId === session.user.id)
            .map((e) => ({
            id: e.id,
            userName: e.speakerName ?? (e.user ? `${e.user.firstName} ${e.user.lastName}` : "-"),
            isMe: e.userId === session.user.id,
            order: e.order,
            status: e.status,
            entryType: e.entryType,
            timeLimitSec: e.timeLimitSec,
            timeAdjustmentSec: e.timeAdjustmentSec,
            startedAt: e.startedAt?.toISOString() ?? null,
          })),
        }
      : null,
    booth,
    openScopes,
    canVoteOpen,
    activeVote: open && (!booth || booth.granted)
      ? {
          id: open.id,
          title: open.title,
          agendaItemTitle: open.agendaItem?.title ?? null,
          agendaItemNumber: open.agendaItem ? (open.agendaItem.unnumbered ? null : open.agendaItem.number) : null,
          description: open.description,
          type: open.type,
          visibility: open.visibility,
          majority: open.majority,
          majorityKind: open.majorityKind,
          majorityBase: open.majorityBase,
          minSelections: open.minSelections,
          pollMode: open.pollMode,
          maxSelections: open.maxSelections,
          options: open.options.map((o) => ({ id: o.id, order: o.order, label: o.label, positionNumber: o.positionNumber, description: o.description })),
          alreadyVoted,
          myChoice,
          mySelectedOptionIds,
          myPackageChoices,
          ...(await myWeightCard(open, session.user.id, ownBallot)),
          pinRequired: open.pinRequired,
          pinAuthorized,
          requireAllPositions: open.requireAllPositions,
          voteIsFinal: open.boothMode ? true : open.visibility === "SECRET" ? (open.firstVoteFinal ?? true) : (open.firstVoteFinal ?? !!appSettings?.firstVoteFinalOpen), confirmCast,
        }
      : null,
    lastClosedVote: lastClosed
      ? {
          id: lastClosed.id,
          title: lastClosed.title,
          type: lastClosed.type,
          visibility: lastClosed.visibility,
          number: lastClosed.number,
          closedAt: lastClosed.closedAt?.toISOString() ?? null,
          resultYes: lastClosed.resultYes ?? 0,
          resultNo: lastClosed.resultNo ?? 0,
          resultAbstain: lastClosed.resultAbstain ?? 0,
          resultCastCount: lastClosed.resultCastCount ?? 0,
          resultPresentCount: lastClosed.resultPresentCount ?? 0,
          // Widok radnego: bez oceny wniosku (tylko kworum poza zakresem ograniczenia).
          resultPassed: decisionFor(lastClosed, "OTHER"),
          pollMode: lastClosed.pollMode,
          myChoice: lastMyChoice,
          requireAllPositions: lastClosed.requireAllPositions,
          options: lastClosed.options.map((o) => ({
            id: o.id, order: o.order, label: o.label, resultCount: o.resultCount ?? 0,
            positionNumber: o.positionNumber,
            resultYes: o.resultYes ?? o.secretYes ?? 0,
            resultNo: o.resultNo ?? o.secretNo ?? 0,
            resultAbstain: o.resultAbstain ?? o.secretAbstain ?? 0,
          })),
        }
      : null,
    messages: messages.map((m) => ({
      id: m.id, content: m.content, publishedAt: m.publishedAt.toISOString(),
    })),
  });
}
