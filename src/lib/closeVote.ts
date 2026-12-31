import { prisma } from "@/lib/db";
import { recomputeIrrelevance } from "@/lib/irrelevance";
import { refreshResumptionDependents } from "@/lib/resumption";
import { publishToMeeting } from "@/lib/events";
import { audit } from "@/lib/audit";
import { QuorumRule, VoteStatus, VoteType, VoteVisibility } from "@prisma/client";
import { autoCloseCondition } from "@/lib/autoClose";
import { evaluateMajority } from "@/lib/majority";
import { computeListVoteResult } from "@/lib/listVote";
import { evaluateQuorum } from "@/lib/quorum";
import { voteBases } from "@/lib/voteBases";
import { HttpError, lockVoteRow } from "@/lib/booth";
import { purgeSecretResetPayloads } from "@/lib/secretReset";
import { applyAttendance } from "@/lib/attendanceEvents";
import { readOpenWeights, weightedTotals, type ResultWeights } from "@/lib/weightedVotes";
import { Prisma } from "@prisma/client";

/**
 * Zamknięcie głosowania: liczenie wyniku w jednej transakcji pod blokadą wiersza głosowania,
 * migawka obecności dla kworum, audyt, wynik na prezentacji. Wspólne dla zamknięcia przez
 * prowadzącego (actorUserId) i automatycznego po oddaniu głosów przez wszystkich (actorUserId = null).
 * Błędy: HttpError (np. 400, gdy głosowanie nie jest już otwarte).
 */
