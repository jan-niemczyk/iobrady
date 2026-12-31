import { isEnabled } from "@/lib/features";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { publishCastToMeeting, publishToMeeting } from "@/lib/events";
import { NextResponse } from "next/server";
import { autoCloseIfAllVoted } from "@/lib/closeVote";
import { z } from "zod";
import { Prisma, VoteChoice, VoteStatus, VoteType } from "@prisma/client";
import { lockVoteForCast, lockVoteRow } from "@/lib/booth";
import { safeErrorText } from "@/lib/logSafe";
import { applyAttendance } from "@/lib/attendanceEvents";
import { MAX_WEIGHT, splitError } from "@/lib/weightedVotes";

// H-01: uprawnienia głosującego sprawdzane ponownie pod blokadą wiersza głosowania - odebranie prawa
// głosu, wykluczenie albo zmiana obecności równolegle z oddaniem głosu rozstrzyga się w jednej kolejności.
async function recheckVoter(tx: Prisma.TransactionClient, meetingId: string, userId: string, voteId: string, type: VoteType) {
  const mp = await tx.meetingParticipant.findUnique({
    where: { meetingId_userId: { meetingId, userId } },
    select: { hasVotingRight: true, excludedFromMeeting: true, excludedFromVoteIds: true, attendance: { select: { status: true } } },
  });
  // Głosowanie z zakresem grup albo z miejscami: prawo głosu wyłącznie z migawki otwarcia. Zmiana lub
  // cofnięcie upoważnienia w toku działa od kolejnego głosowania (etap 3/8), więc tu rozstrzyga migawka.
  const v = await tx.vote.findUnique({ where: { id: voteId }, select: { orgUnitIds: true, rosterBound: true } });
  const bound = !!v && (v.orgUnitIds.length > 0 || v.rosterBound);
  const row = bound ? await tx.voteRoster.findFirst({ where: { voteId, userId, hasVotingRight: true }, select: { seatRole: true } }) : null;
  if (!mp || mp.excludedFromMeeting || mp.excludedFromVoteIds.includes(voteId) || (bound && !row) || (!mp.hasVotingRight && row?.seatRole !== "ACTING"))
    throw new Error("NO_RIGHT");
  if (type !== VoteType.QUORUM && mp.attendance?.status !== "PRESENT") throw new Error("NOT_PRESENT");
}

const schema = z.object({
  // dla STANDARD:
  choice: z.nativeEnum(VoteChoice).optional(),
  // STANDARD ważone z podziałem (art. 411³ KSH): część wagi za, przeciw i wstrzymująca się.
  split: z.object({ yes: z.number().int().min(0).max(MAX_WEIGHT), no: z.number().int().min(0).max(MAX_WEIGHT), abstain: z.number().int().min(0).max(MAX_WEIGHT) }).optional(),
  // dla LIST:
  selectedOptionIds: z.array(z.string().max(64)).max(200).optional(),
  // dla PACKAGE: głos na każdą pozycję { optionId, choice }
  packageChoices: z.array(z.object({ optionId: z.string().max(64), choice: z.nativeEnum(VoteChoice) })).max(200).optional(),
  // tajne: przycisk „Obecny” - obecny, nie głosuje (anonimowy licznik secretInvalid)
  invalid: z.boolean().optional(),
  // OPERATOR może oddać głos w imieniu uczestnika (tylko głosowania JAWNE).
  onBehalfUserId: z.string().max(64).optional(),
  // OPERATOR może wyzerować (usunąć) głos uczestnika - tylko jawne (tajne: treść nie jest zapisywana, 409).
  reset: z.boolean().optional(),
  // Identyfikator żądania (ponowienie tego samego żądania = potwierdzenie, bez drugiego głosu)
  // i chwila wyboru po stronie klienta (spóźnione żądanie nie cofa nowszego wyboru).
  requestId: z.string().min(8).max(64).optional(),
  clientAt: z.number().int().positive().optional(),
});

