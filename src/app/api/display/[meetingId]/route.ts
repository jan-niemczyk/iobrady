import { readResultWeights } from "@/lib/weightedVotes";
import { seatLabel } from "@/lib/seats";
import { getFeatures } from "@/lib/features";
import { prisma } from "@/lib/db";
import { decisionFor, optionDecisionFor } from "@/lib/resultAudience";
import { groupOfItem, jointGroups, listMatches } from "@/lib/jointDiscussion";
import { NextResponse } from "next/server";
import { comparePl } from "@/lib/sortPl";
import { resolveBoardLogo } from "@/lib/board";
import { readSnapshot } from "@/lib/roomPlanServer";
import { seatNumbers, seatStates, type PlanDetail } from "@/lib/roomPlan";
import { secretTallyHidden } from "@/lib/secretTally";
import { majorityThreshold, voteBases } from "@/lib/voteBases";
import { canViewDisplay, presentedDisplayToken } from "@/lib/displayAccess";
import { getDisplayCache, setDisplayCache } from "@/lib/displayCache";
import { appVersion } from "@/lib/appVersion";
import { rateLimit } from "@/lib/rateLimit";
import { clientIp } from "@/lib/clientIp";

export const dynamic = "force-dynamic";

/**
 * Endpoint widoku prezentacyjnego (ekrany świetlne, nakładka OBS).
 * Dostęp: token ekranu (Meeting.displayToken) albo sesja operatora / uczestnika posiedzenia (SA-07).
 *
 * Respektuje `Meeting.displayMode`:
 *  - AUTO            → automatyczne wybranie stanu na podstawie aktualnego głosowania/punktu
 *  - DEFAULT         → ekran domyślny (nazwa posiedzenia)
 *  - PINNED_AGENDA   → konkretny punkt agendy
 *  - PINNED_VOTE     → wyniki konkretnego głosowania
 *  - MESSAGE         → komunikat tekstowy operatora
 *  - SPEAKER_LIST    → lista mówców aktualnego punktu
 *  - BLANK           → pusty ekran
 *
 * Nigdy nie zwraca: imiennej listy głosów dla tajnych, ballotów indywidualnych.
 */
const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(req: Request, ctx: { params: Promise<{ meetingId: string }> }) {
  const { meetingId } = await ctx.params;
  // Limit per IP - ekrany odpytują co 1,5 s (ok. 40/min); 900/min wystarcza na wiele ekranów
  // i podglądów za jednym publicznym IP sali.
  if (!rateLimit(`display:${clientIp(req.headers)}`, 900, 60_000))
    return new NextResponse("Zbyt wiele żądań", { status: 429, headers: { ...NO_STORE, "Retry-After": "10" } });
  // SA-07: token ekranu (link / ciasteczko) albo sesja operatora / uczestnika posiedzenia.
  const token = presentedDisplayToken(new URL(req.url), req.headers.get("cookie"), meetingId);
  if (!(await canViewDisplay(meetingId, token))) return new NextResponse("Not found", { status: 404, headers: NO_STORE });
  const cached = getDisplayCache(meetingId);
  if (cached) return new NextResponse(cached, { headers: { "Content-Type": "application/json", ...NO_STORE } });
  const body = await buildDisplayPayload(meetingId);
  if (!body) return new NextResponse("Not found", { status: 404, headers: NO_STORE });
  const json = JSON.stringify(body);
  setDisplayCache(meetingId, json);
  return new NextResponse(json, { headers: { "Content-Type": "application/json", ...NO_STORE } });
}

