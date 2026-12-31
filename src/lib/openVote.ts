import { voteFeatureError } from "@/lib/voteFeatures";
import { planSnapshotFor } from "@/lib/roomPlanServer";
import { prisma } from "@/lib/db";
import { evaluateQuorum } from "@/lib/quorum";
import { publishToMeeting } from "@/lib/events";
import { audit } from "@/lib/audit";
import { comparePl } from "@/lib/sortPl";
import { Prisma, VoteStatus } from "@prisma/client";
import { lockMeetingRow, VOTING_MEETING_STATUSES } from "@/lib/meetingLock";
import { HttpError, lockVoteRow } from "@/lib/booth";
import { checkVoteScope, hasRightInScope, inScope, scopeLabelOf, votingUnitsInScope } from "@/lib/voteScope";
import { resolveSeats } from "@/lib/seats";
import { seatRules } from "@/lib/seatsServer";

export type OpenVoteResult = { ok: true; number: number | null; numbers: (number | null)[] } | { ok: false; status: number; message: string };

/** Jedno głosowanie: otwarcie przez openVotesNow (ta sama transakcja i blokady co partia). */
export async function openVoteNow(id: string, userId: string): Promise<OpenVoteResult> {
  return openVotesNow([id], userId);
}

const MEETING_STATUS_ERROR = "Głosowanie można otworzyć tylko w otwartym lub trwającym posiedzeniu (odroczone: po rozpoczęciu kolejnej części).";

/**
 * Jedyna ścieżka otwarcia głosowania (przycisk „Otwórz”, „Utwórz i otwórz”, partia komisji).
 * Wszystkie głosowania z listy otwiera JEDNA transakcja pod blokadą wiersza posiedzenia i wierszy
 * głosowań: wspólny moment otwarcia, migawka składu i obecności czytana pod blokadą, numery bez
 * duplikatów. Błąd dowolnego głosowania wycofuje całość (żadne nie zostaje otwarte). Zdarzenia SSE
 * wysyłane są dopiero po zatwierdzeniu transakcji.
 */