/** Czy żądanie o tym identyfikatorze zostało już przyjęte (karta tajna albo ostatni zapis jawny). */
async function recordedByRequest(voteId: string, userId: string, requestId: string | undefined): Promise<boolean> {
  if (!requestId) return false;
  const [m, b] = await Promise.all([
    prisma.secretBallotMarker.findFirst({ where: { voteId, userId, requestId }, select: { id: true } }),
    prisma.ballot.findFirst({ where: { voteId, userId, lastRequestId: requestId }, select: { id: true } }),
  ]);
  return !!(m || b);
}

/**
 * GET ?requestId=... - stan zapisu własnego głosu po utracie odpowiedzi: czy karta została przyjęta
 * i czy przyjęto właśnie to żądanie. Bez treści wyboru (także w jawnych - karta pobiera ją osobno).
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id: voteId } = await ctx.params;
  const requestId = new URL(req.url).searchParams.get("requestId") ?? undefined;
  const vote = await prisma.vote.findUnique({ where: { id: voteId }, select: { status: true, meetingId: true } });
  if (!vote) return new NextResponse("Not found", { status: 404 });
  const mp = await prisma.meetingParticipant.findUnique({ where: { meetingId_userId: { meetingId: vote.meetingId, userId: session.user.id } }, select: { id: true } });
  if (!mp) return new NextResponse("Forbidden", { status: 403 });
  const uid = session.user.id;
  const [m, b] = await Promise.all([
    prisma.secretBallotMarker.findUnique({ where: { voteId_userId: { voteId, userId: uid } }, select: { requestId: true } }),
    prisma.ballot.findUnique({ where: { voteId_userId: { voteId, userId: uid } }, select: { lastRequestId: true } }),
  ]);
  const voted = !!(m || b);
  const recorded = !!requestId && (m?.requestId === requestId || b?.lastRequestId === requestId);
  return NextResponse.json({ status: vote.status, voted, recorded });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });

  const { id: voteId } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(body);
  if (!parsed.success) return new NextResponse("Bad request", { status: 400 });

  const vote = await prisma.vote.findUnique({
    where: { id: voteId },
    include: { options: true },
  });
  if (!vote) return new NextResponse("Not found", { status: 404 });
  const ownRequest = !parsed.data.onBehalfUserId || parsed.data.onBehalfUserId === session.user.id;
  if (vote.status !== VoteStatus.OPEN) {
    // Ponowienie żądania przyjętego tuż przed zamknięciem: potwierdzenie, nie odmowa.
    if (ownRequest && await recordedByRequest(voteId, session.user.id, parsed.data.requestId))
      return NextResponse.json({ ok: true, duplicate: true });
    return new NextResponse("Głosowanie nie jest otwarte - głos nie został przyjęty.", { status: 409 }); // jak w transakcji: stan, nie błąd danych
  }

  // Ustal użytkownika, w imieniu którego oddajemy głos.
  // Domyślnie - zalogowany. Operator może podać `onBehalfUserId`, ale TYLKO dla głosowań JAWNYCH.
  let targetUserId = session.user.id;
  if (parsed.data.onBehalfUserId && parsed.data.onBehalfUserId !== session.user.id) {
    if (session.user.role !== "OPERATOR") {
      return new NextResponse("Tylko operator może głosować w imieniu uczestnika", { status: 403 });
    }
    // Głos w imieniu - tylko jawne; zerowanie (reset) - także tajne (poniżej).
    if (vote.visibility !== "OPEN" && !parsed.data.reset) {
      return new NextResponse("Głosowanie w imieniu jest możliwe tylko dla głosowań jawnych", { status: 400 });
    }
    // Głos w imieniu - opcja globalna „proxyCast”; zerowanie głosu (korekta) działa zawsze.
    if (!parsed.data.reset && !(await isEnabled("proxyCast")))
      return NextResponse.json({ error: "Funkcja „Głos przez operatora w imieniu uczestnika” jest wyłączona." }, { status: 403 });
    targetUserId = parsed.data.onBehalfUserId;
  }

  // Głos TAJNY nie może być wyzerowany: jego treść nie jest nigdzie zapisywana (brak powiązania
  // osoba -> treść), więc nie wiadomo, co odjąć od liczników. Pomyłka = anulowanie i powtórzenie.
  if (parsed.data.reset && vote.visibility === "SECRET" && vote.type !== VoteType.QUORUM) {
    if (session.user.role !== "OPERATOR") return new NextResponse("Tylko operator", { status: 403 });
    return new NextResponse("Głosu tajnego nie można wyzerować - jego treść nie jest zapisywana. Przy pomyłce anuluj głosowanie i przeprowadź je ponownie.", { status: 409 });
  }

  // C4: operator zeruje głos uczestnika (usuwa ballot i selekcje) - jawne.
  if (parsed.data.reset) {
    if (session.user.role !== "OPERATOR") return new NextResponse("Tylko operator", { status: 403 });
    if (vote.visibility !== "OPEN") return new NextResponse("Zerowanie możliwe tylko dla głosowań jawnych", { status: 400 });
    // Pod tą samą blokadą co zamknięcie (IA-07): zerowanie albo w całości przed policzeniem wyniku,
    // albo odrzucone, gdy głosowanie zostało już zamknięte - zapis głosów zgodny z migawką wyniku.
    try {
      await prisma.$transaction(async (tx) => {
        await lockVoteRow(tx, voteId);
        const cur = await tx.vote.findUnique({ where: { id: voteId }, select: { status: true } });
        if (!cur || cur.status !== VoteStatus.OPEN) throw new Error("NOT_OPEN");
        const existing = await tx.ballot.findUnique({ where: { voteId_userId: { voteId, userId: targetUserId } } });
        if (existing) {
          await tx.ballotSelection.deleteMany({ where: { ballotId: existing.id } });
          await tx.ballot.delete({ where: { id: existing.id } });
        }
      });
    } catch (e) {
      if (e instanceof Error && e.message === "NOT_OPEN")
        return new NextResponse("Głosowanie zostało zamknięte - głosu nie wyzerowano.", { status: 409 });
      throw e;
    }
    publishToMeeting(vote.meetingId, { type: "vote.opened", voteId }); // odświeżenie liczników po wyzerowaniu głosu
    return NextResponse.json({ ok: true, reset: true });
  }

  // sprawdź uczestnictwo i prawo głosu DLA WYBRANEGO UŻYTKOWNIKA (operator lub on-behalf)
  const mp = await prisma.meetingParticipant.findUnique({
    where: { meetingId_userId: { meetingId: vote.meetingId, userId: targetUserId } },
    include: { attendance: true },
  });
  if (!mp) return new NextResponse("Uczestnik nie należy do tego posiedzenia", { status: 403 });
  if (mp.excludedFromMeeting) return new NextResponse("Uczestnik został wykluczony z posiedzenia", { status: 403 });
  const rosterOnly = vote.orgUnitIds.length > 0 || vote.rosterBound;
  const inRoster = rosterOnly ? await prisma.voteRoster.findFirst({ where: { voteId, userId: targetUserId, hasVotingRight: true }, select: { seatRole: true } }) : null;
  // Reprezentant cudzego miejsca: prawo z migawki otwarcia (cofnięcie upoważnienia działa od kolejnego głosowania).
  if (!mp.hasVotingRight && inRoster?.seatRole !== "ACTING") return new NextResponse("Uczestnik nie ma prawa głosu", { status: 403 });
  if (mp.excludedFromVoteIds.includes(voteId))
    return new NextResponse("Uczestnik został wyłączony z tego głosowania", { status: 403 });
  if (rosterOnly) {
    if (!inRoster) return new NextResponse(vote.orgUnitIds.length > 0 ? `Głosują wyłącznie uprawnieni: ${vote.scopeLabel ?? "wybrane grupy"}.` : "Z tego miejsca w tym głosowaniu głosuje inna osoba (członek albo zastępca).", { status: 403 });
  }
  // Dla QUORUM nie wymagamy "PRESENT" - głosowanie kworum SAMO ustala obecność.
  if (vote.type !== VoteType.QUORUM && mp.attendance?.status !== "PRESENT")
    return new NextResponse("Uczestnik musi być obecny, aby głosować", { status: 403 });

  // PIN: jeśli głosowanie wymaga PIN, użytkownik musi być wcześniej autoryzowany.
  // (operator głosujący w imieniu jest zwolniony z PIN-u).
  if (vote.pinRequired && vote.pinCode && !(session.user.role === "OPERATOR" && parsed.data.onBehalfUserId)) {
    const authd = await prisma.votePinAuth.findUnique({
      where: { voteId_userId: { voteId, userId: targetUserId } },
    });
    if (!authd) return new NextResponse("Najpierw wprowadź PIN, aby odblokować głosowanie.", { status: 403 });
  }

  // walidacja danych w zależności od typu
  if (vote.type === VoteType.LIST) {
    const selected = parsed.data.selectedOptionIds ?? [];
    const validIds = new Set(vote.options.map((o) => o.id));
    for (const s of selected) {
      if (!validIds.has(s)) return new NextResponse("Nieznana opcja na liście.", { status: 400 });
    }
    // IA-01: każda kandydatura najwyżej raz (powtórzenie nie może spełnić minimum ani podbić licznika).
    if (new Set(selected).size !== selected.length)
      return new NextResponse("Każdą kandydaturę można wskazać tylko raz.", { status: 400 });
    const min = vote.minSelections ?? 0;
    const max = vote.maxSelections ?? vote.options.length;
    // „Obecny” w tajnym (bez głosu) pomija wymóg minimum.
    const isInvalidVote = vote.visibility === "SECRET" && parsed.data.invalid;
    if (!isInvalidVote && selected.length < min)
      return new NextResponse(`Wybierz co najmniej ${min} opcji`, { status: 400 });
    if (selected.length > max)
      return new NextResponse(`Wybierz co najwyżej ${max} opcji`, { status: 400 });
  } else if (vote.type === VoteType.PACKAGE) {
    const choices = parsed.data.packageChoices ?? [];
    const validIds = new Set(vote.options.map((o) => o.id));
    for (const ch of choices) {
      if (!validIds.has(ch.optionId)) return new NextResponse("Nieznana pozycja pakietu.", { status: 400 });
    }
    // IA-01: na każdą pozycję najwyżej jeden głos (tajne liczniki rosną o 1 na element).
    const uniquePositions = new Set(choices.map((c) => c.optionId));
    if (uniquePositions.size !== choices.length)
      return new NextResponse("Na każdą pozycję pakietu można oddać tylko jeden głos.", { status: 400 });
    // Wymóg oddania na wszystkie pozycje (chyba że „Obecny” w tajnym) - porównanie zbiorów.
    const isInvalidVote = vote.visibility === "SECRET" && parsed.data.invalid;
    if (!isInvalidVote && vote.requireAllPositions && uniquePositions.size !== vote.options.length)
      return new NextResponse("Oddaj głos na wszystkie pozycje pakietu.", { status: 400 });
  } else if (vote.type === VoteType.QUORUM) {
    // dla kworum zawsze zapisujemy YES (obecny)
    parsed.data.choice = "YES";
  } else {
    // STANDARD: wymagamy wyboru, chyba że to „Obecny” w tajnym (invalid) albo podział głosów
    if (!parsed.data.choice && !parsed.data.split && !(vote.visibility === "SECRET" && parsed.data.invalid))
      return new NextResponse("Brak wyboru (za / przeciw / wstrzymuję się)", { status: 400 });
  }

  // Rozdz. 24: waga z migawki otwarcia (zastępca i upoważniony - waga miejsca). Podział głosów
  // tylko w głosowaniu, które na niego pozwala; cała waga na jedną odpowiedź = zwykły głos.
  const weighted = vote.weighted && vote.type === VoteType.STANDARD;
  let weight = 1;
  let split: { yes: number; no: number; abstain: number } | null = null;
  if (weighted) {
    const row = await prisma.voteRoster.findFirst({ where: { voteId, userId: targetUserId, hasVotingRight: true }, select: { weight: true } });
    weight = Math.max(1, row?.weight ?? 1);
  }
  if (parsed.data.split && !parsed.data.invalid) {
    if (!weighted || !vote.splitVoting) return new NextResponse("W tym głosowaniu nie można dzielić głosów.", { status: 400 });
    const err = splitError(weight, parsed.data.split);
    if (err) return new NextResponse(err, { status: 400 });
    const sp = parsed.data.split;
    const whole = sp.yes === weight ? "YES" : sp.no === weight ? "NO" : sp.abstain === weight ? "ABSTAIN" : null;
    if (whole) parsed.data.choice = whole;
    else { split = sp; parsed.data.choice = undefined; }
  }

  // "Pierwszy głos ostateczny" - gdy włączone (osobno jawne/tajne), po oddaniu głosu
  // nie można go zmienić. Operator głosujący w imieniu NIE podlega blokadzie (może korygować).
  let finalLock = false;
  if (session.user.role !== "OPERATOR" || !parsed.data.onBehalfUserId) {
    const settings = await prisma.settings.findUnique({ where: { id: "singleton" } });
    const isSecret = vote.visibility === "SECRET";
    // Ustawienie per głosowanie (firstVoteFinal) ma pierwszeństwo nad globalnym.
    const globalLock = isSecret ? settings?.firstVoteFinalSecret : settings?.firstVoteFinalOpen;
    finalLock = !!(vote.firstVoteFinal != null ? vote.firstVoteFinal : globalLock) && vote.type !== VoteType.QUORUM;
    // Szybka odpowiedź; rozstrzygające sprawdzenie jest niżej, pod blokadą wiersza głosowania (IA-02).
    if (finalLock) {
      const alreadyVoted = isSecret
        ? await prisma.secretBallotMarker.findUnique({ where: { voteId_userId: { voteId, userId: targetUserId } } })
        : await prisma.ballot.findUnique({ where: { voteId_userId: { voteId, userId: targetUserId } } });
      if (alreadyVoted && await recordedByRequest(voteId, targetUserId, parsed.data.requestId))
        return NextResponse.json({ ok: true, duplicate: true, ...(isSecret ? { secret: true } : {}) });
      if (alreadyVoted)
        return new NextResponse(vote.boothMode
          ? "Głos został już przyjęty. Ponowne wysłanie nie zmienia wyniku."
          : "Głos został już oddany i nie można go zmienić", { status: 409 });
    }
  }

  // ── GŁOSOWANIE TAJNE: zapis bez powiązania kto→co ──────────────────
  if (vote.visibility === "SECRET" && vote.type !== VoteType.QUORUM) {
    try {
      await prisma.$transaction(async (tx) => {
        // Blokada współdzielona: głosy przyjmowane równolegle; zamknięcie oraz udostępnianie/cofanie
        // karty (tryb kotarkowy) czekają na głosy w toku - stan sprawdzamy dopiero pod blokadą.
        // Liczniki zwiększane na końcu transakcji: wiersz licznika zajęty tylko do jej zatwierdzenia.
        await lockVoteForCast(tx, voteId);
        const cur = await tx.vote.findUnique({ where: { id: voteId }, select: { status: true, boothMode: true, boothUserId: true } });
        if (!cur || cur.status !== VoteStatus.OPEN) throw new Error("NOT_OPEN");
        await recheckVoter(tx, vote.meetingId, targetUserId, voteId, vote.type);
        const existingMarker = await tx.secretBallotMarker.findUnique({
          where: { voteId_userId: { voteId, userId: targetUserId } },
        });
        if (existingMarker && parsed.data.requestId && existingMarker.requestId === parsed.data.requestId) throw new Error("DUPLICATE");
        if (existingMarker) throw new Error("ALREADY_VOTED");
        // Tryb kotarkowy: głos przyjmujemy wyłącznie od osoby, której operator właśnie udostępnił kartę.
        if (cur.boothMode && cur.boothUserId !== targetUserId) throw new Error("NO_BOOTH_ACCESS");
        // Tylko znacznik „oddał kartę” - treść głosu nie jest zapisywana nigdzie (H-02).
        await tx.secretBallotMarker.create({ data: { voteId, userId: targetUserId, requestId: parsed.data.requestId ?? null } });

        if (vote.type === VoteType.PACKAGE) {
          // Tajny pakiet: anonimowe liczniki per pozycja (bez wiązania kto→co).
          const choices = parsed.data.packageChoices ?? [];
          if (parsed.data.invalid) {
            await tx.vote.update({ where: { id: voteId }, data: { secretInvalid: { increment: 1 } } });
          } else {
            for (const pc of choices) {
              const data =
                pc.choice === "YES" ? { secretYes: { increment: 1 } }
                : pc.choice === "NO" ? { secretNo: { increment: 1 } }
                : { secretAbstain: { increment: 1 } };
              await tx.voteOption.update({ where: { id: pc.optionId }, data });
            }
          }
        } else if (vote.type === VoteType.LIST) {
          // Tajna lista: inkrementujemy anonimowy licznik per wybrana opcja.
          const selected = parsed.data.selectedOptionIds ?? [];
                    if (parsed.data.invalid || selected.length === 0) {
            // „Obecny” (bez głosu): tylko licznik obecnych niegłosujących.
            await tx.vote.update({ where: { id: voteId }, data: { secretInvalid: { increment: 1 } } });
          } else {
            await tx.voteOption.updateMany({
              where: { voteId, id: { in: selected } },
              data: { secretCount: { increment: 1 } },
            });
          }
        } else if (split) {
          // Tajne ważone z podziałem: wyłącznie anonimowe sumy wag (liczba osób z markerów).
          await tx.vote.update({ where: { id: voteId }, data: { secretYesW: { increment: split.yes }, secretNoW: { increment: split.no }, secretAbstainW: { increment: split.abstain } } });
        } else {
          // Tajne STANDARD: jeden z liczników zbiorczych (ważone - także suma wag).
          const field =
            parsed.data.invalid ? "secretInvalid"
            : parsed.data.choice === "YES" ? "secretYes"
            : parsed.data.choice === "NO" ? "secretNo"
            : parsed.data.choice === "ABSTAIN" ? "secretAbstain"
            : null;
          if (!field) throw new Error("NO_CHOICE");
          await tx.vote.update({
            where: { id: voteId },
            data: { [field]: { increment: 1 }, ...(weighted && field !== "secretInvalid" ? { [`${field}W`]: { increment: weight } } : {}) },
          });
        }
        // Tryb kotarkowy: zwolnienie kabiny w tej samej transakcji co przyjęcie głosu.
        if (cur.boothMode) {
          await tx.vote.update({ where: { id: voteId }, data: { boothUserId: null, boothGrantedAt: null } });
        }
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (msg === "DUPLICATE" || (msg === "NOT_OPEN" && await recordedByRequest(voteId, targetUserId, parsed.data.requestId)))
        return NextResponse.json({ ok: true, secret: true, duplicate: true });
      const unique = e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
      // Równoległe ponowienie tego samego żądania: drugie trafia na unikalny znacznik.
      if (unique && await recordedByRequest(voteId, targetUserId, parsed.data.requestId))
        return NextResponse.json({ ok: true, secret: true, duplicate: true });
      const duplicate = msg === "ALREADY_VOTED" || unique;
      if (duplicate)
        return new NextResponse(vote.boothMode
          ? "Głos został już przyjęty. Ponowne wysłanie nie zmienia wyniku."
          : "W głosowaniu tajnym głos jest jednorazowy i anonimowy - nie można go zmienić ani cofnąć.", { status: 409 });
      if (msg === "NO_BOOTH_ACCESS")
        return new NextResponse("Karta do głosowania nie jest Ci teraz udostępniona. Poczekaj na wywołanie przez operatora.", { status: 403 });
      if (msg === "NOT_OPEN")
        return new NextResponse("Głosowanie zostało zamknięte - głos nie został przyjęty.", { status: 409 });
      if (msg === "NO_CHOICE")
        return new NextResponse("Brak wyboru", { status: 400 });
      if (msg === "NO_RIGHT")
        return new NextResponse("Uczestnik nie ma prawa głosu w tym głosowaniu.", { status: 403 });
      if (msg === "NOT_PRESENT")
        return new NextResponse("Uczestnik musi być obecny, aby głosować", { status: 403 });
      return new NextResponse("Błąd zapisu głosu", { status: 500 });
    }
    publishCastToMeeting(vote.meetingId, { type: "vote.cast", voteId });
    publishToMeeting(vote.meetingId, { type: "vote.cast", voteId, userId: targetUserId });
    // BF-03: automatyczne zamknięcie obejmuje także głosowania tajne (ten sam warunek co w jawnych).
    await autoCloseIfAllVoted(voteId).catch((e) => console.error(`[głosowanie] automatyczne zamknięcie nieudane: ${safeErrorText(e)}`));
    return NextResponse.json({ ok: true, secret: true });
  }

  // ── GŁOSOWANIE JAWNE / KWORUM: zapis z powiązaniem (Ballot) ────────
  // upsert ballota - wraz z usunięciem starych selections (dla list-vote)
  const write = () => prisma.$transaction(async (tx) => {
    // Pod blokadą współdzieloną: głos nie może wejść po zamknięciu (zamknięcie liczy wynik pod blokadą wyłączną).
    await lockVoteForCast(tx, voteId);
    const cur = await tx.vote.findUnique({ where: { id: voteId }, select: { status: true } });
    if (!cur || cur.status !== VoteStatus.OPEN) throw new Error("NOT_OPEN");
    await recheckVoter(tx, vote.meetingId, targetUserId, voteId, vote.type);
    // Dla QUORUM: oznacz uczestnika jako obecnego (główny sens głosowania kworum).
    if (vote.type === VoteType.QUORUM) {
      await applyAttendance(tx, { meetingId: vote.meetingId, participantId: mp.id, userId: targetUserId, present: true, source: "QUORUM", byUserId: session.user.id });
    }

    const existing = await tx.ballot.findUnique({
      where: { voteId_userId: { voteId, userId: targetUserId } },
    });
    // Ponowienie tego samego żądania: bez zmian. Spóźnione starsze żądanie: nie cofa nowszego wyboru.
    if (existing && parsed.data.requestId && existing.lastRequestId === parsed.data.requestId) throw new Error("DUPLICATE");
    if (existing && parsed.data.clientAt && existing.lastClientAt && parsed.data.clientAt < existing.lastClientAt.getTime()) throw new Error("STALE");
    // IA-02: „pierwszy głos ostateczny” rozstrzygany pod blokadą - równoległe żądanie nie zmieni głosu.
    if (existing && finalLock) throw new Error("FINAL");

    // Snapshot personaliów (imię, nazwisko, klub) w chwili oddania głosu - punkt 21.
    const voter = await tx.user.findUnique({
      where: { id: targetUserId },
      include: { group: true },
    });
    const snapshot = {
      voterFirstName: voter?.firstName ?? null,
      voterLastName: voter?.lastName ?? null,
      voterClubName: voter?.group?.name ?? null,
      voterClubShort: voter?.group?.shortName ?? null,
      lastRequestId: parsed.data.requestId ?? null,
      // Korekta operatora: chwila serwera (późniejsze ponowienie starszego żądania jej nie cofnie).
      lastClientAt: new Date(ownRequest && parsed.data.clientAt ? Math.min(parsed.data.clientAt, Date.now() + 60_000) : Date.now()),
      // Głosowanie ważone: waga z migawki i ewentualny podział (choice = null).
      weight: weighted ? weight : null,
      splitYes: split ? split.yes : null,
      splitNo: split ? split.no : null,
      splitAbstain: split ? split.abstain : null,
    };

    if (existing) {
      // wyczyść stare zaznaczenia
      await tx.ballotSelection.deleteMany({ where: { ballotId: existing.id } });
      await tx.ballot.update({
        where: { id: existing.id },
        data: {
          choice: (vote.type === VoteType.LIST || vote.type === VoteType.PACKAGE || split) ? null : parsed.data.choice,
          updatedAt: new Date(),
          ...snapshot,
          selections: vote.type === VoteType.LIST
            ? { create: (parsed.data.selectedOptionIds ?? []).map((optionId) => ({ optionId })) }
            : vote.type === VoteType.PACKAGE
            ? { create: (parsed.data.packageChoices ?? []).map((pc) => ({ optionId: pc.optionId, choice: pc.choice })) }
            : undefined,
        },
      });
    } else {
      await tx.ballot.create({
        data: {
          voteId,
          userId: targetUserId,
          choice: (vote.type === VoteType.LIST || vote.type === VoteType.PACKAGE || split) ? null : parsed.data.choice,
          ...snapshot,
          selections: vote.type === VoteType.LIST
            ? { create: (parsed.data.selectedOptionIds ?? []).map((optionId) => ({ optionId })) }
            : vote.type === VoteType.PACKAGE
            ? { create: (parsed.data.packageChoices ?? []).map((pc) => ({ optionId: pc.optionId, choice: pc.choice })) }
            : undefined,
        },
      });
    }
  });
  try {
    // Równoległe żądania tej samej osoby: drugie trafia na unikalny wiersz karty; ponowienie widzi już pierwsze.
    await write().catch((e) => (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" ? write() : Promise.reject(e)));
  } catch (e) {
    if (e instanceof Error && (e.message === "DUPLICATE" || e.message === "STALE"))
      return NextResponse.json({ ok: true, duplicate: true });
    if (e instanceof Error && e.message === "NOT_OPEN") {
      if (await recordedByRequest(voteId, targetUserId, parsed.data.requestId)) return NextResponse.json({ ok: true, duplicate: true });
      return new NextResponse("Głosowanie zostało zamknięte - głos nie został przyjęty.", { status: 409 });
    }
    if (e instanceof Error && e.message === "FINAL")
      return new NextResponse("Głos został już oddany i nie można go zmienić", { status: 409 });
    if (e instanceof Error && e.message === "NO_RIGHT")
      return new NextResponse("Uczestnik nie ma prawa głosu w tym głosowaniu.", { status: 403 });
    if (e instanceof Error && e.message === "NOT_PRESENT")
      return new NextResponse("Uczestnik musi być obecny, aby głosować", { status: 403 });
    throw e;
  }

  // świadomie NIE robimy audit dla każdego cast - to ginie w wolumenie.
  // sumę castów audytujemy na zamknięciu (VOTE_CLOSED).

  // Liczniki u obsługi (zdarzenia łączone) i stan u samej osoby (inne urządzenie, głos w jej imieniu).
  publishCastToMeeting(vote.meetingId, { type: "vote.cast", voteId });
  publishToMeeting(vote.meetingId, { type: "vote.cast", voteId, userId: targetUserId });
  // Przełącznik posiedzenia: zamknięcie, gdy zagłosowali wszyscy obecni uprawnieni.
  // Głos jest już zapisany - błąd automatycznego zamknięcia nie może wyglądać jak odrzucenie głosu.
  await autoCloseIfAllVoted(voteId).catch((e) => console.error(`[głosowanie] automatyczne zamknięcie nieudane: ${safeErrorText(e)}`));
  return NextResponse.json({ ok: true });
}
