import { myWeightCard } from "@/lib/weightedVotesServer";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { MeetingStatus } from "@prisma/client";

// Wszystkie otwarte głosowania radnego ze WSZYSTKICH jego otwartych posiedzeń.
// Pozwala głosować niezależnie od tego, które posiedzenie jest wybrane na panelu,
// oraz obsłużyć sytuację dwóch (lub więcej) głosowań otwartych naraz.
export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ votes: [] });
  const userId = session.user.id;

  const parts = await prisma.meetingParticipant.findMany({
    where: {
      userId,
      // Reprezentant cudzego miejsca z migawki otwarcia zachowuje kartę do końca tego głosowania (etap 3/8).
      OR: [
        { hasVotingRight: true },
        { meeting: { votes: { some: { status: "OPEN", roster: { some: { userId, seatRole: "ACTING", hasVotingRight: true } } } } } },
      ],
      excludedFromMeeting: false,
      meeting: { status: { in: [MeetingStatus.OPEN, MeetingStatus.IN_PROGRESS, MeetingStatus.PAUSED] } },
    },
    include: {
      attendance: true,
      meeting: {
        include: {
          votes: { where: { status: "OPEN" }, include: { options: { orderBy: { order: "asc" } }, agendaItem: { select: { title: true, number: true, unnumbered: true } } } },
        },
      },
    },
  });

  const appSettings = await prisma.settings.findUnique({ where: { id: "singleton" } });
  // Podwójne zatwierdzenie głosu: globalnie albo z wyboru użytkownika.
  const confirmCast = !!appSettings?.voteConfirmAll || !!(await prisma.user.findUnique({ where: { id: userId }, select: { voteConfirm: true } }))?.voteConfirm;
  const out: Record<string, unknown>[] = [];

  for (const p of parts) {
    for (const open of p.meeting.votes) {
      // Kworum dostępne też niepotwierdzonym; pozostałe tylko obecnym.
      const isPresent = p.attendance?.status === "PRESENT";
      if (open.type !== "QUORUM" && !isPresent) continue;
      // Wyłączony z tego głosowania albo spoza uprawnionych komisji (migawka otwarcia) - bez karty.
      if (p.excludedFromVoteIds.includes(open.id)) continue;
      if (open.orgUnitIds.length > 0 || open.rosterBound) {
        const r = await prisma.voteRoster.findFirst({ where: { voteId: open.id, userId, hasVotingRight: true }, select: { id: true } });
        if (!r) continue;
      }

      let alreadyVoted = false;
      let myChoice: "YES" | "NO" | "ABSTAIN" | null = null;
      let mySelectedOptionIds: string[] = [];
      let myPackageChoices: { optionId: string; choice: "YES" | "NO" | "ABSTAIN" }[] = [];
      let pinAuthorized = false;
      let ownBallot: { splitYes: number | null; splitNo: number | null; splitAbstain: number | null; choice: string | null } | null = null;

      if (open.pinRequired) {
        const pa = await prisma.votePinAuth.findUnique({ where: { voteId_userId: { voteId: open.id, userId } } });
        pinAuthorized = !!pa;
      }
      if (open.visibility === "SECRET") {
        const marker = await prisma.secretBallotMarker.findUnique({ where: { voteId_userId: { voteId: open.id, userId } } });
        if (marker) alreadyVoted = true;
        // Tryb kotarkowy: karta tylko dla osoby, której operator ją właśnie udostępnił,
        // i tylko do chwili przyjęcia głosu. Pozostali widzą ekran oczekiwania (panel sesji).
        if (open.boothMode && (open.boothUserId !== userId || alreadyVoted)) continue;
      } else {
        const ballot = await prisma.ballot.findUnique({ where: { voteId_userId: { voteId: open.id, userId } }, include: { selections: true } });
        if (ballot) {
          alreadyVoted = true;
          ownBallot = ballot;
          myChoice = ballot.choice ?? null;
          mySelectedOptionIds = ballot.selections.map((s) => s.optionId);
          myPackageChoices = ballot.selections.filter((s) => s.choice != null).map((s) => ({ optionId: s.optionId, choice: s.choice as "YES" | "NO" | "ABSTAIN" }));
        }
      }

      out.push({
        meetingId: p.meetingId,
        meetingName: p.meeting.name,
        meetingNumber: p.meeting.number,
        vote: {
          id: open.id, title: open.title, description: open.description, type: open.type, visibility: open.visibility,
          scopeLabel: open.scopeLabel,
          agendaItemTitle: open.agendaItem?.title ?? null,
          agendaItemNumber: open.agendaItem ? (open.agendaItem.unnumbered ? null : open.agendaItem.number) : null,
          majority: open.majority, majorityKind: open.majorityKind, majorityBase: open.majorityBase,
          minSelections: open.minSelections, maxSelections: open.maxSelections, pollMode: open.pollMode,
          options: open.options.map((o) => ({ id: o.id, order: o.order, label: o.label, positionNumber: o.positionNumber, description: o.description })),
          alreadyVoted, myChoice, mySelectedOptionIds, myPackageChoices,
          ...(await myWeightCard(open, userId, ownBallot)),
          pinRequired: open.pinRequired, pinAuthorized, requireAllPositions: open.requireAllPositions,
          voteIsFinal: open.boothMode ? true : open.visibility === "SECRET" ? (open.firstVoteFinal ?? true) : (open.firstVoteFinal ?? !!appSettings?.firstVoteFinalOpen), confirmCast,
        },
      });
    }
  }

  return NextResponse.json({ votes: out });
}