export async function closeVoteNow(id: string, actorUserId: string | null, opts: { auto?: boolean } = {}): Promise<{ passed: boolean | null }> {
  // Całe liczenie wyniku i zmiana statusu w JEDNEJ transakcji pod blokadą wiersza głosowania:
  // głos przyjmowany równolegle albo wejdzie przed zamknięciem (i zostanie policzony), albo
  // zostanie odrzucony - nie ma stanu "przyjęty, ale poza wynikiem". Zamknięcie unieważnia też
  // niewykorzystane udostępnienie karty (tryb kotarkowy).
  let outcome;
  outcome = await prisma.$transaction(async (tx) => {
  await lockVoteRow(tx, id);
  const vote = await tx.vote.findUnique({
    where: { id },
    include: {
      meeting: true,
      options: { orderBy: { order: "asc" } },
      ballots: { include: { selections: true } },
      _count: { select: { secretMarkers: true } },
    },
  });
  if (!vote) throw new HttpError(404, "Not found");
  if (vote.status !== VoteStatus.OPEN)
    throw new HttpError(409, `Nie można zamknąć - głosowanie w statusie ${vote.status}`);
  // Automatyczne zamknięcie: warunek sprawdzany ponownie pod blokadą; gdy przestał zachodzić
  // (np. ktoś wrócił na salę), odliczanie jest anulowane, a głosowanie trwa dalej.
  if (opts.auto) {
    const cond = await autoCloseCondition(tx, id);
    const m = await tx.meeting.findUnique({ where: { id: vote.meetingId }, select: { autoCloseVotes: true } });
    if (!cond.met || !m?.autoCloseVotes) {
      if (vote.autoCloseAt) await tx.vote.update({ where: { id }, data: { autoCloseAt: null } });
      throw new HttpError(409, "AUTO_CANCELLED");
    }
  }

  const isSecret = vote.visibility === VoteVisibility.SECRET;
  // Reguła kworum z chwili otwarcia (późniejsza zmiana ustawień posiedzenia nie zmienia wyniku).
  const op = (vote.openParams ?? {}) as { quorumRule?: QuorumRule; quorumValue?: number | null };
  const quorumRule = { quorumRule: op.quorumRule ?? vote.meeting.quorumRule, quorumValue: op.quorumValue !== undefined ? op.quorumValue : vote.meeting.quorumValue };
  // Podstawy większości i kworum z migawki otwarcia (pełny skład bez pomniejszania o wyłączenia).
  const bases = voteBases(vote);
  // Tajne: oddane karty bez „Obecny” (obecny, nie głosuje). Licznik „Obecny” jest anonimowy.
  const secretCards = Math.max(0, vote._count.secretMarkers - vote.secretInvalid);
  const thresholdFor = (castBase: number) => {
    const n = vote.majorityBase === "OF_FULL_BODY" ? bases.fullBody
      : vote.majorityBase === "OF_PRESENT" ? bases.present
      : castBase;
    return vote.majorityKind === "ABSOLUTE" ? Math.floor(n / 2) + 1
      : vote.majorityKind === "QUALIFIED_TWO_THIRDS" ? Math.ceil((2 * n) / 3)
      : vote.majorityKind === "QUALIFIED_THREE_FIFTHS" ? Math.ceil((3 * n) / 5)
      : 0;
  };

  // policz sumy w zależności od typu
  let resultYes = 0, resultNo = 0, resultAbstain = 0, resultInvalid = 0;
  let resultPassed: boolean | null = null;
  // Rozdz. 24: głosowanie ważone - sumy wag, podstawy z migawki otwarcia, osobne podstawy kworum i większości.
  let rw: ResultWeights | null = null;
  let secretSplit = 0;
  const optionSnapshots: { id: string; count: number }[] = [];
  const packageSnapshots: { id: string; yes: number; no: number; abstain: number; passed: boolean }[] = [];

  if (vote.type === VoteType.STANDARD) {
    if (isSecret) {
      // Tajne: bierzemy zbiorcze liczniki (nie ma pojedynczych głosów).
      resultYes = vote.secretYes;
      resultNo = vote.secretNo;
      resultAbstain = vote.secretAbstain;
      resultInvalid = vote.secretInvalid;
    } else {
      for (const b of vote.ballots) {
        if (b.choice === "YES") resultYes++;
        else if (b.choice === "NO") resultNo++;
        else if (b.choice === "ABSTAIN") resultAbstain++;
      }
    }
    const m = evaluateMajority(vote.majorityKind, vote.majorityBase, {
      yes: resultYes, no: resultNo, abstain: resultAbstain,
      presentCount: bases.present,
      eligibleCount: bases.fullBody,
    });
    resultPassed = m.passed;
    if (vote.weighted) {
      // Karty tajne podzielone: oddane karty bez kart całych i „Obecny” (liczba osób z markerów).
      if (isSecret) secretSplit = Math.max(0, vote._count.secretMarkers - vote.secretYes - vote.secretNo - vote.secretAbstain - vote.secretInvalid);
      const t = isSecret
        ? { yes: vote.secretYesW, no: vote.secretNoW, abstain: vote.secretAbstainW, split: secretSplit }
        : weightedTotals(vote.ballots);
      const ow = readOpenWeights(vote.openParams) ?? { eligible: bases.eligible, present: vote.resultPresentCount ?? 0, fullBody: bases.fullBody, fullBodyPresent: bases.present };
      const wFull = vote.exclusionsReduceBase ? ow.eligible : ow.fullBody;
      const wPresent = vote.exclusionsReduceBase ? ow.present : ow.fullBodyPresent;
      const wm = evaluateMajority(vote.majorityKind, vote.majorityBase, { yes: t.yes, no: t.no, abstain: t.abstain, presentCount: wPresent, eligibleCount: wFull });
      if (vote.majorityByWeight) resultPassed = wm.passed;
      rw = {
        yes: t.yes, no: t.no, abstain: t.abstain, cast: t.yes + t.no + t.abstain, split: t.split,
        eligible: ow.eligible, present: ow.present, fullBody: wFull, fullBodyPresent: wPresent,
        quorumByWeight: vote.quorumByWeight, majorityByWeight: vote.majorityByWeight,
        threshold: vote.majorityKind === "SIMPLE" ? null : vote.majorityByWeight ? wm.threshold : m.threshold,
      };
    }
  } else if (vote.type === VoteType.LIST) {
    if (isSecret) {
      // Tajna lista: wyniki to anonimowe liczniki per opcja (secretCount).
      // castCount (głosujących) = oddane karty bez „Obecny”.
      for (const o of vote.options) {
        optionSnapshots.push({ id: o.id, count: o.secretCount });
      }
      // "passed" dla listy: czy którykolwiek kandydat przekroczył próg większości
      const threshold = thresholdFor(secretCards);
      resultPassed = vote.options.some((o) => o.secretCount >= threshold && threshold > 0);
    } else {
      const r = computeListVoteResult({
        options: vote.options.map((o) => ({ id: o.id, order: o.order, label: o.label })),
        ballots: vote.ballots.map((b) => ({
          id: b.id, userId: b.userId,
          selectedOptionIds: b.selections.map((s) => s.optionId),
        })),
        majorityKind: vote.majorityKind,
        majorityBase: vote.majorityBase,
        eligibleCount: bases.fullBody,
        presentCount: bases.present,
      });
      for (const opt of r.options) optionSnapshots.push({ id: opt.optionId, count: opt.yesCount });
      resultPassed = r.options.some((o) => o.passed);
    }
    // Ankieta: liczba wskazań bez rozstrzygnięcia.
    if (vote.pollMode) resultPassed = null;
  } else if (vote.type === VoteType.PACKAGE) {
    // Pakiet: każda pozycja liczona niezależnie (za/przeciw/wstrzym), własna większość.
    const threshold = thresholdFor(isSecret ? secretCards : vote.ballots.length); // SIMPLE liczymy poniżej (yes>no)

    let anyPassed = false;
    for (const o of vote.options) {
      let y = 0, n = 0, a = 0;
      if (isSecret) {
        y = o.secretYes; n = o.secretNo; a = o.secretAbstain;
      } else {
        for (const b of vote.ballots) {
          const sel = b.selections.find((s) => s.optionId === o.id);
          if (!sel || !sel.choice) continue;
          if (sel.choice === "YES") y++;
          else if (sel.choice === "NO") n++;
          else a++;
        }
      }
      const passed = vote.majorityKind === "SIMPLE" ? y > n : (threshold > 0 && y >= threshold);
      if (passed) anyPassed = true;
      packageSnapshots.push({ id: o.id, yes: y, no: n, abstain: a, passed });
    }
    resultPassed = anyPassed;
  } else if (vote.type === VoteType.QUORUM) {
    const presentNow = vote.ballots.length;
    const q = evaluateQuorum(quorumRule, vote.resultEligibleCount ?? 0, presentNow);
    resultPassed = q.met;
  }
  // BF-01: jedno źródło rozstrzygnięcia kworum. Głosowanie KWORUM - wynik liczenia powyżej;
  // pozostałe - kworum według obecności z migawki otwarcia (ta sama funkcja i reguła posiedzenia).
  const quorumMet = vote.type === VoteType.QUORUM
    ? resultPassed === true
    : rw && rw.quorumByWeight
    ? evaluateQuorum(quorumRule, rw.fullBody, rw.fullBodyPresent).met
    : evaluateQuorum(quorumRule, bases.fullBody, bases.present).met;
  // Wynik arytmetyczny i kworum oceniane osobno. Brak kworum: bez skutecznego przyjęcia ani
  // odrzucenia (resultPassed = null); wynik arytmetyczny zostaje do wglądu operatora.
  // Pakiet: rozstrzygnięcia wyłącznie po pozycjach. Ankieta: bez rozstrzygnięcia.
  const resultArithmetic = vote.type === VoteType.QUORUM ? null : resultPassed;
  if (vote.type !== VoteType.QUORUM && !quorumMet) resultPassed = null;
  if (vote.type === VoteType.PACKAGE) resultPassed = null;

  // liczba GŁOSUJĄCYCH: tajne zwykłe → za + przeciw + wstrzymało się; tajna lista i pakiet →
  // oddane karty bez „Obecny”; jawne → liczba ballotów; kworum → ballots.
  const secretValidCount = resultYes + resultNo + resultAbstain;
  // BF-02: tajny pakiet (jak tajna lista) liczy oddane karty z markerów - nie ma jawnych ballotów.
  const castCount = isSecret && vote.type === VoteType.STANDARD
    ? secretValidCount + secretSplit
    : isSecret && (vote.type === VoteType.LIST || vote.type === VoteType.PACKAGE)
    ? secretCards
    : vote.ballots.length;

  {
    await tx.vote.update({
      where: { id: vote.id },
      data: {
        status: VoteStatus.CLOSED,
        closedAt: new Date(),
        boothUserId: null,
        boothGrantedAt: null,
        resultCastCount: castCount,
        resultPresentCount: vote.type === VoteType.QUORUM
          ? castCount
          : vote.resultPresentCount, // obecni z chwili otwarcia; frekwencję tajnego dają markery
        resultYes: vote.type === VoteType.LIST || vote.type === VoteType.QUORUM ? null : resultYes,
        resultNo: vote.type === VoteType.LIST || vote.type === VoteType.QUORUM ? null : resultNo,
        resultAbstain: vote.type === VoteType.LIST || vote.type === VoteType.QUORUM ? null : resultAbstain,
        resultInvalid: vote.type === VoteType.STANDARD ? resultInvalid : null,
        resultPassed,
        resultArithmetic,
        resultQuorumMet: quorumMet,
        resultWeights: rw ? (rw as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
        autoCloseAt: null,
      },
    });

    for (const s of optionSnapshots) {
      await tx.voteOption.update({ where: { id: s.id }, data: { resultCount: s.count } });
    }
    for (const s of packageSnapshots) {
      await tx.voteOption.update({ where: { id: s.id }, data: { resultYes: s.yes, resultNo: s.no, resultAbstain: s.abstain, resultArithmetic: s.passed, resultPassed: quorumMet ? s.passed : null } });
    }

    // Tajne markery zostają (frekwencja: kto oddał kartę). Treść głosu nie jest zapisywana;
    // czyszczenie dotyczy wyłącznie pozostałości z wcześniejszej wersji (lib/secretReset).
    if (isSecret) await purgeSecretResetPayloads(tx, vote.id);
  }
  // H-01/H-05: migawka obecności kworum, dziennik i chowanie PIN-u - atomowo z zamknięciem.
  // A10: głosowanie kworum tworzy migawkę obecności (kto oddał głos = obecny).
  if (vote.type === VoteType.QUORUM) {
    const parts = await tx.meetingParticipant.findMany({
      where: { meetingId: vote.meetingId, hasVotingRight: true, excludedFromMeeting: false },
      include: { user: { include: { group: true } } },
    });
    const votedUsers = new Set(vote.ballots.map((b) => b.userId).filter(Boolean) as string[]);
    const presentCount = parts.filter((mp) => votedUsers.has(mp.userId)).length;
    const now = new Date();
    await tx.attendanceCheck.create({
      data: {
        meetingId: vote.meetingId,
        kind: "QUORUM_VOTE",
        status: "CLOSED",
        closedAt: now,
        presentCount,
        eligibleCount: parts.length,
        quorumRequired: vote.resultEligibleCount ?? null,
        quorumMet: resultPassed,
        entries: {
          create: parts.map((mp) => ({
            userId: mp.userId,
            lastName: mp.user.lastName,
            firstName: mp.user.firstName,
            clubShort: mp.user.group?.shortName ?? null,
            present: votedUsers.has(mp.userId),
            markedAt: votedUsers.has(mp.userId) ? now : null,
          })),
        },
      },
    });
    // #3: kworum nadpisuje bieżący stan obecności tak samo jak potwierdzenie obecności.
    // Kto oddał głos = obecny, pozostali uprawnieni = nieobecni.
    for (const mp of parts) {
      const present = votedUsers.has(mp.userId);
      // Obecny od chwili oddania głosu w kworum; nieobecny - stwierdzone przy zamknięciu kworum.
      const castAt = vote.ballots.find((b) => b.userId === mp.userId)?.castAt;
      await applyAttendance(tx, { meetingId: vote.meetingId, participantId: mp.id, userId: mp.userId, present, source: "QUORUM", byUserId: actorUserId, at: present ? (castAt ?? now) : now });
    }
  }

  await audit({
    action: "VOTE_CLOSED",
    description: `${actorUserId ? "Zamknięto" : "Automatycznie zamknięto (głosowali wszyscy obecni uprawnieni)"} głosowanie: ${vote.title} (${vote.visibility === "SECRET" ? "tajne" : "jawne"})`,
    meetingId: vote.meetingId,
    userId: actorUserId ?? undefined,
    metadata: {
      voteId: vote.id,
      cast: castCount,
      yes: resultYes, no: resultNo, abstain: resultAbstain,
      passed: resultPassed,
      arithmetic: resultArithmetic,
      quorumMet,
      ...(rw ? { weights: { yes: rw.yes, no: rw.no, abstain: rw.abstain, split: rw.split } } : {}),
      anonymized: vote.visibility === VoteVisibility.SECRET,
    },
  }, tx);

  // PIN sam się chowa z chwilą zakończenia głosowania.
  await tx.meeting.updateMany({
    where: { id: vote.meetingId, displayPinVoteId: vote.id },
    data: { displayPinVoteId: null },
  });
  return { vote, castCount, resultYes, resultNo, resultAbstain, resultPassed };
  }, { timeout: 20_000 });
  const { vote, castCount, resultYes, resultNo, resultAbstain, resultPassed } = outcome;


  // Zamknięcie głosowania = publikacja wyników: automatycznie pokazujemy je na prezentacji
  // (operator nic nie klika). Ukrycie następuje przez "Zamknij" w oknie wyników (odpięcie).
  await prisma.meeting.update({
    where: { id: vote.meetingId },
    data: { displayPinnedVoteId: vote.id },
  });

  // Reasumpcja: skuteczne rozstrzygnięcie zmienia wynik stosowany w zależnościach (projekt uchwały).
  if (vote.sourceKind === "RESUMPTION") await refreshResumptionDependents(prisma, vote.id, actorUserId);
  // Bezprzedmiotowość: skutki rozstrzygnięcia dla nieotwartych pozycji posiedzenia.
  await recomputeIrrelevance(prisma, vote.meetingId, actorUserId);
  publishToMeeting(vote.meetingId, { type: "vote.closed", voteId: vote.id });
  publishToMeeting(vote.meetingId, { type: "display.changed" });
  return { passed: resultPassed };
}

/**
 * Automatyczne zamknięcie (przełącznik posiedzenia `autoCloseVotes`): ocena warunku i odliczania
 * w lib/autoClose. Zwraca true, gdy głosowanie zostało zamknięte.
 */
export async function autoCloseIfAllVoted(voteId: string): Promise<boolean> {
  const { evaluateAutoClose } = await import("@/lib/autoClose");
  return evaluateAutoClose(voteId);
}