async function buildDisplayPayload(meetingId: string) {
  const features = await getFeatures();
  const m = await prisma.meeting.findUnique({
    where: { id: meetingId },
    include: {
      currentAgendaItem: true,
      votes: {
        orderBy: { openedAt: "desc" },
        take: 10,
        include: {
          options: { orderBy: { order: "asc" } },
          // Liczba oddanych głosów w trakcie - aktualizuje się na żywo (resultCastCount jest snapshotem przy zamknięciu)
          _count: { select: { ballots: true, secretMarkers: true } },
        },
      },
      speakerLists: {
        include: {
          entries: {
            include: { user: { include: { group: true } } },
            orderBy: { order: "asc" },
          },
        },
      },
    },
  });
  if (!m) return null;
  // Tablica imienna wymaga licznika oddanych głosów (dane sprzed tej zasady też).
  if (!m.displayShowCastCount) m.displayShowByName = false;

  const settings = await prisma.settings.findUnique({ where: { id: "singleton" } });
  const groupsEnabled = settings?.groupsEnabled !== false;

  // Liczba uprawnionych / obecnych - plus voters listy do imiennych wyników i listy obecności
  const participants = await prisma.meetingParticipant.findMany({
    where: { meetingId, hasVotingRight: true },
    include: { attendance: true, user: { include: { group: true } } },
  });
  const eligibleCount = participants.length;
  const presentCount = participants.filter((p) => p.attendance?.status === "PRESENT").length;

  // Sortujemy po polsku w JS - Postgres bez polskiego collation umieszcza Ł, Ó itd.
  // za literą Z (kolejność bajtowa). comparePl daje poprawną kolejność alfabetyczną.
  const sortedParticipants = [...participants].sort((a, b) => {
    const byLast = comparePl(a.user.lastName, b.user.lastName);
    return byLast !== 0 ? byLast : comparePl(a.user.firstName, b.user.firstName);
  });

  // Gdy trwa sprawdzenie obecności, stan „present" bierzemy z migawki (nie z bieżącej Attendance),
  // bo bieżąca lista jest nadpisywana dopiero przy zamknięciu sprawdzenia.
  let checkPresence: Map<string, boolean> | null = null;
  let attendanceCheckOpen = false;
  if (m.activeAttendanceCheckId) {
    const chk = await prisma.attendanceCheck.findUnique({
      where: { id: m.activeAttendanceCheckId },
      select: { kind: true, status: true, entries: { select: { userId: true, present: true } } },
    });
    if (chk && chk.status === "OPEN") {
      checkPresence = new Map(chk.entries.map((e) => [e.userId, e.present]));
      // Kworum ma własny widok głosowania; zwykłe sprawdzenie (CONFIRMATION) -> ekran listy obecności w AUTO.
      attendanceCheckOpen = chk.kind === "CONFIRMATION";
    }
  }

  const voters = sortedParticipants.map((p) => ({
    id: p.userId,
    name: `${p.user.lastName} ${p.user.firstName}`,
    present: checkPresence ? (checkPresence.get(p.userId) ?? false) : (p.attendance?.status === "PRESENT"),
    groupShort: groupsEnabled ? (p.user.group?.shortName ?? null) : null,
    excluded: p.excludedFromMeeting,
    // formy żeńskie określeń na tablicy (obecna / nieobecna)
    female: p.user.femaleForms,
  }));

  const activeVote = m.votes.find((v) => v.status === "OPEN") ?? null;
  // Ostatnie zamknięte, ale tylko jeśli operator nie zdjął go z auto.
  const dismissedSet = new Set(m.displayDismissedVoteIds);
  const lastClosed = m.votes.find((v) => v.status === "CLOSED" && !dismissedSet.has(v.id)) ?? null;

  // Wpięty (PINNED) punkt agendy
  const pinnedAgendaItem = m.displayPinnedAgendaItemId
    ? await prisma.agendaItem.findUnique({ where: { id: m.displayPinnedAgendaItemId } })
    : null;

  // Wpięte (PINNED) głosowanie
  const pinnedVote = m.displayPinnedVoteId
    ? await prisma.vote.findUnique({
        where: { id: m.displayPinnedVoteId },
        include: {
          options: { orderBy: { order: "asc" } },
          _count: { select: { ballots: true, secretMarkers: true } },
        },
      })
    : null;

  // Imienne ballots (tylko dla głosowań JAWNYCH, gdy operator włączył opcję displayShowByName)
  // - operator wyłącza/włącza checkboxem w panelu sterowania.
  // Dla SECRET ZAWSZE ukryte (nie wolno ujawnić).
  let liveBallots: { userId: string; userName: string; choice: string | null }[] | undefined;
  // Lista nazwisk do TABLICY - domyślnie bieżąca, ale dla wyświetlanego głosowania
  // nadpisujemy ją migawką składu z chwili otwarcia (roster), żeby stare głosowania
  // pokazywały skład sprzed dodania nowych uczestników. Kluby z migawki.
  let boardVoters = voters;
  const targetVote = activeVote ?? pinnedVote ?? lastClosed;
  if (targetVote) {
    const roster = await prisma.voteRoster.findMany({
      where: { voteId: targetVote.id },
      orderBy: { order: "asc" },
    });
    if (roster.length > 0) {
      const femaleIds = new Set((await prisma.user.findMany({
        where: { id: { in: roster.map((r) => r.userId).filter((x): x is string => !!x) }, femaleForms: true },
        select: { id: true },
      })).map((u) => u.id));
      // Miejsce członka i zastępcy: na tablicy wyłącznie osoba głosująca z miejsca.
      boardVoters = roster.filter((r) => r.seatRole !== "REPLACED" && r.seatRole !== "IDLE").map((r) => ({
        id: r.userId ?? r.id,
        // Etap 3: osoba głosująca z cudzego miejsca - z informacją o reprezentacji.
        name: `${r.lastName} ${r.firstName}${r.seatRole === "ACTING" && targetVote.visibility !== "SECRET" && seatLabel(r.seatKind, r.seatPartnerName) ? ` (${seatLabel(r.seatKind, r.seatPartnerName)})` : ""}`,
        present: r.present,
        groupShort: groupsEnabled ? (r.clubShort ?? null) : null,
        excluded: false,
        female: !!r.userId && femaleIds.has(r.userId),
      }));
    }
  }
  if (m.displayShowByName) {
    if (targetVote && targetVote.visibility !== "SECRET") {
      const ballots = await prisma.ballot.findMany({
        where: { voteId: targetVote.id },
        select: { userId: true, choice: true },
      });
      const nameByUser = new Map(boardVoters.map((v) => [v.id, v.name]));
      liveBallots = ballots
        .filter((b) => b.userId != null && nameByUser.has(b.userId))
        .map((b) => ({
          userId: b.userId as string,
          userName: nameByUser.get(b.userId as string) ?? "",
          choice: b.choice as string | null,
        }));
    }
  }

  // Licznik „Oddało głos” wyłączony ma pierwszeństwo (rozdz. 18.5): w trakcie głosowania ekran nie
  // dostaje listy oddanych głosów, z której dałoby się odtworzyć ich liczbę.
  if (targetVote?.status === "OPEN" && !m.displayShowCastCount) liveBallots = undefined;

  // Plan sali podczas głosowania jawnego (rozdz. 18.2, 18.5). Serwer wylicza wyłącznie dozwolone
  // stany miejsc (bez osób); dla tajnego, kworum i równoległych głosowań komisji - widok standardowy.
  const roomPlan = await (async () => {
    if (!settings?.roomPlanEnabled || !m.displayRoomPlan || !features.roomPlan) return null;
    const pv = activeVote ?? pinnedVote;
    if (!pv || pv.visibility === "SECRET" || pv.type === "QUORUM") return null;
    if (pv.batchId && m.votes.filter((v) => v.batchId === pv.batchId && (v.status === "OPEN" || v.status === "CLOSED")).length > 1) return null;
    const open = pv.status === "OPEN";
    if (!open && (pv.status !== "CLOSED" || pv.type !== "STANDARD")) return null;
    const snap = readSnapshot((pv as { roomPlanSnapshot?: unknown }).roomPlanSnapshot);
    if (!snap) return null;
    const base = { voteId: pv.id, tiles: m.displayPlanTiles, scale: m.displayPlanScale, dot: m.displayPlanDot, numbers: m.displayPlanNumbers, tables: m.displayPlanTables };
    // Licznik wyłączony: plan ukryty przez cały czas trwania głosowania, bez danych miejsc.
    if (open && !m.displayShowCastCount) return { ...base, hidden: true as const };
    const detail: PlanDetail = open
      ? (pv.type === "STANDARD" && m.displayShowByName && m.displayShowIndividualVotes ? "CHOICES" : m.displayShowByName ? "PARTICIPATION" : "PRESENCE")
      : (m.displayShowByName && !m.displaySummaryAfterClose ? "CHOICES" : "PRESENCE");
    const roster = await prisma.voteRoster.findMany({ where: { voteId: pv.id }, select: { userId: true, hasVotingRight: true, present: true, excludedFromVote: true, seatRole: true, seatOwnerUserId: true } });
    // Rozdz. 4 i etap 3: zastępca albo upoważniony głosujący z miejsca członka bez własnego miejsca - stan na miejscu członka.
    const assignment: Record<string, string> = { ...snap.seats };
    const acting = roster.filter((r) => r.seatRole === "ACTING" && r.userId).map((r) => r.userId as string);
    if (acting.length) {
      const seated = new Set(Object.values(assignment));
      // Właściciel miejsca z migawki; starsze migawki - z bieżącego przypisania zastępcy.
      const owners = new Map(roster.filter((r) => r.seatRole === "ACTING" && r.userId && r.seatOwnerUserId).map((r) => [r.userId as string, r.seatOwnerUserId as string]));
      const pairs = await prisma.meetingParticipant.findMany({ where: { meetingId: pv.meetingId, userId: { in: acting } }, select: { userId: true, deputyForUserId: true, proxySeatUserId: true } });
      for (const d of pairs) {
        const owner = owners.get(d.userId) ?? d.deputyForUserId ?? d.proxySeatUserId;
        if (!owner || seated.has(d.userId)) continue;
        for (const [sid, uid] of Object.entries(assignment)) if (uid === owner) assignment[sid] = d.userId;
      }
    }
    const ballots = detail === "PRESENCE" ? new Map<string, string | null>() : new Map(
      (await prisma.ballot.findMany({ where: { voteId: pv.id }, select: { userId: true, choice: true } }))
        .filter((b) => b.userId).map((b) => [b.userId as string, detail === "CHOICES" ? (b.choice as string | null) : null]),
    );
    const seats = snap.items.filter((i) => i.k === "seat");
    const nums = seatNumbers(snap.items);
    const states = seatStates(seats.map((s) => s.id), assignment, roster, ballots, detail);
    return {
      ...base, hidden: false as const, detail,
      seats: seats.map((s, i) => ({ x: Math.round(s.x * 10) / 10, y: Math.round(s.y * 10) / 10, n: nums.get(s.id) ?? "", st: states[i] })),
      desks: snap.items.filter((i) => i.k === "desk" || i.k === "oval").map((d) => ({ k: d.k, x: d.x, y: d.y, w: d.w, h: d.h, a: d.a, ring: !!d.ring })),
    };
  })();
  // Plan zastępuje tablicę imienną: ekran nie potrzebuje wtedy głosów imiennych.
  if (roomPlan) liveBallots = undefined;

  // Lista mówców aktywnego punktu
  // Dyskusja łączna: lista punktu prowadzącego i oznaczenie "Pkt 1, 2 i 5 porz. obrad".
  const allJoint = await jointGroups(prisma, meetingId);
  // Prowadzony blok głosowań: podświetlony jest punkt, w ramach którego trwa albo będzie otwierane
  // kolejne głosowanie (otwarte, wskazane przez obsługę albo pierwsze dostępne). Tylko punkt - bez
  // tytułu i karty głosowania.
  const shownItem = await (async () => {
    if (!(await getFeatures()).voteBlocks) return m.currentAgendaItem;
    const blk = await prisma.voteSeries.findFirst({ where: { meetingId, kind: "SERIES", state: "ACTIVE" }, select: { id: true, focusVoteId: true } });
    if (!blk) return m.currentAgendaItem;
    const bv = await prisma.vote.findMany({ where: { seriesId: blk.id }, orderBy: [{ seriesPos: "asc" }, { createdAt: "asc" }], select: { id: true, status: true, skippedAt: true, agendaItemId: true } });
    const pick = bv.find((v) => v.status === "OPEN") ?? bv.find((v) => v.id === blk.focusVoteId && v.status === "READY") ?? bv.find((v) => v.status === "READY" && !v.skippedAt);
    if (!pick?.agendaItemId || pick.agendaItemId === m.currentAgendaItemId) return m.currentAgendaItem;
    return (await prisma.agendaItem.findUnique({ where: { id: pick.agendaItemId } })) ?? m.currentAgendaItem;
  })();
  const joint = shownItem?.separateDiscussion ? null : groupOfItem(allJoint, shownItem?.id ?? null);
  const jointItems = (g: NonNullable<typeof joint>) => g.items.map((i) => ({ number: i.unnumbered ? null : i.number, title: i.title }));
  const cur = m.currentAgendaItem;
  // Pytania przed głosowaniem (opcja): otwarte zapisy albo trwająca kolejka mają pierwszeństwo przed
  // listą dyskusji punktu - ekran pokazuje kolejkę, mówcę i czas. Kontekst: punkt głosowania (bez tytułu).
  const qList = features.preVoteQuestions
    ? m.speakerLists.find((sl) => sl.kind === "QUESTIONS" && (sl.questionsOpen || sl.entries.some((e) => e.status === "SPEAKING" || e.status === "WAITING"))) ?? null
    : null;
  const qItem = qList?.voteId ? (await prisma.vote.findUnique({ where: { id: qList.voteId }, select: { agendaItem: { select: { number: true, title: true, unnumbered: true } } } }))?.agendaItem ?? null : null;
  const activeSpeakerList = qList ?? (cur ? m.speakerLists.find((sl) => sl.kind !== "QUESTIONS" && listMatches(sl, cur)) ?? null : null);


  // Wyniki pakietu per pozycja. Jawne w trakcie - z bieżących ballotów (głosowanie jawne jest jawne),
  // po zamknięciu - snapshoty result*. Tajne: rozkład dopiero po ZAMKNIĘCIU (SA-01) - wcześniej
  // (otwarte, przerwane, anulowane) same zera, bez względu na tryb kotarkowy.
  const packageLiveResults = async (voteId: string, isSecret: boolean, status: string) => {
    const opts = await prisma.voteOption.findMany({ where: { voteId }, orderBy: { order: "asc" } });
    if (isSecret || status !== "OPEN") {
      const hidden = secretTallyHidden({ visibility: isSecret ? "SECRET" : "OPEN", status });
      return opts.map((o) => ({
        id: o.id, label: o.label, positionNumber: o.positionNumber, description: o.description,
        yes: hidden ? 0 : (o.resultYes ?? o.secretYes),
        no: hidden ? 0 : (o.resultNo ?? o.secretNo),
        abstain: hidden ? 0 : (o.resultAbstain ?? o.secretAbstain),
        passed: hidden ? null : optionDecisionFor("PACKAGE", o, "OTHER"),
      }));
    }
    // Jawne na żywo: zlicz z selections.
    const sels = await prisma.ballotSelection.findMany({
      where: { ballot: { voteId }, optionId: { in: opts.map((o) => o.id) } },
      select: { optionId: true, choice: true },
    });
    const agg = new Map<string, { yes: number; no: number; abstain: number }>();
    for (const o of opts) agg.set(o.id, { yes: 0, no: 0, abstain: 0 });
    for (const s of sels) {
      const a = agg.get(s.optionId); if (!a || !s.choice) continue;
      if (s.choice === "YES") a.yes++; else if (s.choice === "NO") a.no++; else a.abstain++;
    }
    return opts.map((o) => ({
      id: o.id, label: o.label, positionNumber: o.positionNumber, description: o.description,
      ...(agg.get(o.id) ?? { yes: 0, no: 0, abstain: 0 }), passed: optionDecisionFor("PACKAGE", o, "OTHER"),
    }));
  };

  // Prekalkulacja pakietowych wyników dla widocznych głosowań (na żywo).
  const packageResultsMap = new Map<string, Awaited<ReturnType<typeof packageLiveResults>>>();
  for (const v of [activeVote, lastClosed, pinnedVote]) {
    if (v && v.type === "PACKAGE") {
      packageResultsMap.set(v.id, await packageLiveResults(v.id, v.visibility === "SECRET", v.status));
    }
  }

  const voteResponse = (v: NonNullable<typeof pinnedVote | typeof activeVote | typeof lastClosed>) => {
    const eligible = v.resultEligibleCount ?? eligibleCount;
    const present = v.resultPresentCount ?? presentCount;
    const isSecret = v.visibility === "SECRET";
    const counts = (v as { _count?: { ballots: number; secretMarkers: number } })._count;
    // Liczba oddanych na żywo: tajne → markery, jawne → ballots. Po zamknięciu → snapshot.
    const liveCast = isSecret ? (counts?.secretMarkers ?? 0) : (counts?.ballots ?? 0);
    // Licznik „Oddało głos” wyłączony: w trakcie głosowania ekran nie dostaje liczby oddanych głosów
    // (także w tajnym), żeby nie dało się jej odtworzyć z odpowiedzi.
    const castHidden = v.status === "OPEN" && !m.displayShowCastCount;
    const cast = v.status === "OPEN" ? (castHidden ? 0 : liveCast) : (v.resultCastCount ?? 0);
    // Wyniki ZA/PRZECIW/WSTRZ: snapshot result* (ustawiany przy zamknięciu). Jawne w trakcie
    // pokazują wyniki z ballotów po stronie klienta. Tajne: rozkład dopiero po zamknięciu (SA-01).
    const hidden = secretTallyHidden(v);
    // Rozdz. 24: zamknięte głosowanie ważone - na ekranie sumy wag (liczba głosów), nie osób.
    const rw = v.status === "CLOSED" && (v as { weighted?: boolean }).weighted && v.type === "STANDARD"
      ? readResultWeights((v as { resultWeights?: unknown }).resultWeights) : null;
    if (rw) {
      return {
        id: v.id, number: v.number, title: v.title,
        scopeLabel: (v as { scopeLabel?: string | null }).scopeLabel ?? null,
        description: (v as { description: string | null }).description ?? null,
        type: v.type, visibility: v.visibility, status: v.status,
        eligibleCount: rw.fullBody, presentCount: rw.fullBodyPresent,
        resultYes: rw.yes, resultNo: rw.no, resultAbstain: rw.abstain, resultCastCount: rw.cast,
        castHidden: false, weighted: true,
        resultPassed: null,
        majorityKind: v.majorityKind, majorityBase: v.majorityBase,
        majorityThreshold: rw.majorityByWeight ? rw.threshold : null,
        options: [], packagePositions: undefined, requireAllPositions: v.requireAllPositions,
      };
    }
    return {
      id: v.id,
      number: v.number,
      title: v.title,
      scopeLabel: (v as { scopeLabel?: string | null }).scopeLabel ?? null,
      description: (v as { description: string | null }).description ?? null,
      type: v.type,
      visibility: v.visibility,
      status: v.status,
      eligibleCount: eligible,
      presentCount: present,
      resultYes: hidden ? 0 : (v.resultYes ?? 0),
      resultNo: hidden ? 0 : (v.resultNo ?? 0),
      resultAbstain: hidden ? 0 : (v.resultAbstain ?? 0),
      resultCastCount: cast,
      castHidden,
      // Ekran sali i OBS: bez oceny wniosku; kworum i wybory - jak dotąd.
      resultPassed: hidden ? null : decisionFor(v as { type: string; resultPassed: boolean | null }, "OTHER"),
      majorityKind: v.majorityKind,
      majorityBase: v.majorityBase,
      // Ankieta: bez progu i rozstrzygnięcia.
      majorityThreshold: (v as { pollMode?: boolean }).pollMode ? null : majorityThreshold(v.majorityKind, v.majorityBase,
        voteBases({ ...v, resultEligibleCount: eligible, resultPresentCount: present }), cast),
      options: "options" in v
        ? (v.options as { label: string; resultCount: number | null }[]).map((o) => ({
            label: o.label, count: hidden ? 0 : (o.resultCount ?? 0),
          }))
        : [],
      // Pakiet: wyniki per pozycja (za/przeciw/wstrzym) - na żywo lub snapshot.
      packagePositions: v.type === "PACKAGE" ? (packageResultsMap.get(v.id) ?? []) : undefined,
      requireAllPositions: v.requireAllPositions,
    };
  };

  return {
    meeting: {
      id: m.id,
      name: m.name,
      displayNameOverride: m.displayNameOverride ?? null,
      number: m.number,
      scheduledAt: m.scheduledAt.toISOString(),
      status: m.status,
      // Odroczone posiedzenie: termin kontynuacji (rozdz. 5).
      continuationAt: m.status === "PAUSED" ? (await prisma.meetingSitting.findFirst({ where: { meetingId: m.id, startedAt: null }, orderBy: { seq: "asc" }, select: { plannedAt: true } }))?.plannedAt?.toISOString() ?? null : null,
      agendaAutoMode: m.agendaAutoDisplayMode,
      autoOpenSpeakerList: m.autoOpenSpeakerList,
    },
    // wersja aplikacji - ekran przeładowuje się po aktualizacji serwera
    appVersion: appVersion(),
    organization: settings?.organizationName ?? "Organizacja",
    presentation: {
      font: settings?.presentationFont ?? "Inter",
      headerColor: settings?.presentationHeaderColor ?? "#0B2A4A",
      logoUrl: settings?.presentationLogoUrl ?? null,
      // białe logo na ciemne tła; null = wszędzie logo domyślne
      logoLightUrl: settings?.presentationLogoLightUrl?.startsWith("/api/uploads/") ? settings.presentationLogoLightUrl : null,
      overtimeSound: settings?.speechOvertimeSound ?? false,
    },
    // Plansza obrazkowa (rozdz. 18.1) pokazywana na żądanie - tylko ekran sali.
    slide: m.displaySlideId ? await prisma.displaySlide.findUnique({ where: { id: m.displaySlideId }, select: { id: true, name: true, imageUrl: true } }) : null,
    // Plansza reprezentacyjna: widoczność per posiedzenie, treść z ustawień organizacji.
    // Kolor = kolor nagłówka prezentacji. Transmisja (overlay) tego pola nie używa.
    board: {
      visible: m.displayBoardVisible,
      backgroundUrl: settings?.boardBackgroundUrl?.startsWith("/api/uploads/") ? settings.boardBackgroundUrl : null,
      logoUrl: resolveBoardLogo(
        settings?.boardLogoMode,
        settings?.presentationLogoUrl ?? null,
        settings?.boardLogoUrl?.startsWith("/api/uploads/") ? settings.boardLogoUrl : null,
        settings?.presentationLogoLightUrl?.startsWith("/api/uploads/") ? settings.presentationLogoLightUrl : null,
      ),
      text: settings?.boardText ?? settings?.organizationName ?? "",
      overlayOpacity: settings?.boardOverlayOpacity ?? 80,
      // Własny kolor planszy; null = kolor nagłówka prezentacji.
      color: settings?.boardColor ?? null,
      // Czcionka planszy; null = czcionka prezentacji.
      font: settings?.boardFont ?? null,
    },
    overlay: {
      font: settings?.overlayFont ?? "Inter",
      resultsMode: settings?.overlayResultsMode ?? "BARS",
      boardTiming: settings?.overlayBoardTiming ?? "AFTER_CLOSE",
      showSpeechClock: settings?.overlayShowSpeechClock ?? true,
    },
    barColors: {
      item: settings?.colorItemBar ?? "#0E7490",
      speaker: settings?.colorSpeakerBar ?? "#7C3AED",
      vote: settings?.colorVoteBar ?? "#E11D48",
      session: settings?.colorSessionBar ?? "#1E3A8A",
    },
    // W trakcie sprawdzenia obecności licznik "obecnych" liczymy z migawki (tak jak lista imienna),
    // a nie z poprzedniego stanu obecności - inaczej kafelki i lista pokazywały różne liczby.
    counts: { eligible: eligibleCount, present: checkPresence ? voters.filter((v) => v.present).length : presentCount },
    attendanceCheckOpen,
    // Stan sterowania
    display: {
      mode: m.displayMode,
      customMessage: m.displayCustomMessage,
      breakUntil: m.breakUntil?.toISOString() ?? null,
      messageOnOverlay: m.displayMessageOnOverlay,
      messageObsStyle: m.displayMessageObsStyle,
      showCastCount: m.displayShowCastCount,
      showByName: m.displayShowByName,
      summaryAfterClose: m.displaySummaryAfterClose,
      showIndividualVotes: m.displayShowIndividualVotes,
      candidatePage: m.displayCandidatePage,
      candidateSort: m.displayCandidateSort,
    },
    // Tryb „pokaż PIN" (tylko prezentacja, nigdy transmisja) - duży PIN + podsuma potwierdzeń.
    pinDisplay: await (async () => {
      if (!m.displayPinVoteId) return null;
      const pv = await prisma.vote.findUnique({
        where: { id: m.displayPinVoteId },
        select: { id: true, pinCode: true, pinRequired: true, status: true, resultPresentCount: true, _count: { select: { ballots: true, secretMarkers: true, pinAuths: true } } },
      });
      if (!pv || !pv.pinRequired || !pv.pinCode) return null;
      const present = pv.resultPresentCount ?? presentCount;
      const authorized = pv._count.pinAuths;
      const voted = pv._count.ballots + pv._count.secretMarkers;
      return { pin: pv.pinCode, present, authorized, voted };
    })(),
    // Pełna agenda (do widoku listy porządku obrad)
    agenda: (await prisma.agendaItem.findMany({
      where: { meetingId, hiddenFromDisplay: false },
      orderBy: { order: "asc" },
      select: { id: true, number: true, title: true, status: true, isSubItem: true, unnumbered: true, presenter: true, committee: true, separateDiscussion: true },
    })).map((a) => {
      // Dyskusja łączna: klucz grupy (do wspólnego wyróżnienia) i jej oznaczenie; punkt z osobną dyskusją bez oznaczenia.
      const g = a.separateDiscussion ? null : groupOfItem(allJoint, a.id);
      return { id: a.id, number: a.number, title: a.title, status: a.status, isSubItem: a.isSubItem, unnumbered: a.unnumbered, presenter: a.presenter, committee: a.committee ?? null, jointKey: g?.leadId ?? null, jointLabel: g?.label ?? null };
    }),
    // Aktualny punkt - używany w AUTO
    currentAgendaItem: shownItem
      ? { id: shownItem.id, number: shownItem.number, title: shownItem.title, unnumbered: shownItem.unnumbered, jointLabel: joint?.label ?? null, joint: joint ? { label: joint.label, leadId: joint.leadId, items: jointItems(joint) } : null }
      : null,
    // Wpięty punkt - używany w PINNED_AGENDA
    pinnedAgendaItem: pinnedAgendaItem
      ? (() => {
          const g = pinnedAgendaItem.separateDiscussion ? null : groupOfItem(allJoint, pinnedAgendaItem.id);
          return { number: pinnedAgendaItem.number, title: pinnedAgendaItem.title, unnumbered: pinnedAgendaItem.unnumbered, joint: g ? { label: g.label, leadId: g.leadId, items: jointItems(g) } : null };
        })()
      : null,
    // Aktywne / ostatnie / wpięte głosowania
    activeVote: activeVote ? voteResponse(activeVote) : null,
    lastClosedVote: lastClosed ? voteResponse(lastClosed) : null,
    pinnedVote: pinnedVote ? voteResponse(pinnedVote) : null,
    // Jednoczesne głosowania komisji: wszystkie głosowania partii wyświetlanego głosowania
    // (trwające i zakończone), każde z własną podstawą i wynikiem.
    // Każde ma własny skład (migawka) i - przy liście imiennej jawnego głosowania - głosy imienne.
    parallelVotes: await (async () => {
      const shown = activeVote ?? pinnedVote;
      const batchId = shown?.batchId;
      if (!batchId) return null;
      const list = m.votes.filter((v) => v.batchId === batchId && (v.status === "OPEN" || v.status === "CLOSED"))
        .sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
      if (list.length <= 1) return null;
      return Promise.all(list.map(async (v) => {
        const roster = await prisma.voteRoster.findMany({ where: { voteId: v.id }, orderBy: { order: "asc" } });
        const female = new Set((await prisma.user.findMany({
          where: { id: { in: roster.map((r) => r.userId).filter((x): x is string => !!x) }, femaleForms: true }, select: { id: true },
        })).map((u) => u.id));
        const bv = roster.filter((r) => r.seatRole !== "REPLACED" && r.seatRole !== "IDLE").map((r) => ({
          id: r.userId ?? r.id, name: `${r.lastName} ${r.firstName}${r.seatRole === "ACTING" && v.visibility !== "SECRET" && seatLabel(r.seatKind, r.seatPartnerName) ? ` (${seatLabel(r.seatKind, r.seatPartnerName)})` : ""}`, present: r.present,
          groupShort: groupsEnabled ? (r.clubShort ?? null) : null, excluded: false, female: !!r.userId && female.has(r.userId),
        }));
        const names = new Map(bv.map((x) => [x.id, x.name]));
        const ballots = m.displayShowByName && v.visibility !== "SECRET" && (v.status !== "OPEN" || m.displayShowCastCount)
          ? (await prisma.ballot.findMany({ where: { voteId: v.id }, select: { userId: true, choice: true } }))
              .filter((b) => b.userId != null && names.has(b.userId))
              .map((b) => ({ userId: b.userId as string, userName: names.get(b.userId as string) ?? "", choice: b.choice as string | null }))
          : null;
        return { ...voteResponse(v), board: { voters: bv, ballots } };
      }));
    })(),
    // Lista mówców (dla SPEAKER_LIST i pomocniczo w AUTO)
    speakerList: activeSpeakerList
      ? {
          heading: qList ? "Pytania" : "Lista mówców",
          agendaItemNumber: qList ? (qItem && !qItem.unnumbered ? qItem.number : null) : m.currentAgendaItem?.number ?? null,
          agendaItemTitle: qList ? qItem?.title ?? null : m.currentAgendaItem?.title ?? null,
          joint: !qList && joint ? { label: joint.label, titles: joint.items.map((i) => (i.unnumbered ? i.title : `${i.number}. ${i.title}`)) } : null,
          entries: activeSpeakerList.entries
            .filter((e) => e.status === "SPEAKING" || e.status === "WAITING")
            .map((e) => ({
              id: e.id,
              // Snapshot z chwili zgłoszenia (zamrożony); fallback do aktualnego user (stare wpisy)
              userName: e.speakerName
                ?? (e.user ? `${e.user.firstName} ${e.user.lastName}` : "-"),
              // Skrót klubu pokazujemy tylko gdy włączona globalna obsługa klubów (punkt z listy)
              groupShort: groupsEnabled
                ? (e.speakerClubShort ?? e.user?.group?.shortName ?? null)
                : null,
              speakerRole: e.speakerRole ?? null,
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
    formalMotionsList: (() => {
      const q = m.speakerLists.find((sl) => sl.kind === "FORMAL_MOTIONS");
      if (!q) return null;
      const entries = q.entries
        .filter((e) => e.status === "SPEAKING" || e.status === "WAITING")
        .map((e) => ({
          id: e.id,
          userName: e.speakerName ?? (e.user ? `${e.user.firstName} ${e.user.lastName}` : "-"),
          groupShort: groupsEnabled ? (e.speakerClubShort ?? e.user?.group?.shortName ?? null) : null,
          speakerRole: e.speakerRole ?? null,
          entryType: e.entryType,
          status: e.status,
          startedAt: e.startedAt?.toISOString() ?? null,
          timeLimitSec: e.timeLimitSec,
          timeAdjustmentSec: e.timeAdjustmentSec,
        }));
      return { entries };
    })(),
    // voters - dla imiennych wyników bierzemy listę tablicy (snapshot składu głosowania, z klubami);
    // dla listy obecności (gdy nie ma głosowania) to bieżący skład.
    voters: boardVoters,
    // imienne ballots (tylko gdy operator włączył displayShowByName i głosowanie jawne)
    liveBallots,
    roomPlan,
  };
}