export async function openVotesNow(ids: string[], userId: string): Promise<OpenVoteResult> {
  if (ids.length === 0) return { ok: false, status: 400, message: "Brak głosowań do otwarcia." };
  const votes = await prisma.vote.findMany({ where: { id: { in: ids } }, include: { meeting: true } });
  if (votes.length !== ids.length) return { ok: false, status: 404, message: "Not found" };
  const byId = new Map(votes.map((v) => [v.id, v]));
  const ordered = ids.map((id) => byId.get(id)!);
  const meetingId = ordered[0].meetingId;
  if (ordered.some((v) => v.meetingId !== meetingId)) return { ok: false, status: 400, message: "Głosowania z różnych posiedzeń." };
  const multi = ordered.length > 1;
  const prefix = (v: (typeof ordered)[number]) => (multi ? `${v.scopeLabel ?? v.title}: ` : "");

  // Szybkie kontrole przed transakcją (komunikat dla operatora); rozstrzygające - pod blokadą niżej.
  for (const vote of ordered) {
    if (vote.status === VoteStatus.OPEN) return { ok: false, status: 409, message: `${prefix(vote)}Głosowanie jest już otwarte.` };
    if (vote.status === VoteStatus.IRRELEVANT) return { ok: false, status: 409, message: `${prefix(vote)}Pozycja jest bezprzedmiotowa - przywróć ją, aby otworzyć.` };
    if (vote.status !== VoteStatus.READY && vote.status !== VoteStatus.DRAFT)
      return { ok: false, status: 400, message: `${prefix(vote)}Nie można otworzyć - głosowanie w statusie ${vote.status}` };
    if (!(VOTING_MEETING_STATUSES as readonly string[]).includes(vote.meeting.status))
      return { ok: false, status: 400, message: MEETING_STATUS_ERROR };
    // Kopia i reasumpcja nie przenoszą kodu PIN - nowy kod przed otwarciem.
    if (vote.pinRequired && !vote.pinCode) return { ok: false, status: 400, message: `${prefix(vote)}Ustaw PIN przed otwarciem.` };
    // Funkcje wyłączone w ustawieniach (np. pakiet skopiowany z innego posiedzenia): bez otwarcia.
    const featureError = await voteFeatureError(vote);
    if (featureError) return { ok: false, status: 403, message: `${prefix(vote)}${featureError}` };
    // Kontrola konfiguracji (zakres grup, uprawnieni): błąd blokuje otwarcie (rozdz. 3).
    const check = await checkVoteScope(vote.id);
    const blocking = check?.issues.find((i) => i.level === "error");
    if (blocking) return { ok: false, status: 409, message: `${multi ? `${check?.scopeLabel ?? vote.title}: ` : ""}${blocking.text}` };
  }
  const rules = await seatRules(meetingId);
  const settings = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { openVoteWithoutQuorum: true, autoCloseDelaySec: true } });

  const numbers: (number | null)[] = [];
  try {
    await prisma.$transaction(async (tx) => {
      // BR-3: pod blokadą wiersza POSIEDZENIA ponownie sprawdzamy jego status, brak innego otwartego
      // głosowania W TYM posiedzeniu i status głosowań - dwa równoległe żądania nie otworzą dwóch
      // głosowań naraz ani jednego dwa razy. Inne posiedzenia nie są blokowane.
      await lockMeetingRow(tx, meetingId);
      const m = await tx.meeting.findUnique({ where: { id: meetingId } });
      if (!m || !(VOTING_MEETING_STATUSES as readonly string[]).includes(m.status)) throw new HttpError(400, MEETING_STATUS_ERROR);
      const batchIds = new Set(ordered.map((v) => v.batchId).filter(Boolean) as string[]);
      // Równolegle mogą trwać wyłącznie głosowania jednej partii (jednoczesne głosowania komisji).
      const other = await tx.vote.findFirst({
        where: {
          meetingId, status: VoteStatus.OPEN, id: { notIn: ids },
          ...(batchIds.size ? { OR: [{ batchId: null }, { batchId: { notIn: [...batchIds] } }] } : {}),
        },
        select: { id: true },
      });
      if (other) throw new HttpError(409, "Inne głosowanie jest aktywne - zamknij je najpierw");
      // Wspólny moment otwarcia całej partii.
      const openedAt = new Date();
      // Migawka uczestników czytana pod blokadą (zmiany zatwierdzone przed otwarciem są uwzględnione,
      // późniejsze obowiązują od kolejnego głosowania).
      const allParticipants = await tx.meetingParticipant.findMany({
        where: { meetingId },
        include: { attendance: true, user: { include: { group: true } }, units: { select: { orgUnitId: true, hasVotingRight: true } } },
      });
      // Rozdz. 4: miejsca członek-zastępca - reprezentant ustalony teraz, na cały czas głosowania.
      const seats = resolveSeats(allParticipants, rules);
      const byUser = new Map(allParticipants.map((p) => [p.userId, p]));
      const nameOf = (uid: string) => { const u = byUser.get(uid)?.user; return u ? `${u.firstName} ${u.lastName}` : null; };
      let lastNumber = (await tx.vote.findFirst({ where: { meetingId, number: { not: null } }, orderBy: { number: "desc" }, select: { number: true } }))?.number ?? 0;

      for (const pre of ordered) {
        await lockVoteRow(tx, pre.id); // H-01: kolejność z edycją, wyłączeniami i usunięciem głosowania
        const vote = await tx.vote.findUnique({ where: { id: pre.id } });
        if (!vote) throw new HttpError(404, "Not found");
        if (vote.status === VoteStatus.OPEN) throw new HttpError(409, `${prefix(pre)}Głosowanie jest już otwarte.`);
        if (vote.status === VoteStatus.IRRELEVANT) throw new HttpError(409, `${prefix(pre)}Pozycja jest bezprzedmiotowa - przywróć ją, aby otworzyć.`);
        if (vote.status !== VoteStatus.READY && vote.status !== VoteStatus.DRAFT)
          throw new HttpError(400, `${prefix(pre)}Nie można otworzyć - głosowanie w statusie ${vote.status}`);
        const scope = vote.orgUnitIds;
        type P = (typeof allParticipants)[number];
        // Prawo głosu przed wyłączeniami: reprezentant (zastępca lub upoważniony) głosuje z miejsca
        // członka (grupy i prawo członka), członek zastąpiony i zastępca bez zastępstwa - bez głosu.
        // Wyłączenie miejsca (członka z posiedzenia albo z tego głosowania) obowiązuje także reprezentanta.
        const rightOf = (p: P): boolean => {
          const seat = seats.get(p.userId);
          if (!seat) return hasRightInScope(p, scope);
          if (seat.role !== "ACTING") return false;
          const mm = byUser.get(seat.ownerUserId);
          return !!mm && p.hasVotingRight && !p.excludedFromMeeting && !p.isInvitedGuest && !p.seatRestrictions.includes("VOTE")
            && hasRightInScope(mm, scope);
        };
        const excludedHere = (p: P) => {
          if (p.excludedFromVoteIds.includes(vote.id)) return true;
          const seat = seats.get(p.userId);
          return seat?.role === "ACTING" && !!byUser.get(seat.ownerUserId)?.excludedFromVoteIds.includes(vote.id);
        };
        const unitsOf = (p: P) => {
          const seat = seats.get(p.userId);
          const mm = seat?.role === "ACTING" ? byUser.get(seat.partnerUserId) : undefined;
          return votingUnitsInScope(mm ?? p, scope) ?? [];
        };
        const participants = allParticipants.filter((p) => {
          const seat = seats.get(p.userId);
          const mm = seat?.role === "ACTING" ? byUser.get(seat.partnerUserId) : undefined;
          return inScope(p, scope) || (!!mm && inScope(mm, scope));
        });
        const eligible = participants.filter((p) => rightOf(p) && !excludedHere(p));
        const present = eligible.filter((p) => p.attendance?.status === "PRESENT");
        // Pełny skład: z prawem głosu (w grupach zakresu), przed wyłączeniami z tego głosowania.
        const fullBody = participants.filter((p) => rightOf(p));
        const fullBodyPresent = fullBody.filter((p) => p.attendance?.status === "PRESENT");
        const represented = eligible.filter((p) => seats.get(p.userId)?.role === "ACTING").length;
        // Rozdz. 24: waga miejsca (reprezentant głosuje wagą członka); poza głosowaniem ważonym 1.
        const weighted = vote.weighted && vote.type === "STANDARD";
        const weightOf = (p: P): number => {
          if (!weighted) return 1;
          const seat = seats.get(p.userId);
          const owner = seat?.role === "ACTING" ? byUser.get(seat.ownerUserId) : undefined;
          return Math.max(1, (owner ?? p).voteWeight);
        };
        const sumW = (list: P[]) => list.reduce((acc, p) => acc + weightOf(p), 0);
        const weights = weighted ? { eligible: sumW(eligible), present: sumW(present), fullBody: sumW(fullBody), fullBodyPresent: sumW(fullBodyPresent) } : null;
        // Kworum przy otwarciu: dopuszczalność otwarcia bez kworum jest opcją globalną.
        const byWeight = !!weights && vote.quorumByWeight;
        const qBase = byWeight ? (vote.exclusionsReduceBase ? weights.eligible : weights.fullBody) : vote.exclusionsReduceBase ? eligible.length : fullBody.length;
        const qPresent = byWeight ? (vote.exclusionsReduceBase ? weights.present : weights.fullBodyPresent) : vote.exclusionsReduceBase ? present.length : fullBodyPresent.length;
        const quorumAtOpen = evaluateQuorum(m, qBase, qPresent);
        if (vote.type !== "QUORUM" && settings?.openVoteWithoutQuorum === false && !quorumAtOpen.met)
          throw new HttpError(409, `${prefix(pre)}Brak kworum: ${byWeight ? "obecne głosy" : "obecnych"} ${qPresent}, wymagane ${quorumAtOpen.requiredCount}.`);
        const scopeUnits = scope.length ? await tx.orgUnit.findMany({ where: { id: { in: scope } }, select: { id: true, name: true } }) : [];
        const scopeLabel = scopeLabelOf(scope, scopeUnits);
        // Próba odbioru: wymuszona awaria jednego głosowania partii (wyłącznie gdy instalacja testowa
        // ustawi IOBRADY_FAULT_OPEN na nazwę organu).
        if (process.env.IOBRADY_FAULT_OPEN && process.env.IOBRADY_FAULT_OPEN === scopeLabel)
          throw new HttpError(500, `${scopeLabel}: wymuszona awaria otwarcia.`);

        // Migawka składu (do tablicy nazwisk i raportów). Sortujemy po polsku już przy zapisie.
        const rosterSorted = [...participants]
          .filter((p) => !p.excludedFromMeeting)
          .sort((a, b) => {
            const byLast = comparePl(a.user.lastName, b.user.lastName);
            return byLast !== 0 ? byLast : comparePl(a.user.firstName, b.user.firstName);
          });
        // Numer: zachowany przy ponownym otwarciu, nowy - kolejny w posiedzeniu (pod blokadą).
        const assignedNumber = vote.number ?? ++lastNumber;
        numbers.push(assignedNumber);
        // Czysty start liczników tajnych + usunięcie markerów (gdyby głosowanie było ponownie otwierane)
        await tx.secretBallotMarker.deleteMany({ where: { voteId: vote.id } });
        await tx.voteOption.updateMany({ where: { voteId: vote.id }, data: { secretCount: 0, secretYes: 0, secretNo: 0, secretAbstain: 0 } });
        await tx.voteRoster.deleteMany({ where: { voteId: vote.id } });
        await tx.voteRoster.createMany({
          data: rosterSorted.map((p, i) => {
            const seat = seats.get(p.userId);
            return {
              voteId: vote.id,
              userId: p.userId,
              lastName: p.user.lastName,
              firstName: p.user.firstName,
              clubShort: p.user.group?.shortName ?? null,
              hasVotingRight: rightOf(p) && !excludedHere(p),
              excludedFromVote: rightOf(p) && excludedHere(p),
              orgUnitIds: unitsOf(p),
              seatRole: seat?.role ?? null,
              seatPartnerName: seat ? nameOf(seat.partnerUserId) : null,
              seatKind: seat ? (seat.role === "REPLACED" ? seats.get(seat.partnerUserId)?.kind ?? null : seat.kind) : null,
              seatOwnerUserId: seat?.ownerUserId ?? null,
              weight: weightOf(p),
              // Kworum = sprawdzenie obecności OD ZERA: nikt nie jest z góry obecny (obecność wynika z oddania głosu).
              // Pozostałe głosowania: migawka bieżącej obecności w chwili otwarcia.
              present: vote.type === "QUORUM" ? false : (p.attendance?.status === "PRESENT"),
              order: i,
            };
          }),
        });
        // Rozdz. 12: głosowanie wskazuje rozpatrywaną wersję projektu uchwały z punktu.
        const draftVersionId = vote.draftVersionId ?? (vote.agendaItemId ? await (async () => {
          const item = await tx.agendaItem.findUnique({ where: { id: vote.agendaItemId! }, select: { resolutionDraft: { select: { id: true, version: true } } } });
          if (!item?.resolutionDraft) return null;
          const dv = await tx.resolutionDraftVersion.findUnique({ where: { draftId_version: { draftId: item.resolutionDraft.id, version: item.resolutionDraft.version } }, select: { id: true } });
          return dv?.id ?? null;
        })() : null);
        // Parametry obliczeń z chwili otwarcia (odtworzenie wyniku i kontrola raportów).
        const openParams = {
          majorityKind: vote.majorityKind, majorityBase: vote.majorityBase,
          exclusionsReduceBase: vote.exclusionsReduceBase,
          quorumRule: m.quorumRule, quorumValue: m.quorumValue, quorumRequired: quorumAtOpen.requiredCount, quorumMetAtOpen: quorumAtOpen.met,
          fullBody: fullBody.length, fullBodyPresent: fullBodyPresent.length, eligible: eligible.length, present: present.length, represented,
          excluded: fullBody.length - eligible.length,
          scopeJoint: vote.scopeJoint, orgUnitIds: scope, batchId: vote.batchId,
          firstVoteFinal: vote.firstVoteFinal, autoClose: m.autoCloseVotes, autoCloseDelaySec: settings?.autoCloseDelaySec ?? 0,
          ...(weights ? { weights, quorumByWeight: vote.quorumByWeight, majorityByWeight: vote.majorityByWeight, splitVoting: vote.splitVoting } : {}),
        };
        await tx.vote.update({
          where: { id: vote.id },
          data: {
            draftVersionId,
            roomPlanSnapshot: ((await planSnapshotFor(tx, meetingId, vote.visibility)) as unknown as Prisma.InputJsonValue | null) ?? Prisma.DbNull,
            status: VoteStatus.OPEN,
            openedAt,
            skippedAt: null,
            number: assignedNumber,
            resultEligibleCount: eligible.length,
            resultPresentCount: present.length,
            resultFullBodyCount: fullBody.length,
            resultFullBodyPresent: fullBodyPresent.length,
            scopeLabel,
            rosterBound: scope.length > 0 || seats.size > 0,
            secretYes: 0, secretNo: 0, secretAbstain: 0, secretInvalid: 0,
            secretYesW: 0, secretNoW: 0, secretAbstainW: 0, resultWeights: Prisma.DbNull,
            boothUserId: null, boothGrantedAt: null,
            autoCloseAt: null,
            openParams: openParams as unknown as Prisma.InputJsonValue,
          },
        });
        // Pytania przed głosowaniem: zapisy zamykają się z chwilą otwarcia głosowania.
        await tx.speakerList.updateMany({ where: { kind: "QUESTIONS", voteId: vote.id, questionsOpen: true }, data: { questionsOpen: false, selfSignupEnabled: false } });
        // H-05: wpis dziennika atomowo z otwarciem.
        await audit({
          action: "VOTE_OPENED",
          description: `Otwarto głosowanie: ${vote.title}${multi && scopeLabel ? ` (${scopeLabel})` : ""}`,
          meetingId,
          userId,
          metadata: {
            voteId: vote.id, number: assignedNumber, eligible: eligible.length, present: present.length, batchId: vote.batchId,
            ...(seats.size ? { seats: [...seats.entries()].filter(([, s]) => s.role === "ACTING").map(([actor, s]) => ({ actor, member: s.ownerUserId, kind: s.kind, reason: s.reason ?? null })) } : {}),
          },
        }, tx);
      }
    }, { timeout: 30_000 });
  } catch (e) {
    if (e instanceof HttpError) return { ok: false, status: e.status, message: e.message };
    throw e;
  }

  for (const v of ordered) publishToMeeting(meetingId, { type: "vote.opened", voteId: v.id });
  return { ok: true, number: numbers[0] ?? null, numbers };
}
