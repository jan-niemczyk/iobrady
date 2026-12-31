import { voteFeatureError } from "@/lib/voteFeatures";
import { planSnapshotFor } from "@/lib/roomPlanServer";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { audit } from "@/lib/audit";
import { comparePl } from "@/lib/sortPl";
import { Prisma, VoteStatus } from "@prisma/client";
import { lockMeetingRow, VOTING_MEETING_STATUSES } from "@/lib/meetingLock";
import { HttpError, lockVoteRow } from "@/lib/booth";
import { checkVoteScope, hasRightInScope, inScope, scopeLabelOf, votingUnitsInScope } from "@/lib/voteScope";
import { resolveSeats } from "@/lib/seats";
import { seatRules } from "@/lib/seatsServer";

export type OpenVoteResult = { ok: true; number: number | null } | { ok: false; status: number; message: string };

/**
 * Jedyna ścieżka otwarcia głosowania (także "Utwórz i otwórz"): migawka składu i obecności,
 * numer, wyzerowanie liczników - wszystko pod blokadą wiersza posiedzenia (BR-3).
 */
export async function openVoteNow(id: string, userId: string): Promise<OpenVoteResult> {
  const vote = await prisma.vote.findUnique({ where: { id }, include: { meeting: true } });
  if (!vote) return { ok: false, status: 404, message: "Not found" };

  if (vote.status !== VoteStatus.READY && vote.status !== VoteStatus.DRAFT)
    return { ok: false, status: 400, message: `Nie można otworzyć - głosowanie w statusie ${vote.status}` };
  if (!(VOTING_MEETING_STATUSES as readonly string[]).includes(vote.meeting.status))
    return { ok: false, status: 400, message: "Głosowanie można otworzyć tylko w otwartym lub trwającym posiedzeniu (odroczone: po rozpoczęciu kolejnej części)." };

  // Funkcje wyłączone w ustawieniach (np. pakiet skopiowany z innego posiedzenia): bez otwarcia.
  const featureError = await voteFeatureError(vote);
  if (featureError) return { ok: false, status: 403, message: featureError };

  // Kontrola konfiguracji (zakres grup, uprawnieni): błąd blokuje otwarcie (rozdz. 3).
  const check = await checkVoteScope(vote.id);
  const blocking = check?.issues.find((i) => i.level === "error");
  if (blocking) return { ok: false, status: 409, message: blocking.text };
  const scope = vote.orgUnitIds;

  // snapshot uprawnionych i obecnych (w zakresie grup głosowania, jeśli go ustawiono)
  const allParticipants = await prisma.meetingParticipant.findMany({
    where: { meetingId: vote.meetingId },
    include: { attendance: true, user: { include: { group: true } }, units: { select: { orgUnitId: true, hasVotingRight: true } } },
  });
  // Rozdz. 4: miejsca członek-zastępca - reprezentant ustalony teraz, na cały czas głosowania.
  const seats = resolveSeats(allParticipants, await seatRules(vote.meetingId));
  const byUser = new Map(allParticipants.map((p) => [p.userId, p]));
  const nameOf = (userId: string) => { const u = byUser.get(userId)?.user; return u ? `${u.firstName} ${u.lastName}` : null; };
  type P = (typeof allParticipants)[number];
  // Prawo głosu przed wyłączeniami: zastępca głosuje z miejsca członka (grupy i prawo członka),
  // członek zastąpiony i zastępca bez zastępstwa - bez głosu. Miejsce liczy się raz.
  // Etap 3: reprezentant (zastępca lub upoważniony) - prawo i grupy z miejsca członka; wyłączenie
  // miejsca (członka z posiedzenia albo z tego głosowania) obowiązuje także reprezentanta.
  const rightOf = (p: P): boolean => {
    const seat = seats.get(p.userId);
    if (!seat) return hasRightInScope(p, scope);
    if (seat.role !== "ACTING") return false;
    const m = byUser.get(seat.ownerUserId);
    return !!m && p.hasVotingRight && !p.excludedFromMeeting && !p.isInvitedGuest && !p.seatRestrictions.includes("VOTE")
      && hasRightInScope(m, scope);
  };
  const excludedHere = (p: P) => {
    if (p.excludedFromVoteIds.includes(vote.id)) return true;
    const seat = seats.get(p.userId);
    return seat?.role === "ACTING" && !!byUser.get(seat.ownerUserId)?.excludedFromVoteIds.includes(vote.id);
  };
  const unitsOf = (p: P) => {
    const seat = seats.get(p.userId);
    const m = seat?.role === "ACTING" ? byUser.get(seat.partnerUserId) : undefined;
    return votingUnitsInScope(m ?? p, scope) ?? [];
  };
  const participants = allParticipants.filter((p) => {
    const seat = seats.get(p.userId);
    const m = seat?.role === "ACTING" ? byUser.get(seat.partnerUserId) : undefined;
    return inScope(p, scope) || (!!m && inScope(m, scope));
  });
  const eligible = participants.filter((p) => rightOf(p) && !excludedHere(p));
  const present = eligible.filter((p) => p.attendance?.status === "PRESENT");
  // Pełny skład: z prawem głosu (w grupach zakresu), przed wyłączeniami z tego głosowania.
  const fullBody = participants.filter((p) => rightOf(p));
  const fullBodyPresent = fullBody.filter((p) => p.attendance?.status === "PRESENT");
  const scopeUnits = scope.length ? await prisma.orgUnit.findMany({ where: { id: { in: scope } }, select: { id: true, name: true } }) : [];
  const scopeLabel = scopeLabelOf(scope, scopeUnits);

  // Migawka składu (do tablicy nazwisk i raportów). Sortujemy po polsku już przy zapisie.
  const rosterSorted = [...participants]
    .filter((p) => !p.excludedFromMeeting)
    .sort((a, b) => {
      const byLast = comparePl(a.user.lastName, b.user.lastName);
      return byLast !== 0 ? byLast : comparePl(a.user.firstName, b.user.firstName);
    });

  let number: number | null = null;
  try {
  await prisma.$transaction(async (tx) => {
    // BR-3: pod blokadą wiersza POSIEDZENIA ponownie sprawdzamy jego status, brak innego otwartego
    // głosowania W TYM posiedzeniu i status głosowania - dwa równoległe żądania nie otworzą dwóch
    // głosowań naraz. Inne posiedzenia (np. tej samej osoby) nie są blokowane.
    await lockMeetingRow(tx, vote.meetingId);
    const m = await tx.meeting.findUnique({ where: { id: vote.meetingId }, select: { status: true } });
    if (!m || !(VOTING_MEETING_STATUSES as readonly string[]).includes(m.status))
      throw new HttpError(400, "Głosowanie można otworzyć tylko w otwartym lub trwającym posiedzeniu (odroczone: po rozpoczęciu kolejnej części).");
    // Równolegle mogą trwać wyłącznie głosowania jednej partii (jednoczesne głosowania komisji).
    const other = await tx.vote.findFirst({
      where: { meetingId: vote.meetingId, status: VoteStatus.OPEN, NOT: { id: vote.id }, ...(vote.batchId ? { OR: [{ batchId: null }, { batchId: { not: vote.batchId } }] } : {}) },
      select: { id: true },
    });
    if (other) throw new HttpError(400, "Inne głosowanie jest aktywne - zamknij je najpierw");
    await lockVoteRow(tx, id); // H-01: kolejność z edycją i usunięciem głosowania
    const cur = await tx.vote.findUnique({ where: { id }, select: { status: true } });
    if (!cur || (cur.status !== VoteStatus.READY && cur.status !== VoteStatus.DRAFT))
      throw new HttpError(400, `Nie można otworzyć - głosowanie w statusie ${cur?.status ?? "?"}`);
    // Nadaj numer głosowania (READY -> OPEN dla planowanych) - pod blokadą, bez duplikatów.
    let assignedNumber: number | null = vote.number;
    if (assignedNumber == null) {
      const lastNumbered = await tx.vote.findFirst({
        where: { meetingId: vote.meetingId, number: { not: null } },
        orderBy: { number: "desc" },
        select: { number: true },
      });
      assignedNumber = (lastNumbered?.number ?? 0) + 1;
    }
    number = assignedNumber;
    // Czysty start liczników tajnych + usunięcie markerów (gdyby głosowanie było ponownie otwierane)
    await tx.secretBallotMarker.deleteMany({ where: { voteId: id } });
    await tx.voteOption.updateMany({ where: { voteId: id }, data: { secretCount: 0 } });
    // Odśwież migawkę składu (przy ponownym otwarciu bierzemy aktualny stan)
    await tx.voteRoster.deleteMany({ where: { voteId: id } });
    await tx.voteRoster.createMany({
      data: rosterSorted.map((p, i) => ({
        voteId: id,
        userId: p.userId,
        lastName: p.user.lastName,
        firstName: p.user.firstName,
        clubShort: p.user.group?.shortName ?? null,
        hasVotingRight: rightOf(p) && !excludedHere(p),
        excludedFromVote: rightOf(p) && excludedHere(p),
        orgUnitIds: unitsOf(p),
        seatRole: seats.get(p.userId)?.role ?? null,
        seatPartnerName: seats.has(p.userId) ? nameOf(seats.get(p.userId)!.partnerUserId) : null,
        seatKind: seats.has(p.userId) ? (seats.get(p.userId)!.role === "REPLACED" ? seats.get(seats.get(p.userId)!.partnerUserId)?.kind ?? null : seats.get(p.userId)!.kind) : null,
        seatOwnerUserId: seats.get(p.userId)?.ownerUserId ?? null,
        // Kworum = sprawdzenie obecności OD ZERA: nikt nie jest z góry obecny (obecność wynika z oddania głosu).
        // Pozostałe głosowania: migawka bieżącej obecności w chwili otwarcia.
        present: vote.type === "QUORUM" ? false : (p.attendance?.status === "PRESENT"),
        order: i,
      })),
    });
    // Rozdz. 12: głosowanie wskazuje rozpatrywaną wersję projektu uchwały z punktu (późniejsza
    // zmiana treści projektu tworzy nową wersję i nie podmienia tej, nad którą głosowano).
    const draftVersionId = vote.draftVersionId ?? (vote.agendaItemId ? await (async () => {
      const item = await tx.agendaItem.findUnique({ where: { id: vote.agendaItemId! }, select: { resolutionDraft: { select: { id: true, version: true } } } });
      if (!item?.resolutionDraft) return null;
      const v = await tx.resolutionDraftVersion.findUnique({ where: { draftId_version: { draftId: item.resolutionDraft.id, version: item.resolutionDraft.version } }, select: { id: true } });
      return v?.id ?? null;
    })() : null);
    await tx.vote.update({
      where: { id },
      data: {
        draftVersionId,
        roomPlanSnapshot: ((await planSnapshotFor(tx, vote.meetingId, vote.visibility)) as unknown as Prisma.InputJsonValue | null) ?? Prisma.DbNull,
        status: VoteStatus.OPEN,
        openedAt: new Date(),
        number: assignedNumber,
        resultEligibleCount: eligible.length,
        resultPresentCount: present.length,
        resultFullBodyCount: fullBody.length,
        resultFullBodyPresent: fullBodyPresent.length,
        scopeLabel,
        rosterBound: scope.length > 0 || seats.size > 0,
        secretYes: 0, secretNo: 0, secretAbstain: 0, secretInvalid: 0,
        boothUserId: null, boothGrantedAt: null,
      },
    });
    // H-05: wpis dziennika atomowo z otwarciem.
    await audit({
      action: "VOTE_OPENED",
      description: `Otwarto głosowanie: ${vote.title}`,
      meetingId: vote.meetingId,
      userId,
      metadata: {
        voteId: vote.id, eligible: eligible.length, present: present.length,
        ...(seats.size ? { seats: [...seats.entries()].filter(([, s]) => s.role === "ACTING").map(([actor, s]) => ({ actor, member: s.ownerUserId, kind: s.kind, reason: s.reason ?? null })) } : {}),
      },
    }, tx);
  });
  } catch (e) {
    if (e instanceof HttpError) return { ok: false, status: e.status, message: e.message };
    throw e;
  }

  publishToMeeting(vote.meetingId, { type: "vote.opened", voteId: vote.id });
  return { ok: true, number };
}
