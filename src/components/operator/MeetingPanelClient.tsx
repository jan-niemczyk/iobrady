"use client";

import type { SittingView } from "@/lib/sittingsView";
import type { FeatureKey, FeatureMap } from "@/lib/featureCatalog";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import type { VoteFigures } from "@/lib/voteFigures";
import { useHotkeys } from "@/lib/useHotkeys";
import { screenUrl } from "@/lib/screenUrl";
import type { MeetingStatus, VoteStatus, VoteType, VoteVisibility, MajorityType, MajorityKind, MajorityBase, AttendanceMode, AgendaItemStatus, AttendanceStatus, SpeakerStatus, SpeakerEntryType } from "@prisma/client";
import { MEETING_STATUS_LABEL, VOTE_STATUS_LABEL, formatTime, localInputToWarsawISO } from "@/lib/labels";
import { formatMajority } from "@/lib/majority";
import type { QuorumStatus } from "@/lib/quorum";
import { SpeakersPanel } from "@/components/operator/SpeakersPanel";
import { FormalMotionsPanel } from "@/components/operator/FormalMotionsPanel";
import { DiscussionClockPanel } from "@/components/operator/DiscussionClockPanel";
import { AttendanceCheckPanel } from "@/components/operator/AttendanceCheckPanel";
import { CardHeader } from "@/components/operator/ui";
import { ChairMessagesCard } from "@/components/operator/ChairMessagesCard";
import { ReadinessCard } from "@/components/operator/ReadinessCard";
import { AgendaMemosModal } from "@/components/operator/AgendaMemosModal";
import { OpinionFromVoteModal } from "@/components/operator/OpinionFromVoteModal";
import { VotesReportModal } from "@/components/operator/VotesReportModal";
import { SeriesModal, NextRoundModal, type SeriesState, type SeriesVote } from "@/components/operator/VoteSeriesModals";
import { BulkSettingsModal, IrrelevanceLine, IrrelevanceSection, MoveModal, copyBlock, BLOCK_STATE_LABEL, type BlockVote } from "@/components/operator/VoteBlocksUI";
import { BlockView, nextAvailable, type BlockViewVote } from "@/components/operator/BlockView";
import { resolveConflict } from "@/components/operator/EditPresence";
import { Modal } from "@/components/operator/Modal";
import { AgendaEditorClient } from "@/components/operator/AgendaEditorClient";
import { DisplayControlPanel } from "@/components/operator/DisplayControlPanel";
import { MeetingSettingsPanel } from "@/components/operator/MeetingSettingsPanel";
import { MeetingParticipantsLoader } from "@/components/operator/MeetingParticipantsClient";
import { AttachmentsManager } from "@/components/operator/AttachmentsManager";
import { IconArrowLeft, IconArrowRight, IconChevronDown, IconChevronRight, IconChevronsRight, IconChevronUp, IconClose, IconDownload, IconTrash, IconUsers } from "@/components/ui/Icon";
import { copyPublicLink } from "@/components/PublicViewActions";
import { downloadFile } from "@/lib/download";
import { fmtWeight, type ResultWeights } from "@/lib/weightedVotes";
import Link from "next/link";
import { groupOfItem, groupsOf, jointLabel, listMatches, type JointGroup } from "@/lib/jointLabel";
import { ask, notify, notifyFailure, type ConfirmOptions, readUserError } from "@/lib/feedback";

// ─────────────────────────────────────────────────────────────────────────
//  Typy stanu
// ─────────────────────────────────────────────────────────────────────────

interface VoteOptionState {
  id: string; order: number; label: string; resultCount: number | null; positionNumber?: string | null; description?: string | null;
  packageYes?: number | null; packageNo?: number | null; packageAbstain?: number | null;
}

interface VoteCorrectionState { id: string; kind: string; before: Record<string, unknown>; after: Record<string, unknown>; userName: string | null; createdAt: string }
interface VoteState {
  id: string;
  /** Rozdz. 24: głosowanie ważone, podstawy kworum i większości, podział głosów, wynik ważony. */
  weighted?: boolean;
  quorumByWeight?: boolean;
  majorityByWeight?: boolean;
  splitVoting?: boolean;
  resultWeights?: ResultWeights | null;
  /** Etap 5: reasumpcja / ponowienie (źródło) i skuteczność w łańcuchu reasumpcji. */
  sourceVoteId?: string | null;
  sourceKind?: string | null;
  sourceNumber?: number | null;
  resumption?: { effective: boolean; effectiveNumber: number | null; conflict: { sourceNumber: number | null; numbers: (number | null)[] } | null } | null;
  corrections?: VoteCorrectionState[];
  /** Etap 6: bezprzedmiotowość (przyczyny, konflikt, powiązania, decyzja operatora). */
  irrelevance?: BlockVote["irrelevance"];
  title: string;
  createdAt?: string;
  description?: string | null;
  requireAllPositions?: boolean;
  number: number | null;
  adHoc: boolean;
  contextLabel?: string | null;
  pinRequired?: boolean;
  pinCode?: string | null;
  firstVoteFinal?: boolean | null;
  /** Tryb kotarkowy (tajne): operator udostępnia kartę pojedynczo. */
  boothMode?: boolean;
  /** Ankieta: lista z własnymi odpowiedziami, bez rozstrzygnięcia. */
  pollMode?: boolean;
  agendaItemId: string | null;
  type: VoteType;
  visibility: VoteVisibility;
  majority: MajorityType;
  majorityKind: MajorityKind;
  majorityBase: MajorityBase;
  status: VoteStatus;
  minSelections: number | null;
  maxSelections: number | null;
  openedAt: string | null;
  closedAt: string | null;
  resultEligibleCount: number | null;
  resultPresentCount: number | null;
  resultCastCount: number | null;
  liveCastCount?: number;
  resultPassed: boolean | null;
  resultQuorumMet?: boolean | null;
  resultArithmetic?: boolean | null;
  autoCloseAt?: string | null;
  figures?: VoteFigures | null;
  resultYes: number | null;
  resultNo: number | null;
  resultAbstain: number | null;
  options: VoteOptionState[];
  /** Zakres grup (rozdz. 3). */
  scopeLabel?: string | null;
  batchId?: string | null;
  seriesId?: string | null;
  seriesPos?: number | null;
  roundKind?: string | null;
  orgUnitIds?: string[];
  scopeJoint?: boolean;
  updatedAt?: string;
  skippedAt?: string | null;
  excludedNames?: string[];
  /** Uprawnieni z migawki (głosowanie z zakresem grup, po otwarciu). */
  eligibleUserIds?: string[] | null;
  voteQuorum?: { required: number; present: number; met: boolean } | null;
}

export interface MeetingClientState {
  id: string;
  /** Token ekranu (SA-07) - dołączany do linków prezentacji i nakładki OBS. */
  displayToken: string | null;
  number: string;
  name: string;
  status: MeetingStatus;
  scheduledAt: string;
  sittings?: SittingView[];
  voteSeries?: SeriesState[];
  location?: string | null;
  nameInflected?: string | null;
  locationInflected?: string | null;
  /** Adres instalacji z konfiguracji (link widoku publicznego); null - bieżąca domena. */
  publicOrigin?: string | null;
  /** Rozdz. 21: próba posiedzenia i posiedzenie, z którego ją utworzono. */
  isRehearsal?: boolean;
  rehearsalOfId?: string | null;
  openedAt: string | null;
  attendanceMode: AttendanceMode;
  attendanceOpen: boolean;
  allowFormalMotionsAnytime?: boolean;
  /** Automatyczne zamknięcie głosowania, gdy zagłosują wszyscy obecni uprawnieni (pamięć na posiedzenie). */
  autoCloseVotes?: boolean;
  activeAttendanceCheckId?: string | null;
  attendanceSelfCheckEnabled?: boolean;
  currentAgendaItemId: string | null;
  /** Grupy przypisane do posiedzenia (komisje, organy). */
  orgUnits?: { id: string; name: string; shortName: string | null }[];
  resolutionsEnabled?: boolean;
  /** Dostępność modułów i opcji (docs/MODULY.md); brak - wszystko dostępne. */
  features?: FeatureMap;
  unitStats?: { id: string; name: string; members: number; voting: number; present: number; required: number; met: boolean }[];
  settings: {
    quorumRule: string;
    quorumValue: number | null;
    autoOpenSpeakerList: boolean;
    displaySummaryAfterClose: boolean;
    agendaAutoDisplayMode: string;
    publicEnabled: boolean;
    discussionProfileId?: string | null;
  };
  display: {
    mode: string;
    /** Plansza reprezentacyjna przykrywa prezentację (tylko tryb wyświetlania). */
    boardVisible?: boolean;
    slideId?: string | null;
    roomPlanAvailable?: boolean;
    roomPlan?: boolean;
    planPrefs?: { tiles: string; scale: number; dot: number; numbers: boolean; tables: boolean };
    roomId?: string | null;
    customMessage: string | null;
    messageOnOverlay: boolean;
    pinnedVoteId: string | null;
    pinVoteId?: string | null;
    breakUntil?: string | null;
    pinnedAgendaItemId: string | null;
    showCastCount: boolean;
    showByName: boolean;
    showIndividualVotes: boolean;
    candidatePage: number;
    candidateSort: string;
  };
  agenda: { id: string; order: number; number: string; title: string; status: AgendaItemStatus; isSubItem?: boolean; unnumbered?: boolean; manuallyCompleted?: boolean; hasRun?: boolean; discussionLeadId?: string | null; separateDiscussion?: boolean; resolutionDraftId?: string | null; draftNumber?: string | null; opinionCount?: number }[];
  counts: { total: number; eligible: number; nonVoting: number; present: number; presentEligible: number; checkPresentEligible?: number | null;
    seats?: number; presentPeople?: number; representedSeats?: number; connected?: number; withSeats?: boolean };
  quorum: QuorumStatus;
  participants: {
    id: string;
    userId: string;
    name: string;
    hasVotingRight: boolean;
    isInvitedGuest: boolean;
    groupName: string | null;
    groupShort: string | null;
    groupColor: string | null;
    attendance: AttendanceStatus | null;
    online?: boolean;
    seat?: { role: "ACTING" | "REPLACED" | "IDLE"; partnerUserId: string; ownerUserId: string; kind: "MEMBER" | "DEPUTY" | "PROXY"; reason?: "MANUAL" | "AUTO" } | null;
    deputyForUserId?: string | null;
  }[];
  votes: VoteState[];
  messages: { id: string; content: string; publishedAt: string; hidden: boolean }[];
  speakerLists?: {
    id: string;
    agendaItemId: string | null;
    jointLeadId?: string | null;
    kind?: string;
    voteId?: string | null;
    questionsOpen?: boolean;
    selfSignupEnabled: boolean;
    allowRegular: boolean;
    allowAdVocem: boolean;
    allowFormalMotion: boolean;
    visibleToParticipants: boolean;
    defaultTimeLimitSec: number | null;
    limitEnabled: boolean;
    entries: {
      id: string;
      userId: string | null;
      userName: string;
      groupShort?: string | null;
      isGuest?: boolean;
      order: number;
      entryType: SpeakerEntryType;
      priority?: boolean;
      status: SpeakerStatus;
      timeLimitSec: number | null;
      limitEnabled: boolean;
      timeAdjustmentSec: number;
      startedAt: string | null;
      endedAt: string | null;
      consumedSec: number | null;
    }[];
  }[];
}

// ─────────────────────────────────────────────────────────────────────────
//  Główny komponent panelu
// ─────────────────────────────────────────────────────────────────────────

export function MeetingPanelClient({ initial }: { initial: MeetingClientState }) {
  const [state, setState] = useState(initial);
  const on = (k: FeatureKey) => (state.features ? state.features[k] : true);
  const [pending, startTransition] = useTransition();
  const evtRef = useRef<EventSource | null>(null);
  const [composerMode, setComposerMode] = useState<"item" | "adhoc" | "plan" | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [seriesModal, setSeriesModal] = useState<{ series: SeriesState | null; initialIds?: string[]; kind?: "SERIES" | "ELECTION" } | null>(null);
  const [nextRoundSeries, setNextRoundSeries] = useState<SeriesState | null>(null);
  const [emailModalOpen, setEmailModalOpen] = useState(false);
  const [justClosedId, setJustClosedId] = useState<string | null>(null);
  // Jednoczesne głosowania komisji: które z trwających jest pokazane w panelu głosowania.
  const [focusVoteId, setFocusVoteId] = useState<string | null>(null);
  // Podgląd uprawnionych i kontrola konfiguracji przed otwarciem (rozdz. 3).
  const [scopeCheckVoteId, setScopeCheckVoteId] = useState<string | null>(null);
  // Dyskusja łączna: punkt, od którego operator zaczął łączenie (okno wyboru punktów).
  const [jointFromId, setJointFromId] = useState<string | null>(null);
  // Ściąga i notatki obsługi przy punkcie.
  const [memosItemId, setMemosItemId] = useState<string | null>(null);
  // Rozdz. 13: wynik głosowania jako opinia komisji o projekcie.
  const [opinionVote, setOpinionVote] = useState<{ id: string; number: number | null; title: string } | null>(null);
  const [votesReportOpen, setVotesReportOpen] = useState(false);
  const [resultsModal, setResultsModal] = useState<VoteState | null>(null);
  // Kopia / reasumpcja / ponowienie: po utworzeniu pozycji przygotowanej otwiera się jej edycja.
  const [editAfterDerive, setEditAfterDerive] = useState<string | null>(null);
  // Bloki głosowań: lokalny wybór operatora (prywatny, nie trafia do uczestników) i okna.
  const [blockSel, setBlockSel] = useState<Set<string>>(new Set());
  const [moveVote, setMoveVote] = useState<VoteState | null>(null);
  // Widok prowadzenia bloku: otwarty blok, wskazana pozycja i wyszukiwanie (na blok) - przetrwają
  // odświeżenie stanu, przerwę i powrót z panelu; wstawianie pozycji po utworzeniu w kreatorze.
  const [blockViewId, setBlockViewId] = useState<string | null>(null);
  const [blockPick, setBlockPick] = useState<Record<string, string>>({});
  const [blockSearch, setBlockSearch] = useState<Record<string, string>>({});
  const [insertAt, setInsertAt] = useState<{ seriesId: string; index: number } | null>(null);
  const [bulkBlock, setBulkBlock] = useState<SeriesState | null>(null);
  // Zmiana punktu porządku obrad zakończonego głosowania.
  const [itemVote, setItemVote] = useState<VoteState | null>(null);
  const [recomputeVote, setRecomputeVote] = useState<VoteState | null>(null);
  const [pdfBusy, setPdfBusy] = useState<string | null>(null); // id głosowania lub "all"

  // Wszystkie wydruki powstają na serwerze; panel tylko pobiera gotowy plik.
  async function serverFile(busy: string | null, url: string, failMsg: string) {
    if (busy) setPdfBusy(busy);
    try {
      const r = await downloadFile(url);
      if (!r.ok) notify.error(r.status === 404 && r.message ? r.message : failMsg);
    } catch (e) {
      void notifyFailure(e, failMsg);
    } finally {
      if (busy) setPdfBusy(null);
    }
  }
  const api = `/api/meetings/${state.id}`;
  const PDF_FAIL = "Nie udało się wygenerować pliku PDF. Spróbuj ponownie.";
  const DOC_FAIL = "Nie udało się wygenerować dokumentu. Spróbuj ponownie.";

  const downloadOneReport = (voteId: string) => serverFile(voteId, `${api}/report-data?vote=${voteId}&format=pdf`, PDF_FAIL);
  const downloadAllReports = () => serverFile("all", `${api}/report-data?format=pdf`, PDF_FAIL);
  const exportProtocol = (kind: "agenda-pdf" | "agenda-docx") => serverFile(kind, `${api}/protocol-data?format=${kind === "agenda-pdf" ? "pdf" : "docx"}`, DOC_FAIL);
  const exportSpeechesReport = (kind: "pdf" | "docx") => serverFile(`speeches-${kind}`, `${api}/speeches-report?format=${kind}`, DOC_FAIL);
  const downloadSignatureListPdf = () => serverFile("signature", `${api}/signature-list?format=pdf`, PDF_FAIL);
  const downloadAttendanceMerged = () => serverFile("att-merged", `${api}/attendance-log?format=merged`, PDF_FAIL);
  const downloadAttendanceLogPdf = () => serverFile("att-log", `${api}/attendance-log?format=log`, PDF_FAIL);
  const downloadCheckReport = (checkId: string) => serverFile(null, `${api}/attendance-report?check=${checkId}&format=pdf`, PDF_FAIL);
  const downloadAllReportsZip = () => serverFile("zip", `${api}/report-data?format=zip`, "Nie udało się przygotować archiwum ZIP. Spróbuj ponownie.");
  // Punkt do którego planujemy głosowanie (gdy composerMode === "plan")
  const [planningItem, setPlanningItem] = useState<{ id: string; title: string } | null>(null);
  const [editingMeeting, setEditingMeeting] = useState(false);
  // Podgląd zapisów do przyszłego punktu (okno otwierane z porządku obrad).
  const [signupsItemId, setSignupsItemId] = useState<string | null>(null);

  useEffect(() => {
    const es = new EventSource(`/api/meetings/${initial.id}/stream`);
    evtRef.current = es;
    es.onmessage = () => refetch();
    // Od razu pełny stan z API (dane z renderu serwera nie zawierają wszystkich pól).
    refetch();
    // Dodatkowy polling co 5 s - by lista online odświeżała się także bez zdarzeń SSE
    // (np. gdy ktoś się wyloguje/zamknie kartę - brak eventu, a stan trzeba odświeżyć).
    const poll = setInterval(refetch, 5000);
    return () => { es.close(); clearInterval(poll); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial.id]);

  // Zdarzenia w trakcie pobierania: jedno ponowne pobranie po jego zakończeniu, bez kolejki żądań.
  const fetching = useRef(false);
  const fetchAgain = useRef(false);
  async function refetch() {
    if (fetching.current) { fetchAgain.current = true; return; }
    fetching.current = true;
    try { await refetchNow(); } finally {
      fetching.current = false;
      if (fetchAgain.current) { fetchAgain.current = false; void refetch(); }
    }
  }
  async function refetchNow() {
    try {
      const r = await fetch(`/api/meetings/${initial.id}/state`, { cache: "no-store" });
      if (r.ok) setState(await r.json());
    } catch { /* ignore */ }
  }

  // Kopia, reasumpcja, ponowienie: jedna ścieżka serwera, nowa pozycja przygotowana do edycji.
  function deriveVote(v: VoteState, kind: "COPY" | "RESUMPTION" | "RETRY") {
    startTransition(async () => {
      const r = await fetch(`/api/votes/${v.id}/derive`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind }) });
      if (!r.ok) { await notifyFailure(r); return; }
      const d = await r.json() as { voteId: string; differences: string[] };
      const what = kind === "COPY" ? "Utworzono kopię głosowania." : kind === "RESUMPTION" ? "Przygotowano reasumpcję." : "Przygotowano ponowienie głosowania.";
      if (d.differences.length) notify.warning(what, d.differences.join("\n"));
      else notify.success(what);
      setEditAfterDerive(d.voteId);
      await refetch();
    });
  }
  useEffect(() => {
    if (!editAfterDerive) return;
    const nv = state.votes.find((x) => x.id === editAfterDerive);
    if (nv) { setEditComposerVote(nv); setEditAfterDerive(null); }
  }, [editAfterDerive, state.votes]);

  // Po zamknięciu głosowania (justClosedId) pokaż wyniki w wyskakującym oknie.
  useEffect(() => {
    if (!justClosedId) return;
    const v = state.votes.find((x) => x.id === justClosedId);
    if (v && v.status !== "OPEN" && v.resultPassed !== null) {
      setResultsModal(v);
      setJustClosedId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.votes, justClosedId]);

  // Wynik przypięty na prezentacji (np. przez przewodniczącego, który zamknął głosowanie z panelu radnego)
  // -> otwórz to samo okno wyników u operatora, by mógł je schować tak jak przy własnym zamknięciu.
  const prevPinnedRef = useRef<string | null>(null);
  const firstPinnedRef = useRef(true);
  useEffect(() => {
    const pinned = state.display.pinnedVoteId ?? null;
    if (firstPinnedRef.current) { firstPinnedRef.current = false; prevPinnedRef.current = pinned; return; }
    if (pinned && pinned !== prevPinnedRef.current) {
      const v = state.votes.find((x) => x.id === pinned);
      if (v && v.status !== "OPEN") setResultsModal(v);
    }
    prevPinnedRef.current = pinned;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.display.pinnedVoteId, state.votes]);

  // Wspólne wywołanie akcji: opcjonalne okno potwierdzenia, błąd jako komunikat w aplikacji,
  // opcjonalny dymek po powodzeniu. Logika samych operacji bez zmian.
  async function act(path: string, body?: Record<string, unknown>, confirm?: ConfirmOptions, method: string = "POST", success?: string) {
    if (confirm && !(await ask(confirm))) return;
    startTransition(async () => {
      try {
        const r = await fetch(path, {
          method,
          headers: { "Content-Type": "application/json" },
          body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify(body ?? {}),
        });
        if (!r.ok) { await notifyFailure(r); return; }
        if (success) notify.success(success);
        await refetch();
      } catch (e) {
        await notifyFailure(e);
      }
    });
  }

  /** Zmiana nazwy głosowania - dozwolona również po jego zamknięciu (edycja w modalu UI). */
  const [editVote, setEditVote] = useState<{ id: string; title: string; adHoc: boolean; context: string | null } | null>(null);
  const [editComposerVote, setEditComposerVote] = useState<VoteState | null>(null);
  function renameVote(voteId: string, currentTitle: string, adHoc?: boolean, currentContext?: string | null) {
    setEditVote({ id: voteId, title: currentTitle, adHoc: !!adHoc, context: currentContext ?? null });
  }
  function submitEditVote(title: string, context: string | null) {
    if (!editVote) return;
    const payload: Record<string, unknown> = {};
    const trimmed = title.trim();
    if (trimmed && trimmed !== editVote.title) payload.title = trimmed;
    if (editVote.adHoc) payload.contextLabel = context?.trim() || null;
    setEditVote(null);
    if (Object.keys(payload).length === 0) return;
    act(`/api/votes/${editVote.id}`, payload, undefined, "PATCH");
  }

  const live = state.status === "IN_PROGRESS" || state.status === "OPEN";
  // Dopóki posiedzenie nie zostało otwarte, pełny panel (głosowania na żywo, mówcy,
  // obecność...) nie ma jeszcze sensu - operator dostaje edytor porządku obrad i planer
  // głosowań zamiast tego, patrz PreparationView niżej.
  const isPreparation = state.status === "PREPARED" || state.status === "DRAFT";
  const sittings = state.sittings ?? [];
  const nextSitting = sittings.find((x) => !x.startedAt) ?? null;
  const [sittingModal, setSittingModal] = useState<null | "adjourn" | "plan">(null);
  const currentItem = state.agenda.find((a) => a.id === state.currentAgendaItemId);
  // Dyskusja łączna (rozdz. 8): grupy punktów; lista wspólna albo własna (osobna dyskusja w punkcie).
  const jointGroupsList = groupsOf(state.agenda.map((a) => ({ id: a.id, number: a.number, title: a.title, order: a.order, unnumbered: !!a.unnumbered, discussionLeadId: a.discussionLeadId ?? null })));
  const listForItem = (itemId: string | null | undefined) => {
    if (!itemId) return undefined;
    const it = state.agenda.find((x) => x.id === itemId);
    return state.speakerLists?.find((x) => listMatches(x, it ?? { id: itemId }));
  };
  const currentJoint = currentItem?.separateDiscussion ? null : groupOfItem(jointGroupsList, currentItem?.id);
  // Kolejny punkt: pierwszy oczekujący po bieżącym w kolejności porządku; gdy po nim nie ma,
  // pierwszy oczekujący w ogóle (np. punkt wcześniej pominięty). Rozpoczęcie zamyka bieżący.
  const nextItem = (() => {
    const pendingItems = state.agenda.filter((a) => a.status === "PENDING" && a.id !== state.currentAgendaItemId);
    return (currentItem ? pendingItems.find((a) => a.order > currentItem.order) : undefined) ?? pendingItems[0];
  })();
  const meetingLive = state.status === "OPEN" || state.status === "IN_PROGRESS" || state.status === "PAUSED";
  const openVotes = state.votes.filter((v) => v.status === "OPEN")
    .sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  const activeVote = openVotes.find((v) => v.id === focusVoteId) ?? openVotes[0];
  // Nazwa organu: utrwalona przy otwarciu, a przed otwarciem z grup posiedzenia.
  const scopeOf = (v: VoteState): string | null => {
    if (v.scopeLabel) return v.scopeLabel;
    const ids = v.orgUnitIds ?? [];
    if (!ids.length) return null;
    const names = ids.map((id) => state.orgUnits?.find((u) => u.id === id)?.name).filter((x): x is string => !!x);
    return names.length <= 1 ? (names[0] ?? null) : `${names.slice(0, -1).join(", ")} i ${names[names.length - 1]}`;
  };
  // Auto-zamknięcie głosowania: ustawienie na całe posiedzenie, zmienialne także w trakcie głosowania.
  const autoCloseSwitch = state.status !== "CLOSED" ? (
    <div className="form-check form-switch mb-0 small text-nowrap"
      title="Głosowanie zamknie się samo po oddaniu głosów przez wszystkich obecnych uczestników z prawem głosu (nie dotyczy kworum). Ustawienie obowiązuje do końca posiedzenia.">
      <input className="form-check-input" type="checkbox" role="switch" id="auto-close-votes"
        checked={!!state.autoCloseVotes} disabled={pending}
        onChange={(e) => act(`/api/meetings/${state.id}`, { autoCloseVotes: e.target.checked }, undefined, "PATCH",
          e.target.checked ? "Głosowania zamkną się po oddaniu głosów przez wszystkich obecnych." : "Automatyczne zamykanie wyłączone.")} />
      <label className="form-check-label fw-normal" htmlFor="auto-close-votes">Auto-zamknięcie głosowania</label>
      {(() => { const at = state.votes.find((v) => v.status === "OPEN" && v.autoCloseAt)?.autoCloseAt; return at ? <> <AutoCloseCountdown key={at} at={at} /></> : null; })()}
    </div>
  ) : null;

  // Skróty operatora (bezpieczne: destrukcyjne akcje wymagają potwierdzenia; skróty nie działają
  // w polach tekstowych). C - zamknij trwające głosowanie; Esc - zamknij okno wyników (odpina z
  // prezentacji i wraca do AUTO); R - rozpocznij/zakończ bieżący punkt; A - powrót prezentacji do AUTO.
  useHotkeys([
    {
      key: "c",
      enabled: !pending && !!activeVote,
      description: "Zamknij trwające głosowanie",
      action: async () => {
        if (!activeVote) return;
        if (!(await confirmCloseVote(activeVote, true))) return;
        setJustClosedId(activeVote.id); act(`/api/votes/${activeVote.id}/close`, undefined, undefined, "POST", "Głosowanie zostało zakończone.");
      },
    },
    {
      key: "a",
      enabled: !pending && !resultsModal,
      description: "Prezentacja: powrót do trybu automatycznego",
      action: () => act(`/api/meetings/${state.id}/display`, { displayMode: "AUTO" }, undefined, "PATCH"),
    },
    {
      key: "r",
      enabled: !pending && !!currentItem && !activeVote,
      description: "Zakończ bieżący punkt",
      action: async () => {
        if (currentItem && await ask({ title: "Zakończyć bieżący punkt?", confirmLabel: "Zakończ punkt" })) {
          act(`/api/agenda/${currentItem.id}/complete`, undefined, undefined, "POST", "Punkt został zakończony.");
        }
      },
    },
    {
      key: "n",
      enabled: !pending && !activeVote,
      description: "Otwórz następny punkt porządku",
      action: () => {
        if (nextItem) act(`/api/agenda/${nextItem.id}/start`, undefined, undefined, "POST", "Punkt został rozpoczęty.");
      },
    },
  ], [pending, activeVote?.id, resultsModal, currentItem?.id, state.id, nextItem?.id]);
  // wszystkie głosowania oprócz aktualnie otwartego (które jest pokazane w sekcji 'Aktywne głosowanie')
  const allVotes = state.votes.filter((v) => v.status !== "OPEN").sort((a, b) => (b.number ?? 0) - (a.number ?? 0));
  const orderOfItem = (itemId: string | null) => {
    if (!itemId) return 9999; // głosowania bez punktu (ad-hoc planowane) na końcu
    const a = state.agenda.find((x) => x.id === itemId);
    return a ? a.order : 9998;
  };
  const seriesList = state.voteSeries ?? [];
  const seriesVotes = (sid: string) => state.votes.filter((v) => v.seriesId === sid).sort((a, b) => (a.seriesPos ?? 0) - (b.seriesPos ?? 0));
  // Przygotowane i bezprzedmiotowe (bez numeru, czasu i wyniku) - poza przeprowadzonymi.
  const plannedVotes = allVotes.filter((v) => (v.status === "READY" || v.status === "IRRELEVANT") && !v.seriesId).sort((a, b) => {
    const oa = orderOfItem(a.agendaItemId), ob = orderOfItem(b.agendaItemId);
    if (oa !== ob) return oa - ob;                 // najpierw wg punktu porządku
    return (a.createdAt ?? "").localeCompare(b.createdAt ?? ""); // potem wg kolejności dodania
  });
  const doneVotes = allVotes.filter((v) => v.status !== "READY" && v.status !== "IRRELEVANT" && !(v.seriesId && seriesList.some((s) => s.id === v.seriesId && (s.kind !== "SERIES" || !on("voteBlocks")))));
  const seriesVoteData = (): SeriesVote[] => state.votes.map((v) => ({ id: v.id, title: v.title, number: v.number, status: v.status, type: v.type, seriesId: v.seriesId, seriesPos: v.seriesPos, scope: scopeOf(v), options: v.options, maxSelections: v.maxSelections }));
  const blockVote = (v: VoteState): BlockVote => ({ ...v, scope: scopeOf(v) });
  const firstCurrentId = plannedVotes.find((v) => v.agendaItemId && v.agendaItemId === state.currentAgendaItemId)?.id ?? null;
  const blocks = seriesList.filter((x) => x.kind === "SERIES");
  const seriesOf = (v: VoteState) => (v.seriesId ? seriesList.find((x) => x.id === v.seriesId) ?? null : null);
  async function blockItem(seriesId: string, body: object, msg: string) {
    const r = await fetch(`/api/vote-series/${seriesId}/items`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) { await notifyFailure(r); return; }
    const d = await r.json().catch(() => ({}));
    if (d.differences?.length) notify.warning(msg, d.differences.join("\n")); else notify.success(msg);
    refetch();
  }

  const activePanel = activeVote ? (
    <ActiveVotePanel
      key={activeVote.id}
      vote={activeVote}
      scopeLabel={scopeOf(activeVote)}
      headerRight={autoCloseSwitch}
      onClose={async () => {
        if (!(await confirmCloseVote(activeVote, false))) return;
        setJustClosedId(activeVote.id); act(`/api/votes/${activeVote.id}/close`, undefined, undefined, "POST", "Głosowanie zostało zakończone.");
      }}
      onInterrupt={() => act(`/api/votes/${activeVote.id}/interrupt`, {}, { title: "Przerwać głosowanie?", confirmLabel: "Przerwij głosowanie", danger: true }, "POST", "Głosowanie zostało przerwane.")}
      onCancel={() => act(`/api/votes/${activeVote.id}/cancel`, {}, { title: "Anulować głosowanie?", message: "Wyniki zostaną odrzucone.", confirmLabel: "Anuluj głosowanie", cancelLabel: "Wróć", danger: true }, "POST", "Głosowanie zostało anulowane.")}
      pending={pending}
      proxyCast={on("proxyCast")}
      participants={state.participants
        .filter((p) => !activeVote.eligibleUserIds || activeVote.eligibleUserIds.includes(p.userId))
        .map((p) => ({
          userId: p.userId, name: p.name, hasVotingRight: p.hasVotingRight, attendance: p.attendance,
        }))}
      onCastByOperator={(userId, choice) => {
        act(`/api/votes/${activeVote.id}/cast`, { onBehalfUserId: userId, choice });
      }}
      onCastListByOperator={(userId, selectedOptionIds) => {
        act(`/api/votes/${activeVote.id}/cast`, { onBehalfUserId: userId, selectedOptionIds });
      }}
      onCastPackageByOperator={(userId, packageChoices) => {
        act(`/api/votes/${activeVote.id}/cast`, { onBehalfUserId: userId, packageChoices });
      }}
      onResetByOperator={(userId) => {
        act(`/api/votes/${activeVote.id}/cast`, { onBehalfUserId: userId, reset: true });
      }}
    />
  ) : null;

  // ── Pytania przed głosowaniem (opcja preVoteQuestions): zapisy na żądanie do przygotowanego głosowania ──
  const questionLists = (state.speakerLists ?? []).filter((l) => l.kind === "QUESTIONS");
  const questionsOf = (voteId: string) => questionLists.find((l) => l.voteId === voteId) ?? null;
  function questionsControl(v: VoteState, size: "sm" | "md" = "sm") {
    if (!on("preVoteQuestions") || v.status !== "READY" || state.status === "CLOSED") return null;
    const ql = questionsOf(v.id);
    const n = ql ? ql.entries.filter((e) => e.status === "WAITING" || e.status === "SPEAKING").length : 0;
    return (
      <button className={`btn${size === "sm" ? " btn-sm" : ""}${ql?.questionsOpen ? " btn-outline-primary" : ""}`} disabled={pending}
        onClick={() => act(`/api/votes/${v.id}/questions`, { open: !ql?.questionsOpen }, undefined, "POST", ql?.questionsOpen ? "Zamknięto zapisy do pytań." : "Otwarto zapisy do pytań.")}>
        {ql?.questionsOpen ? `Zamknij pytania (${n})` : ql ? `Pytania (${n})` : "Pytania"}
      </button>
    );
  }

  // ── Widok prowadzenia bloku ──
  const viewBlock = blockViewId && on("voteBlocks") ? seriesList.find((x) => x.id === blockViewId && x.kind === "SERIES") ?? null : null;
  const viewVotes: (VoteState & BlockViewVote)[] = viewBlock ? seriesVotes(viewBlock.id).map((v) => ({ ...v, scope: scopeOf(v) })) : [];
  const pickedId = viewBlock
    ? (viewVotes.find((v) => v.id === blockPick[viewBlock.id])?.id ?? viewVotes.find((v) => v.status === "OPEN")?.id ?? viewVotes.find((v) => v.id === viewBlock.focusVoteId)?.id ?? nextAvailable(viewVotes)?.id ?? viewVotes[0]?.id ?? null)
    : null;
  function pickInBlock(blockId: string, voteId: string) {
    setBlockPick((m) => ({ ...m, [blockId]: voteId }));
    // Prezentacja podświetla punkt wskazanej pozycji tylko przy prowadzonym bloku (bez tytułu i karty).
    const sr = seriesList.find((x) => x.id === blockId);
    const v = state.votes.find((x) => x.id === voteId);
    if (sr?.state === "ACTIVE" && v?.status === "READY" && sr.focusVoteId !== voteId)
      fetch(`/api/vote-series/${blockId}/focus`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ voteId }) }).catch(() => {});
  }
  const fullVote = (v: { id: string }) => state.votes.find((x) => x.id === v.id)!;
  const nextAfterPicked = viewBlock && pickedId ? nextAvailable(viewVotes, pickedId) : null;
  const pickedVote = viewVotes.find((v) => v.id === pickedId) ?? null;
  const blockViewNode = viewBlock ? (
    <BlockView
      block={viewBlock}
      votes={viewVotes}
      agenda={state.agenda}
      selectedId={pickedId}
      onSelect={(id) => pickInBlock(viewBlock.id, id)}
      search={blockSearch[viewBlock.id] ?? ""}
      onSearch={(q) => setBlockSearch((m) => ({ ...m, [viewBlock.id]: q }))}
      live={activePanel}
      liveVoteId={activeVote?.id ?? null}
      quorum={state.quorum}
      closed={state.status === "CLOSED"}
      pending={pending}
      decision={(v) => decisionText(v)}
      onExit={() => setBlockViewId(null)}
      onRefresh={refetch}
      onOpen={(v) => act(`/api/votes/${v.id}/open`, undefined, undefined, "POST", "Głosowanie zostało otwarte.")}
      onEdit={(v) => setEditComposerVote(fullVote(v))}
      onSkip={(v, skipped) => act(`/api/votes/${v.id}/skip`, { skipped }, undefined, "POST", skipped ? "Pominięto pozycję." : "Przywrócono pozycję.")}
      onIrrelevant={(v, irrelevant) => act(`/api/votes/${v.id}/irrelevant`, { irrelevant }, undefined, "POST", irrelevant ? "Oznaczono jako bezprzedmiotowe." : "Przywrócono pozycję.")}
      onMove={(v) => setMoveVote(fullVote(v))}
      onShift={(v, d) => blockItem(viewBlock.id, { action: "move", voteId: v.id, index: viewVotes.findIndex((x) => x.id === v.id) + d }, "Przeniesiono pozycję.")}
      onDuplicate={(v) => blockItem(viewBlock.id, { action: "duplicate", voteId: v.id }, "Zduplikowano pozycję.")}
      onInsert={(index) => { setInsertAt({ seriesId: viewBlock.id, index }); setPlanningItem(pickedVote?.agendaItemId ? state.agenda.find((a) => a.id === pickedVote.agendaItemId) ?? null : null); setComposerMode(pickedVote?.agendaItemId ? "plan" : "adhoc"); }}
      onAdHoc={() => setComposerMode("adhoc")}
      onReorderToggle={() => act(`/api/vote-series/${viewBlock.id}`, { reorderUnlocked: !viewBlock.reorderUnlocked }, undefined, "PATCH", viewBlock.reorderUnlocked ? "Wyłączono zmianę kolejności." : "Włączono zmianę kolejności.")}
      onComposition={() => setSeriesModal({ series: viewBlock })}
      onSettings={() => setBulkBlock(viewBlock)}
      onCopy={() => copyBlock(viewBlock, refetch)}
      onReport={(v) => downloadOneReport(v.id)}
      extra={(v) => (<>
        {v.status !== "READY" && nextAfterPicked && v.id === pickedId && (
          <button className="btn" onClick={() => pickInBlock(viewBlock.id, nextAfterPicked.id)}>Następna dostępna: {viewVotes.findIndex((x) => x.id === nextAfterPicked.id) + 1}.</button>
        )}
        {v.status === "READY" && (fullVote(v).orgUnitIds?.length ?? 0) > 0 && <button className="btn" onClick={() => setScopeCheckVoteId(v.id)}>Uprawnieni</button>}
        {questionsControl(fullVote(v), "md")}
      </>)}
    />
  ) : null;

  // Wiersz pojedynczego głosowania (używany w sekcjach: zaplanowane / przeprowadzone)
  function voteRow(v: VoteState, inSeries?: { pos: number; scopeChanged: string | null; next: boolean }) {
    // Jedna plakietka na punkt: przy pierwszym przygotowanym głosowaniu bieżącego punktu.
    const isCurrentItem = v.status === "READY" && !!v.agendaItemId && v.agendaItemId === state.currentAgendaItemId
      && firstCurrentId === v.id;
    return (
      <li key={v.id} className={`list-group-item d-flex flex-column gap-2${isCurrentItem ? " vote-row-current" : ""}${inSeries ? " ps-4" : ""}`}>
                    <div className="d-flex align-items-start gap-2 min-w-0">
                      {on("voteBlocks") && !v.seriesId && v.status === "READY" && state.status !== "CLOSED" && (
                        <input type="checkbox" className="form-check-input mt-1" aria-label={`Zaznacz: ${v.title}`} checked={blockSel.has(v.id)}
                          onChange={(e) => setBlockSel((x) => { const n = new Set(x); if (e.target.checked) n.add(v.id); else n.delete(v.id); return n; })} />
                      )}
                      {inSeries && <span className="row-num mono small">{inSeries.pos}.</span>}
                      {v.number != null && (
                        <span className="row-num mono small">#{v.number}</span>
                      )}
                      <div className="min-w-0 flex-grow-1">
                        <div className="fw-medium" style={{ overflowWrap: "anywhere" }}>
                          {isCurrentItem && <span className="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle me-2">Bieżący punkt</span>}
                          {inSeries?.next && <span className="badge text-bg-light border me-2">Następne w serii</span>}
                          {v.roundKind === "RUNOFF" && <span className="badge text-bg-light border me-2">Dogrywka</span>}
                          {v.title}
                        </div>
                        {(scopeOf(v) || inSeries) && <div className="small fw-semibold mt-1">Głosuje: {scopeOf(v) ?? "cały skład"}</div>}
                        {inSeries?.scopeChanged && <div className="small mt-1"><span className="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle">Zmiana organu</span> <span className="text-body-secondary">poprzednio: {inSeries.scopeChanged}</span></div>}
                        {v.description && (
                          <div className="small text-body-secondary mt-1" style={{ overflowWrap: "anywhere" }}>{v.description}</div>
                        )}
                        <VoteLineage v={v} />
                        <IrrelevanceLine vote={blockVote(v)} />
                        <div className="small text-body-secondary mt-1">
                          {v.visibility === "OPEN" ? "Jawne" : "Tajne"}{v.boothMode ? " - tryb kotarkowy" : ""}{v.weighted ? ` - ważone${v.splitVoting ? " z podziałem głosów" : ""}` : ""} - {v.pollMode ? "ankieta" : labelForType(v.type)} - {VOTE_STATUS_LABEL[v.status]}
                          {v.status === "CLOSED" && v.type !== "LIST" && v.type !== "QUORUM" && v.type !== "PACKAGE" && (
                            <span className={`fw-semibold ${v.resultPassed == null ? "text-warning-emphasis" : v.resultPassed ? "text-success" : "text-danger"}`}>
                              {" - "}{decisionText(v)} <span className="mono">{v.resultWeights?.majorityByWeight ? `${fmtWeight(v.resultWeights.yes)}/${fmtWeight(v.resultWeights.no)}/${fmtWeight(v.resultWeights.abstain)}` : `${v.resultYes}/${v.resultNo}/${v.resultAbstain}`}</span>
                            </span>
                          )}
                          {v.status === "CLOSED" && v.type === "PACKAGE" && (
                            <span> - {v.options.length} pozycji - {v.resultCastCount} głosujących</span>
                          )}
                          {v.status === "CLOSED" && v.type === "LIST" && (
                            <span> - {v.resultCastCount} głosujących</span>
                          )}
                          {v.status === "CLOSED" && v.type === "QUORUM" && (
                            <span className={`fw-semibold ${v.resultPassed ? "text-success" : "text-danger"}`}>
                              {" - "}{v.resultPassed ? "Kworum potwierdzone" : "Brak kworum"}
                            </span>
                          )}
                          {v.agendaItemId && (() => {
                            const a = state.agenda.find((x) => x.id === v.agendaItemId);
                            return a ? <span> - {a.unnumbered || !a.number ? a.title.slice(0, 40) : <span className="mono">Pkt {a.number}</span>}</span> : null;
                          })()}
                          {v.adHoc && <span> - ad hoc</span>}
                        </div>
                      </div>
                    </div>
                    <div className="d-flex flex-wrap gap-1 ps-4 ms-2">
                      {questionsControl(v)}
                      {v.status === "READY" && (v.orgUnitIds?.length ?? 0) > 0 && (
                        <button className="btn btn-sm" onClick={() => setScopeCheckVoteId(v.id)}>Uprawnieni</button>
                      )}
                      {v.status === "READY" && (
                        <button
                          className="btn btn-primary btn-sm"
                          disabled={pending || !!activeVote}
                          onClick={() => act(`/api/votes/${v.id}/open`, undefined, undefined, "POST", "Głosowanie zostało otwarte.")}
                          title={activeVote ? "Inne głosowanie jest w toku" : "Otwórz to głosowanie"}
                        >
                          {v.batchId && state.votes.filter((x) => x.batchId === v.batchId && x.status === "READY").length > 1
                            ? `Otwórz razem (${state.votes.filter((x) => x.batchId === v.batchId && x.status === "READY").length})`
                            : "Otwórz"}
                        </button>
                      )}
                      {(v.status === "CLOSED" || v.status === "INTERRUPTED") && (
                        <button
                          className="btn btn-sm"
                          disabled={pdfBusy === v.id}
                          onClick={() => downloadOneReport(v.id)}
                          title="Pobierz raport PDF"
                        >
                          {pdfBusy === v.id ? "…" : "Raport PDF"}
                        </button>
                      )}
                      {v.status === "CLOSED" && (
                        <button className="btn btn-sm" disabled={pending} onClick={() => deriveVote(v, "RESUMPTION")}>
                          Reasumpcja
                        </button>
                      )}
                      {v.status === "INTERRUPTED" && (
                        <button className="btn btn-sm" disabled={pending} onClick={() => deriveVote(v, "RETRY")}>
                          Ponów
                        </button>
                      )}
                      {v.status === "READY" && (
                        <button
                          className="btn btn-sm"
                          disabled={pending}
                          onClick={() => setEditComposerVote(v)}
                          title="Edytuj głosowanie przed rozpoczęciem (typ, opcje, większość, PIN)"
                        >
                          Edytuj
                        </button>
                      )}
                      {/* Rzadziej używane czynności w menu - wiersz zostaje czytelny. */}
                      <div className="dropdown">
                        <button className="btn btn-sm dropdown-toggle" type="button" data-bs-toggle="dropdown" aria-expanded="false"
                          aria-label={`Więcej czynności: głosowanie ${v.number != null ? `nr ${v.number}` : v.title}`}>
                          Więcej
                        </button>
                        <ul className="dropdown-menu">
                          {(v.status === "CLOSED" || v.status === "INTERRUPTED") && (
                            <li><a href={`/api/votes/${v.id}/report.csv`} className="dropdown-item">Pobierz CSV</a></li>
                          )}
                          {(v.status === "CLOSED" || v.status === "INTERRUPTED") && v.type !== "QUORUM" && (
                            <li>
                              <button type="button" className="dropdown-item" disabled={pending}
                                onClick={() => {
                                  act(`/api/votes/${v.id}/recompute-roster`, undefined, {
                                    title: "Odświeżyć obecność w wydruku?",
                                    message: "Obecność w wydruku tego głosowania zostanie ustalona na podstawie bieżącego stanu obecności.\n\nUżyj po korekcie lub usunięciu błędnej migawki, aby ktoś obecny (a niegłosujący) nie był pokazany jako nieobecny.",
                                    confirmLabel: "Odśwież obecność",
                                  }, "POST", "Obecność w wydruku została odświeżona.");
                                }}>
                                Odśwież obecność w wydruku
                              </button>
                            </li>
                          )}
                          {v.status === "CLOSED" && v.type === "LIST" && !v.seriesId && state.status !== "CLOSED" && on("elections") && (
                            <li><button type="button" className="dropdown-item" onClick={() => setSeriesModal({ series: null, initialIds: [v.id] })}>Wybory w turach…</button></li>
                          )}
                          {v.status === "CLOSED" && state.resolutionsEnabled && (
                            <li><button type="button" className="dropdown-item" onClick={() => setOpinionVote({ id: v.id, number: v.number, title: v.title })}>Dołącz wynik jako opinię komisji</button></li>
                          )}
                          {v.status === "CLOSED" && v.type === "STANDARD" && (
                            <li>
                              <button type="button" className="dropdown-item" disabled={pending} onClick={() => setRecomputeVote(v)}>
                                Przelicz wynik (korekta większości)
                              </button>
                            </li>
                          )}
                          {v.status !== "READY" && v.status !== "OPEN" && (
                            <li>
                              <button type="button" className="dropdown-item" disabled={pending} onClick={() => setItemVote(v)}>
                                Zmień punkt porządku obrad
                              </button>
                            </li>
                          )}
                          {v.status !== "OPEN" && (
                            <li><button type="button" className="dropdown-item" disabled={pending} onClick={() => deriveVote(v, "COPY")}>Kopiuj głosowanie</button></li>
                          )}
                          {v.status === "READY" && (
                            <li><button type="button" className="dropdown-item" disabled={pending} onClick={() => act(`/api/votes/${v.id}/irrelevant`, { irrelevant: true }, undefined, "POST", "Oznaczono jako bezprzedmiotowe.")}>Oznacz jako bezprzedmiotowe</button></li>
                          )}
                          {v.status === "IRRELEVANT" && (
                            <li><button type="button" className="dropdown-item" disabled={pending} onClick={() => act(`/api/votes/${v.id}/irrelevant`, { irrelevant: false }, undefined, "POST", "Przywrócono pozycję.")}>Przywróć</button></li>
                          )}
                          <li>
                            <button type="button" className="dropdown-item" disabled={pending} onClick={() => renameVote(v.id, v.title, v.adHoc, v.contextLabel)}>
                              Zmień nazwę
                            </button>
                          </li>
                          <li><hr className="dropdown-divider" /></li>
                          <li>
                            <button type="button" className="dropdown-item text-danger" disabled={pending}
                              onClick={() => act(`/api/votes/${v.id}`, undefined, { title: "Usunąć głosowanie?", message: `Głosowanie „${v.title}” zostanie usunięte. Tego nie można cofnąć.`, confirmLabel: "Usuń", danger: true }, "DELETE", "Głosowanie zostało usunięte.")}>
                              Usuń głosowanie
                            </button>
                          </li>
                        </ul>
                      </div>
                    </div>
      </li>
    );
  }

  return (
    <div className="container-fluid px-3 px-lg-4 py-4" style={{ maxWidth: 1680 }}>
      {/* HEADER */}
      <header className="page-header">
        <div className="min-w-0">
          <div className="page-kicker d-flex flex-wrap align-items-center gap-2">
            <span>Posiedzenie nr <span className="mono">{state.number}</span> - godz. {formatTime(state.scheduledAt)}</span>
            {live && <span className="badge badge-live">Na żywo</span>}
            <span className="badge text-bg-light border">{MEETING_STATUS_LABEL[state.status]}</span>
            {state.isRehearsal && <span className="badge text-bg-warning">Próba</span>}
            {state.isRehearsal && state.rehearsalOfId && <a className="small" href={`/meetings/${state.rehearsalOfId}`}>posiedzenie właściwe</a>}
          </div>
          <h1>{state.name}</h1>
        </div>
        <div className="d-flex flex-wrap align-items-center gap-2">

          {/* Więcej: ekrany, widok publiczny, dokumenty i rzadkie czynności na posiedzeniu */}
          <div className="dropdown">
            <button className="btn dropdown-toggle" type="button" data-bs-toggle="dropdown" aria-expanded="false">Więcej</button>
            <ul className="dropdown-menu dropdown-menu-end" style={{ minWidth: 260 }}>
              <li><h6 className="dropdown-header">Ekrany</h6></li>
              <li><a className="dropdown-item" href={screenUrl("display", state.id, state.displayToken)} target="_blank" rel="noreferrer">Prezentacja (ekran sali)</a></li>
              <li><a className="dropdown-item" href={screenUrl("overlay", state.id, state.displayToken)} target="_blank" rel="noreferrer">Nakładka na transmisję (OBS)</a></li>
              <li><a className="dropdown-item" href={`/chairperson/${state.id}`} target="_blank" rel="noreferrer">Widok przewodniczącego</a></li>
              <li>
                <button
                  type="button" className="dropdown-item"
                  onClick={async () => {
                    if (await ask({
                      title: "Nowy link ekranu?",
                      message: "Dotychczasowe linki prezentacji i nakładki OBS przestaną działać. Trzeba będzie otworzyć je ponownie z nowego linku.",
                      confirmLabel: "Wygeneruj nowy link", danger: true,
                    })) act(`/api/meetings/${state.id}/display-token`, {});
                  }}
                >Nowy link ekranu (unieważnij stary)</button>
              </li>
              {!state.isRehearsal && <li><h6 className="dropdown-header">Widok publiczny</h6></li>}
              {state.isRehearsal ? null : state.settings.publicEnabled ? (
                <>
                  <li><a className="dropdown-item" href={`/public/${state.id}`} target="_blank" rel="noopener noreferrer">Otwórz widok publiczny</a></li>
                  <li><button type="button" className="dropdown-item" onClick={() => copyPublicLink(state.id, state.publicOrigin)}>Kopiuj link</button></li>
                </>
              ) : <li><span className="dropdown-item-text small text-body-secondary">Posiedzenie nieopublikowane</span></li>}
              <li><hr className="dropdown-divider" /></li>
              {on("notices") && !state.isRehearsal && <li><a className="dropdown-item" href={`/meetings/${state.id}/notices`}>Utwórz zawiadomienie</a></li>}
              {!state.isRehearsal && (
                <li>
                  <button type="button" className="dropdown-item" disabled={pending}
                    onClick={async () => {
                      if (!(await ask({
                        title: "Utworzyć próbę posiedzenia?",
                        message: "Powstanie kopia z porządkiem, materiałami, przygotowanymi głosowaniami, składem i planem sali. Próba nie trafia do rejestrów, zestawień obecności, kalendarza ani widoku publicznego.",
                        confirmLabel: "Utwórz próbę",
                      }))) return;
                      try {
                        const r = await fetch(`/api/meetings/${state.id}/rehearsal`, { method: "POST" });
                        if (!r.ok) { await notifyFailure(r); return; }
                        const { id } = await r.json();
                        window.location.href = `/meetings/${id}`;
                      } catch (e) { await notifyFailure(e); }
                    }}>Utwórz próbę posiedzenia</button>
                </li>
              )}
              {on("roomPlan") && <li><a className="dropdown-item" href={`/meetings/${state.id}/seating`}>Sala i rozmieszczenie</a></li>}
              <li><button type="button" className="dropdown-item" disabled={pending} onClick={() => setEditingMeeting(true)}>Edytuj dane posiedzenia</button></li>
              {(state.status === "OPEN" || state.status === "IN_PROGRESS" || state.status === "PAUSED" || state.status === "CLOSED") && (
                <li>
                  <button type="button" className="dropdown-item" disabled={pending}
                    onClick={() => act(`/api/meetings/${state.id}/revert`, {}, {
                      title: "Cofnąć posiedzenie do statusu „Przygotowane”?",
                      message: "Posiedzenie wróci do stanu przed otwarciem. Głosowania, obecność, listy mówców i pozostałe dane zostaną bez zmian. Radni zobaczą je jako nadchodzące.",
                      confirmLabel: "Cofnij do przygotowania",
                    }, "POST", "Posiedzenie wróciło do statusu „Przygotowane”.")}>
                    Cofnij do przygotowania
                  </button>
                </li>
              )}
              {state.status !== "OPEN" && state.status !== "IN_PROGRESS" && state.status !== "PAUSED" && (
                <li>
                  <button type="button" className="dropdown-item text-danger" disabled={pending}
                    onClick={async () => {
                      if (!(await ask({ title: "Trwale usunąć posiedzenie?", message: `Posiedzenie „${state.name}” zostanie usunięte razem ze wszystkimi głosowaniami, obecnością i historią. Tej operacji NIE można cofnąć.`, confirmLabel: "Usuń posiedzenie", danger: true }))) return;
                      if (!(await ask({ title: "Na pewno?", message: "To ostateczne - danych nie będzie można odzyskać.", confirmLabel: "Usuń trwale", danger: true }))) return;
                      try {
                        const r = await fetch(`/api/meetings/${state.id}`, { method: "DELETE" });
                        if (r.ok) window.location.href = "/meetings";
                        else await notifyFailure(r);
                      } catch (e) { await notifyFailure(e); }
                    }}>
                    Usuń posiedzenie trwale
                  </button>
                </li>
              )}
            </ul>
          </div>

          {/* Raporty */}
          <div className="dropdown">
            <button className="btn dropdown-toggle" type="button" data-bs-toggle="dropdown" aria-expanded="false">
              Raporty
            </button>
            <ul className="dropdown-menu dropdown-menu-end" style={{ minWidth: 280, maxHeight: "75vh", overflowY: "auto" }}>
              <li><a className="dropdown-item" href={`/meetings/${state.id}/attendance`}>Lista obecności - historia, korekty, eksport (PDF/DOCX/XLSX)</a></li>
              <li>
                <button type="button" className="dropdown-item" disabled={pdfBusy === "att-merged"} onClick={downloadAttendanceMerged}>
                  {pdfBusy === "att-merged" ? "Generowanie…" : "Lista obecności (PDF)"}
                </button>
              </li>
              <li>
                <button type="button" className="dropdown-item" disabled={pdfBusy === "att-log"} onClick={downloadAttendanceLogPdf}>
                  {pdfBusy === "att-log" ? "Generowanie…" : "Raport obecności (PDF)"}
                </button>
              </li>
              <li>
                <button type="button" className="dropdown-item" disabled={pdfBusy === "signature"} onClick={downloadSignatureListPdf}>
                  {pdfBusy === "signature" ? "Generowanie…" : "Lista obecności do podpisu (PDF)"}
                </button>
              </li>
              <li><h6 className="dropdown-header">Głosowania</h6></li>
              <li><button type="button" className="dropdown-item" onClick={() => setVotesReportOpen(true)}>Raport z głosowań (PDF/DOCX)</button></li>
              <li><h6 className="dropdown-header">Porządek i protokół</h6></li>
              <li>
                <button type="button" className="dropdown-item" disabled={pdfBusy === "agenda-pdf"} onClick={() => exportProtocol("agenda-pdf")}>
                  {pdfBusy === "agenda-pdf" ? "Generowanie…" : "Porządek obrad (PDF)"}
                </button>
              </li>
              <li>
                <button type="button" className="dropdown-item" disabled={pdfBusy === "agenda-docx"} onClick={() => exportProtocol("agenda-docx")}>
                  {pdfBusy === "agenda-docx" ? "Generowanie…" : "Porządek obrad (DOCX)"}
                </button>
              </li>
              <li><Link className="dropdown-item" href={`/meetings/${state.id}/protocol`}>Protokół z posiedzenia</Link></li>
              <li>
                <button type="button" className="dropdown-item" disabled={pdfBusy === "speeches-pdf"} onClick={() => exportSpeechesReport("pdf")}>
                  {pdfBusy === "speeches-pdf" ? "Generowanie…" : "Raport wystąpień (PDF)"}
                </button>
              </li>
              <li>
                <button type="button" className="dropdown-item" disabled={pdfBusy === "speeches-docx"} onClick={() => exportSpeechesReport("docx")}>
                  {pdfBusy === "speeches-docx" ? "Generowanie…" : "Raport wystąpień (DOCX)"}
                </button>
              </li>
              <li><hr className="dropdown-divider" /></li>
              <li>
                <button type="button" className="dropdown-item" disabled={pdfBusy === "all"} onClick={downloadAllReports}>
                  {pdfBusy === "all" ? "Generowanie…" : "Wszystkie raporty - jeden plik PDF"}
                </button>
              </li>
              <li>
                <button type="button" className="dropdown-item" disabled={pdfBusy === "zip"} onClick={downloadAllReportsZip}>
                  {pdfBusy === "zip" ? "Pakowanie…" : "Wszystkie raporty - ZIP (osobne pliki)"}
                </button>
              </li>
              <li><a className="dropdown-item" href={`/api/meetings/${state.id}/reports/attendance.csv`}>Lista obecności (CSV)</a></li>
              <li><a className="dropdown-item" href={`/api/meetings/${state.id}/reports/votes.csv`}>Zestawienie głosowań (CSV)</a></li>
              <li><a className="dropdown-item" href={`/api/audit/csv?meeting=${state.id}`}>Rejestr czynności (CSV)</a></li>
            </ul>
          </div>


          {(state.status === "PREPARED" || state.status === "DRAFT") && (
            <button className="btn btn-primary" disabled={pending} onClick={() => act(`/api/meetings/${state.id}/open`)}>
              Otwórz posiedzenie
            </button>
          )}
          {state.status === "OPEN" && (
            <button className="btn btn-primary" disabled={pending} onClick={() => act(`/api/meetings/${state.id}/start`)} title="Rozpocznij obrady na żywo (status W toku)">
              Rozpocznij obrady
            </button>
          )}
          {state.status === "PAUSED" && (
            <button className="btn btn-primary" disabled={pending} onClick={() => act(`/api/meetings/${state.id}/resume`, {}, { title: `Rozpocząć część ${nextSitting?.seq ?? ""} posiedzenia?`, message: "Obecność w nowej części ustala się od nowa.", confirmLabel: "Rozpocznij" }, "POST", "Rozpoczęto kolejną część posiedzenia.")}>
              Rozpocznij część {nextSitting?.seq ?? ""}
            </button>
          )}
          {(state.status === "OPEN" || state.status === "IN_PROGRESS" || state.status === "PAUSED") && (
            <div className="dropdown">
              <button className="btn btn-outline-danger dropdown-toggle" type="button" data-bs-toggle="dropdown" aria-expanded="false" disabled={pending}>Zakończ</button>
              <ul className="dropdown-menu dropdown-menu-end">
                {state.status !== "PAUSED" && <li><button type="button" className="dropdown-item" onClick={() => setSittingModal("adjourn")}>Odrocz dalszą część…</button></li>}
                {state.status === "PAUSED" && nextSitting && <li><button type="button" className="dropdown-item" onClick={() => setSittingModal("plan")}>Termin części {nextSitting.seq}…</button></li>}
                <li><button type="button" className="dropdown-item text-danger" onClick={() => act(`/api/meetings/${state.id}/close`, {}, { title: "Zamknąć posiedzenie?", message: state.status === "PAUSED" ? "Posiedzenie zostanie zamknięte bez kolejnej części. Zamknięcie można później cofnąć." : "Zamknięcie można później cofnąć.", confirmLabel: "Zamknij posiedzenie", danger: true }, "POST", "Posiedzenie zostało zamknięte.")}>Zamknij posiedzenie</button></li>
              </ul>
            </div>
          )}
          {state.status === "CLOSED" && (
            <button
              className="btn"
              disabled={pending}
              onClick={() => act(`/api/meetings/${state.id}/reopen`, {}, { title: "Wznowić posiedzenie?", message: "Zakończenie posiedzenia zostanie cofnięte.", confirmLabel: "Wznów posiedzenie" }, "POST", "Posiedzenie zostało wznowione.")}
            >
              Cofnij zakończenie
            </button>
          )}
        </div>
      </header>

      {sittings.length > 1 && <SittingsCard meetingId={state.id} sittings={sittings} paused={state.status === "PAUSED"} />}
      {isPreparation ? (
        <PreparationView
          meetingId={state.id}
          meetingName={state.name}
          meetingNumber={state.number}
          agenda={state.agenda}
          votes={state.votes.map((v) => ({ id: v.id, title: v.title, agendaItemId: v.agendaItemId, status: v.status }))}
          onPlanVote={(item) => { setPlanningItem(item); setComposerMode("plan"); }}
          onEditVote={(voteId) => { const v = state.votes.find((x) => x.id === voteId); if (v) setEditComposerVote(v); }}
          onChanged={refetch}
        />
      ) : (
      <>
      {/* STAT ROW */}
      <section className="row g-3 mb-2">
        <StatCell label="Uczestnicy" value={state.counts.eligible} sub="z prawem głosu" />
        {state.counts.checkPresentEligible != null
          ? <StatCell label="Obecni - trwa sprawdzenie" value={state.counts.checkPresentEligible} sub={`potwierdziło z ${state.counts.eligible} uprawnionych`} />
          : <StatCell label="Obecni" value={state.counts.presentEligible}
              sub={state.counts.withSeats ? `miejsc reprezentowanych - osób na sali: ${state.counts.presentPeople}` : "z prawem głosu"} />}
        {/* Rozdz. 21: brak połączenia nie zmienia obecności - pokazywany osobno. */}
        <StatCell label="Online" value={state.participants.filter((p) => p.online).length}
          sub={(() => { const n = state.participants.filter((p) => p.attendance === "PRESENT" && !p.online).length; return n ? `połączeni; obecni bez połączenia: ${n}` : "połączeni"; })()} />
        <QuorumCell quorum={state.quorum} />
      </section>
      <OnlineList participants={state.participants} />
      {on("deputies") && <SeatsList participants={state.participants} />}

      {/* Trzy kolumny od 1200 px (środkowa - głosowanie - najszersza). Tablet (768-1199 px):
          dwie kolumny - głosowanie z listami po lewej, porządek obrad i sterowanie ekranem
          po prawej (siatka .panel-grid). Telefon: jedna kolumna, głosowanie na górze. */}
      <div className="row g-3 align-items-start panel-grid">

        {/* LEFT (ukryta w widoku bloku - widok potrzebuje szerokości) */}
        <div className={`col-12 col-md-6 col-xl-3 flex-column gap-3 pg-left ${viewBlock ? "d-none" : "d-flex"}`}>
          <div className="card">
            <SectionHeader title="Aktualny punkt" />
            <div className="card-body">
              {currentItem ? (
                <>
                  {currentJoint
                    ? <div className="eyebrow mb-1">Dyskusja łączna: {currentJoint.label}</div>
                    : !currentItem.unnumbered && <div className="eyebrow mb-1">Punkt <span className="mono">{currentItem.number}</span></div>}
                  <p className="fs-5 fw-medium mb-3" style={{ overflowWrap: "anywhere" }}>{currentItem.title}</p>
                  <div className="item-actions">
                    {state.status !== "CLOSED" && (
                      <button className="btn btn-outline-primary item-actions-wide" onClick={() => setComposerMode("item")} disabled={!!activeVote || pending}>
                        + Głosowanie do tego punktu
                      </button>
                    )}
                    <button className="btn" disabled={pending} onClick={() => act(`/api/agenda/${currentItem.id}/pause`, undefined, { title: "Zawiesić punkt?", message: "Będzie można do niego wrócić.", confirmLabel: "Zawieś punkt" }, "POST", "Punkt został zawieszony.")}>
                      Zawieś
                    </button>
                    <button className="btn" disabled={pending || !!activeVote} onClick={() => act(`/api/agenda/${currentItem.id}/complete`, undefined, undefined, "POST", "Punkt został zakończony.")}>
                      Zakończ
                    </button>
                  </div>
                </>
              ) : (
                <div className="text-sm text-body-secondary">
                  Żaden punkt nie jest rozpatrywany.
                </div>
              )}
              {meetingLive && state.status !== "PAUSED" && nextItem && (
                <button
                  type="button"
                  className="btn btn-primary next-item-btn"
                  disabled={pending || !!activeVote}
                  onClick={() => act(`/api/agenda/${nextItem.id}/start`, undefined, undefined, "POST", "Punkt został rozpoczęty.")}
                >
                  <IconChevronsRight size={22} />
                  <span className="next-item-text">
                    <span className="next-item-label">{currentItem ? "Kolejny punkt" : "Rozpocznij punkt"}</span>
                    <span className="next-item-title">{nextItem.unnumbered || !nextItem.number ? "" : `${nextItem.number}. `}{nextItem.title}</span>
                  </span>
                </button>
              )}
            </div>
          </div>

          <div className="card">
            <SectionHeader
              title="Porządek obrad"
              right={
                <div className="d-flex align-items-center gap-2">
                  <span className="small text-body-secondary">{state.agenda.length} pkt</span>
                  <a href={`/meetings/${state.id}/agenda`} className="btn btn-sm">
                    Edytuj
                  </a>
                </div>
              }
            />
            <ol className="list-group list-group-flush">
              {state.agenda.map((a) => (
                <li key={a.id} className="list-group-item">
                  {/* Numer + nazwa na całą szerokość, pod nią status i akcje */}
                  <div className="d-flex align-items-start gap-2 min-w-0">
                    <span className="row-num mono small pt-1">{a.unnumbered ? "-" : a.number}</span>
                    <div className="min-w-0 flex-grow-1">
                      <div className="d-flex align-items-start gap-2">
                        <div className="flex-grow-1 min-w-0" style={{ overflowWrap: "anywhere" }}>
                          {a.title}
                          {a.draftNumber && <div className="small mt-1"><a href={`/resolutions/drafts/${a.resolutionDraftId}`}>Projekt uchwały nr {a.draftNumber}</a>{(a.opinionCount ?? 0) > 0 ? ` - opinie komisji: ${a.opinionCount}` : ""}</div>}
                          {(() => { const g = groupOfItem(jointGroupsList, a.id); return g ? <div className="small fw-semibold mt-1">Dyskusja łączna: {g.label}{a.separateDiscussion ? " - w tym punkcie osobna dyskusja" : ""}</div> : null; })()}
                        </div>
                        <AgendaStatusPill status={a.status} />
                      </div>
                      {/* Jedna czynność główna na wierzchu; pozostałe (zapisy, planowanie głosowania, oznaczenie zakończenia, usunięcie) w menu „Więcej”. */}
                      {state.status !== "CLOSED" && (() => {
                        const sl = listForItem(a.id);
                        const joint = groupOfItem(jointGroupsList, a.id);
                        const signupOn = sl?.selfSignupEnabled ?? false;
                        const waiting = a.status === "PENDING" && a.id !== state.currentAgendaItemId && sl ? sl.entries.filter((e) => e.status === "WAITING").length : 0;
                        const label = a.unnumbered ? a.title : a.number;
                        const canMark = a.status !== "CURRENT" && a.status !== "COMPLETED" && !a.hasRun;
                        return (
                          <div className="d-flex flex-wrap align-items-center gap-2 mt-2">
                            {a.status !== "CURRENT" && (
                              <button
                                className={`btn btn-sm ${a.status === "COMPLETED" ? "" : "btn-outline-primary"}`}
                                onClick={() =>
                                  act(`/api/agenda/${a.id}/start`, undefined,
                                    a.status === "COMPLETED" ? { title: "Otworzyć punkt ponownie?", confirmLabel: "Otwórz ponownie" } : undefined,
                                    "POST",
                                    a.status === "PAUSED" ? "Punkt został wznowiony." : "Punkt został rozpoczęty.")
                                }
                              >
                                {a.status === "PAUSED" ? "Wznów" : a.status === "COMPLETED" ? "Otwórz ponownie" : "Rozpocznij"}
                              </button>
                            )}
                            {waiting > 0 && (
                              <button className="btn btn-sm" onClick={() => setSignupsItemId(a.id)} aria-label={`Zapisani do punktu ${label}: ${waiting}`}>
                                Zapisani: {waiting}
                              </button>
                            )}
                            {signupOn && <span className="small text-danger">Zapisy otwarte</span>}
                            <div className="dropdown ms-auto">
                              <button className="btn btn-sm dropdown-toggle" type="button" data-bs-toggle="dropdown" aria-expanded="false" aria-label={`Więcej czynności: punkt ${label}`}>
                                Więcej
                              </button>
                              <ul className="dropdown-menu dropdown-menu-end">
                                <li>
                                  <button type="button" className="dropdown-item" onClick={async () => {
                                    if (sl) await fetch(`/api/speakerlists/${sl.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ selfSignupEnabled: !signupOn }) });
                                    else await fetch(`/api/agenda/${a.id}/speakerlist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ selfSignupEnabled: true }) });
                                    refetch();
                                  }}>
                                    {signupOn ? "Zamknij zapisy do dyskusji" : "Otwórz zapisy do dyskusji"}
                                  </button>
                                </li>
                                {sl && waiting === 0 && a.status === "PENDING" && (
                                  <li><button type="button" className="dropdown-item" onClick={() => setSignupsItemId(a.id)}>Zapisani do dyskusji</button></li>
                                )}
                                {a.status !== "COMPLETED" && (
                                  <li><button type="button" className="dropdown-item" onClick={() => { setPlanningItem({ id: a.id, title: a.title }); setComposerMode("plan"); }}>Zaplanuj głosowanie</button></li>
                                )}
                                <li><button type="button" className="dropdown-item" onClick={() => setMemosItemId(a.id)}>Ściąga i notatki</button></li>
                                {a.status !== "COMPLETED" && a.status !== "SKIPPED" && a.status !== "WITHDRAWN" && on("jointDiscussion") && (
                                  <li><button type="button" className="dropdown-item" onClick={() => setJointFromId(a.id)}>{joint ? "Zmień dyskusję łączną" : "Dyskusja łączna"}</button></li>
                                )}
                                {joint && a.status !== "COMPLETED" && a.status !== "SKIPPED" && a.status !== "WITHDRAWN" && on("jointDiscussion") && (
                                  <li>
                                    <button type="button" className="dropdown-item" onClick={() => act(`/api/meetings/${state.id}/joint-discussion`, { itemId: a.id, separate: !a.separateDiscussion }, undefined, "PATCH",
                                      a.separateDiscussion ? "Punkt wrócił do dyskusji łącznej." : "W punkcie otwarto osobną dyskusję.")}>
                                      {a.separateDiscussion ? "Wróć do dyskusji łącznej" : "Osobna dyskusja w tym punkcie"}
                                    </button>
                                  </li>
                                )}
                                {joint && on("jointDiscussion") && (
                                  <li>
                                    <button type="button" className="dropdown-item" onClick={() => act(`/api/meetings/${state.id}/joint-discussion`, { leadId: joint.leadId }, {
                                      title: "Rozłączyć dyskusję łączną?",
                                      message: `${joint.label}. Zgłoszenia zostaną na liście punktu ${joint.items[0].unnumbered ? joint.items[0].title : joint.items[0].number}.`,
                                      confirmLabel: "Rozłącz",
                                    }, "DELETE", "Dyskusję łączną rozłączono.")}>
                                      Rozłącz dyskusję łączną
                                    </button>
                                  </li>
                                )}
                                {canMark && (
                                  <li>
                                    <button type="button" className="dropdown-item" onClick={() => act(`/api/agenda/${a.id}/manual-completion`, { action: "mark" }, {
                                      title: "Oznaczyć punkt jako zakończony?",
                                      message: "Punkt otrzyma status „zakończony” bez godzin otwarcia i zamknięcia.",
                                      confirmLabel: "Oznacz jako zakończony",
                                    }, "POST", "Punkt oznaczono jako zakończony.")}>
                                      Oznacz jako zakończony
                                    </button>
                                  </li>
                                )}
                                {a.status !== "CURRENT" && (
                                  <>
                                    <li><hr className="dropdown-divider" /></li>
                                    <li>
                                      <button type="button" className="dropdown-item text-danger" onClick={() => act(`/api/agenda/${a.id}`, undefined, {
                                        title: "Usunąć punkt?",
                                        message: `Punkt „${a.title.length > 80 ? a.title.slice(0, 80) + "…" : a.title}” zostanie usunięty z porządku obrad. Głosowania tego punktu zostaną zachowane jako głosowania bez punktu.`,
                                        confirmLabel: "Usuń punkt",
                                        danger: true,
                                      }, "DELETE", "Punkt został usunięty.")}>
                                        Usuń punkt
                                      </button>
                                    </li>
                                  </>
                                )}
                              </ul>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>

        {/* MIDDLE - głosowanie (najszersza kolumna - tu mieści się aktywny ballot/wyniki) */}
        <div className={`col-12 ${viewBlock ? "col-xl-9" : "col-xl-6"} order-first order-xl-0 d-flex flex-column gap-3 pg-main`}>
          {viewBlock ? blockViewNode : (<>
          {openVotes.length > 1 && (
            <div className="card">
              <SectionHeader title={`Trwające głosowania (${openVotes.length})`} tone="live" />
              <ul className="list-group list-group-flush">
                {openVotes.map((v) => {
                  const denom = v.resultPresentCount ?? 0;
                  const cast = v.liveCastCount ?? 0;
                  const focused = v.id === activeVote?.id;
                  return (
                    <li key={v.id} className="list-group-item p-0">
                      <button type="button" className={`parallel-vote${focused ? " is-focused" : ""}`} aria-pressed={focused} onClick={() => setFocusVoteId(v.id)}>
                        <span className="parallel-vote-name">{scopeOf(v) ?? v.title}</span>
                        <span className="parallel-vote-meta small text-body-secondary">
                          {v.voteQuorum && <span className={v.voteQuorum.met ? "" : "text-danger fw-semibold"}>obecni {v.voteQuorum.present} - kworum {v.voteQuorum.required}</span>}
                        </span>
                        <span className="mono fw-semibold">{cast}<span className="text-body-secondary fw-normal"> / {denom}</span></span>
                        <span className="parallel-vote-bar" aria-hidden><span style={{ width: `${Math.min(100, (cast / Math.max(1, denom)) * 100)}%` }} /></span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {activeVote ? (
            activePanel
          ) : (
            <div className="card">
              <SectionHeader
                title="Głosowanie"
                right={
                  state.status !== "CLOSED" && (
                    <div className="d-flex flex-wrap align-items-center gap-2 column-gap-3">
                      {autoCloseSwitch}
                      <button
                        className="btn btn-sm"
                        onClick={() => setComposerMode("adhoc")}
                      >
                        + Nowe ad hoc
                      </button>
                    </div>
                  )
                }
              />
              <div className="card-body text-body-secondary">
                <p className="mb-0">Brak aktywnego głosowania.</p>
              </div>
            </div>
          )}

          <div className="card">
            <SectionHeader
              title={`Głosowania (${allVotes.length})`}
              right={state.status !== "CLOSED" && (
                <div className="d-flex gap-1">
                  <button className="btn btn-sm" onClick={() => setImportOpen(true)}>
                    Importuj z tekstu
                  </button>
                  {on("voteBlocks") && blockSel.size > 0 && (
                    <button className="btn btn-sm btn-primary" onClick={() => setSeriesModal({ series: null, kind: "SERIES", initialIds: allVotes.filter((v) => blockSel.has(v.id)).sort((a, b) => orderOfItem(a.agendaItemId) - orderOfItem(b.agendaItemId) || (a.createdAt ?? "").localeCompare(b.createdAt ?? "")).map((v) => v.id) })}>
                      Blok z zaznaczonych ({blockSel.size})
                    </button>
                  )}
                  {(on("voteBlocks") || on("elections")) && (
                    <button className="btn btn-sm" onClick={() => setSeriesModal({ series: null })}>
                      {on("voteBlocks") && on("elections") ? "Blok lub wybory…" : on("voteBlocks") ? "Nowy blok…" : "Wybory…"}
                    </button>
                  )}
                </div>
              )}
            />
            {allVotes.length === 0 ? (
              <div className="card-body small text-body-secondary">Brak głosowań.</div>
            ) : (
              <ul className="list-group list-group-flush overflow-y-auto" style={{ maxHeight: 640 }}>
                {seriesList.map((sr) => {
                  const vs = seriesVotes(sr.id);
                  // Blok głosowań: jedna pozycja na liście, prowadzenie w osobnym widoku.
                  // Moduł wyłączony: pozycje istniejącego bloku jako zwykłe wiersze pod nagłówkiem (niżej).
                  if (sr.kind === "SERIES" && on("voteBlocks")) {
                    const left = vs.filter((v) => v.status === "READY").length;
                    return (
                      <li key={`s-${sr.id}`} className="list-group-item py-2 d-flex align-items-center gap-2" data-testid="block-row">
                        <div className="flex-grow-1 min-w-0">
                          <div className="fw-medium" style={{ overflowWrap: "anywhere" }}>
                            <span className="badge text-bg-light border me-2">Blok</span>{sr.title}
                          </div>
                          <div className="small text-body-secondary">
                            {BLOCK_STATE_LABEL[sr.state ?? "PREPARED"]} - pozostało {left} z {vs.length}
                            {vs.some((v) => v.status === "OPEN") && <span className="text-primary fw-semibold"> - głosowanie trwa</span>}
                          </div>
                        </div>
                        <button className="btn btn-sm btn-primary" onClick={() => setBlockViewId(sr.id)}>Otwórz</button>
                      </li>
                    );
                  }
                  const nextId = vs.find((v) => v.status === "READY")?.id;
                  const el = sr.election;
                  const canNext = el && (el.proposal.kind === "ROUND" || el.proposal.kind === "RUNOFF");
                  return [
                    <li key={`s-${sr.id}`} className="list-group-item py-2 bg-body-tertiary d-flex flex-wrap align-items-center gap-2">
                      <div className="flex-grow-1 min-w-0">
                        <span className="small fw-semibold">{sr.kind === "SERIES" ? "Blok" : "Wybory"}: {sr.title}</span>
                        {sr.description && <div className="small text-body-secondary" style={{ overflowWrap: "anywhere" }}>{sr.description}</div>}
                        {el && <span className="small text-body-secondary"> - miejsc {el.seats}, wybrani: {el.elected.length ? el.elected.join(", ") : "-"}, pozostało {el.remainingSeats}</span>}
                      </div>
                      {el && state.status !== "CLOSED" && (
                        <button className={`btn btn-sm${canNext ? " btn-primary" : ""}`} disabled={!canNext} onClick={() => setNextRoundSeries(sr)}>Kolejna tura…</button>
                      )}
                      {state.status !== "CLOSED" && sr.kind === "ELECTION" && (
                        <div className="dropdown">
                          <button className="btn btn-sm dropdown-toggle" type="button" data-bs-toggle="dropdown" aria-expanded="false" aria-label={`Wybory ${sr.title}: czynności`}>Wybory</button>
                          <ul className="dropdown-menu dropdown-menu-end">
                            <li><button type="button" className="dropdown-item" onClick={() => setSeriesModal({ series: sr })}>Kolejność i skład…</button></li>
                            <li><button type="button" className="dropdown-item text-danger" onClick={() => act(`/api/vote-series/${sr.id}`, undefined, { title: "Rozwiązać wybory?", message: "Głosowania zostaną jako zwykłe.", confirmLabel: "Rozwiąż" }, "DELETE", "Wybory zostały rozwiązane.")}>Rozwiąż</button></li>
                          </ul>
                        </div>
                      )}
                    </li>,
                    ...vs.filter((v) => v.status !== "OPEN").map((v) => {
                      const i = vs.indexOf(v);
                      const prev = i > 0 ? vs[i - 1] : null;
                      const changed = prev && (scopeOf(prev) ?? "") !== (scopeOf(v) ?? "") ? (scopeOf(prev) ?? "cały skład") : null;
                      return voteRow(v, { pos: i + 1, scopeChanged: changed, next: v.id === nextId });
                    }),
                  ];
                })}
                {plannedVotes.length > 0 && (
                  <li className="list-group-item py-1 small fw-semibold text-body-secondary bg-body-tertiary position-sticky top-0 z-1">
                    Zaplanowane ({plannedVotes.length})
                  </li>
                )}
                {plannedVotes.map((v) => voteRow(v))}
                {doneVotes.length > 0 && (
                  <li className="list-group-item py-1 small fw-semibold text-body-secondary bg-body-tertiary position-sticky top-0 z-1">
                    Przeprowadzone ({doneVotes.length})
                  </li>
                )}
                {doneVotes.map((v) => voteRow(v))}
              </ul>
            )}
          </div>

          </>)}

          {/* Lista mówców dla aktualnego punktu */}
          <SpeakersPanel
            agendaItemId={currentItem?.id ?? null}
            meetingId={state.id}
            list={listForItem(currentItem?.id) ?? null}
            participants={state.participants.map((p) => ({
              id: p.id, userId: p.userId, name: p.name, hasVotingRight: p.hasVotingRight,
            }))}
            onUpdate={refetch}
          />
          {on("preVoteQuestions") && (() => {
            // Kolejka pytań: otwarte zapisy albo kolejka z oczekującymi (po zamknięciu zapisów).
            const ql = questionLists.find((l) => l.questionsOpen) ?? questionLists.find((l) => l.entries.some((e) => e.status === "WAITING" || e.status === "SPEAKING"));
            const qv = ql ? state.votes.find((v) => v.id === ql.voteId) : null;
            if (!ql || !qv) return null;
            return (
              <SpeakersPanel
                agendaItemId={null}
                meetingId={state.id}
                list={ql}
                questions={{ title: `Pytania${ql.questionsOpen ? "" : " (zapisy zamknięte)"}: ${qv.title.length > 60 ? `${qv.title.slice(0, 60)}…` : qv.title}` }}
                participants={state.participants.map((p) => ({ id: p.id, userId: p.userId, name: p.name, hasVotingRight: p.hasVotingRight }))}
                onUpdate={refetch}
              />
            );
          })()}
          {state.speakerLists && (
            <FutureSignupsPanel
              agenda={state.agenda}
              speakerLists={state.speakerLists}
              currentItemId={currentItem?.id ?? null}
              act={act}
              participants={state.participants.map((p) => ({ userId: p.userId, name: p.name, hasVotingRight: p.hasVotingRight }))}
            />
          )}
          <FormalMotionsPanel
            meetingId={state.id}
            allowAnytime={state.allowFormalMotionsAnytime ?? true}
            onToggleAllow={(value) => act(`/api/meetings/${state.id}`, { allowFormalMotionsAnytime: value }, undefined, "PATCH")}
            participants={state.participants.map((p) => ({ userId: p.userId, name: p.name, hasVotingRight: p.hasVotingRight }))}
          />
          <DiscussionClockPanel meetingId={state.id} />
        </div>

        {/* RIGHT - sterowanie ekranem, obecność, komunikaty */}
        <div className="col-12 col-md-6 col-xl-3 d-flex flex-column gap-3 pg-right">

          {/* Sterowanie widokiem prezentacyjnym */}
          <DisplayControlPanel
            meetingId={state.id}
            displayToken={state.displayToken}
            state={state.display}
            agenda={state.agenda}
            votes={state.votes.map(v => ({ id: v.id, number: v.number, title: v.title, status: v.status, type: v.type, optionsCount: v.options.length, pinRequired: v.pinRequired }))}
            onUpdate={refetch}
          />

          {state.status !== "CLOSED" && state.status !== "ARCHIVED" && state.status !== "CANCELLED" && <ReadinessCard meetingId={state.id} />}

          <AttendanceCheckPanel
            meetingId={state.id}
            activeCheckId={state.activeAttendanceCheckId ?? null}
            selfCheckEnabled={state.attendanceSelfCheckEnabled ?? true}
            onToggleSelfCheck={(value) => act(`/api/meetings/${state.id}`, { attendanceSelfCheckEnabled: value }, undefined, "PATCH")}
            onDownloadPdf={downloadCheckReport}
            participants={state.participants.map((p) => ({ id: p.id, userId: p.userId, name: p.name, hasVotingRight: p.hasVotingRight, groupShort: p.groupShort, present: p.attendance === "PRESENT" }))}
          />

          {(state.unitStats?.length ?? 0) > 0 && (
            <div className="card">
              <SectionHeader title="Grupy posiedzenia" />
              <ul className="list-group list-group-flush">
                {state.unitStats!.map((u) => (
                  <li key={u.id} className="list-group-item">
                    <div className="fw-semibold">{u.name}</div>
                    <div className="small d-flex flex-wrap gap-3">
                      <span>skład {u.voting}</span>
                      {u.members !== u.voting && <span>bez prawa głosu {u.members - u.voting}</span>}
                      <span>obecni {u.present}</span>
                      <span className={u.met ? "text-success" : "text-danger fw-semibold"}>kworum {u.required}{u.met ? "" : " - brak"}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Komunikaty obsługi do prowadzącego (prywatne) */}
          <ChairMessagesCard meetingId={state.id} agenda={state.agenda} />

          {/* Komunikaty */}
          <MessagesPanel meetingId={state.id} messages={state.messages} pending={pending} onPublished={refetch} />

          {/* Materiały całego posiedzenia (bez przypisania do punktu porządku) */}
          <div className="card">
            <SectionHeader title="Materiały posiedzenia" />
            <div className="card-body">
              <AttachmentsManager meetingId={state.id} />
            </div>
          </div>

          {on("dispatch") && (
            <div className="card">
              <SectionHeader title="E-mail" />
              <div className="card-body">
                <button className="btn btn-sm" onClick={() => setEmailModalOpen(true)}>Wyślij e-mail</button>
              </div>
            </div>
          )}
        </div>
      </div>
      </>
      )}

      {emailModalOpen && (
        <EmailMeetingModal
          meetingId={state.id}
          participants={state.participants.map((p) => ({ userId: p.userId, name: p.name, hasVotingRight: p.hasVotingRight }))}
          onClose={() => setEmailModalOpen(false)}
        />
      )}

      {/* Composer głosowania (modal) */}
      {resultsModal && (() => {
        // "Zamknij" chowa wynik z prezentacji (odpina). Wynik pojawił się tam automatycznie
        // po zakończeniu głosowania - operator go tu tylko zamyka/ukrywa.
        const closeResults = () => { act(`/api/meetings/${state.id}/display`, { displayPinnedVoteId: null, displayMode: "AUTO" }, undefined, "PATCH"); setResultsModal(null); };
        return (
        <Modal
          title="Wynik głosowania"
          onClose={closeResults}
          headerExtra={<span className="small text-body-secondary">nr {resultsModal.number ?? "-"}</span>}
          footer={<>
            <button
              className="btn me-auto"
              disabled={pdfBusy === resultsModal.id}
              onClick={() => downloadOneReport(resultsModal.id)}
              title="Pobierz raport PDF z tego głosowania"
            >
              {pdfBusy === resultsModal.id ? "Generowanie…" : <><IconDownload size={15} /> Raport PDF</>}
            </button>
            <button className="btn btn-primary" onClick={closeResults}>Zamknij (ukryj z prezentacji)</button>
          </>}
        >
              <div className="small text-body-secondary">{labelForType(resultsModal.type)}</div>
              <div className="fw-semibold mb-3" style={{ overflowWrap: "anywhere" }}>{resultsModal.title}</div>

              {resultsModal.type === "QUORUM" ? (
                <>
                  <div className="fs-5 fw-semibold mb-2">Sprawdzenie kworum</div>
                  <div>Potwierdziło obecność: <strong>{resultsModal.resultCastCount ?? 0}</strong> z {resultsModal.resultEligibleCount ?? 0} uprawnionych</div>
                </>
              ) : resultsModal.type === "LIST" ? (
                <>
                  <div className="small mb-2 text-body-secondary">{resultsModal.pollMode ? "Liczba wskazań:" : "Liczba głosów na kandydata:"}</div>
                  <ul className="list-group">
                    {[...resultsModal.options].sort((a, b) => (b.resultCount ?? 0) - (a.resultCount ?? 0)).map((o) => (
                      <li key={o.id} className="list-group-item d-flex align-items-center justify-content-between gap-2 py-1">
                        <span>{o.label}</span>
                        <span className="fw-semibold num">{o.resultCount ?? 0}</span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : resultsModal.type === "PACKAGE" ? (
                <>
                  <div className="small mb-2 text-body-secondary">Wyniki per pozycja:</div>
                  <ul className="list-group">
                    {resultsModal.options.map((o, i) => (
                      <li key={o.id} className="list-group-item py-1">
                        <div className="fw-medium">{o.positionNumber ?? i + 1}. {o.label}</div>
                        <div className="small d-flex flex-wrap gap-3">
                          <span className="text-success">za {o.packageYes ?? 0}</span>
                          <span className="text-danger">przeciw {o.packageNo ?? 0}</span>
                          <span className="text-warning">wstrzym. {o.packageAbstain ?? 0}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <>
                  {(resultsModal.resultPassed !== null || resultsModal.resultQuorumMet === false) && (
                    <div data-decision className={`fs-4 fw-semibold mb-2 ${resultsModal.resultPassed == null ? "text-warning-emphasis" : resultsModal.resultPassed ? "text-success" : "text-danger"}`}>
                      {decisionText(resultsModal)}
                    </div>
                  )}
                  <div className="row row-cols-3 g-0 border rounded-2 overflow-hidden text-center">
                    <div className="col py-2 border-end">
                      <div className="num fs-3 fw-semibold text-success">{resultsModal.resultYes ?? 0}</div>
                      <div className="small text-body-secondary">Za</div>
                    </div>
                    <div className="col py-2 border-end">
                      <div className="num fs-3 fw-semibold text-danger">{resultsModal.resultNo ?? 0}</div>
                      <div className="small text-body-secondary">Przeciw</div>
                    </div>
                    <div className="col py-2">
                      <div className="num fs-3 fw-semibold text-warning">{resultsModal.resultAbstain ?? 0}</div>
                      <div className="small text-body-secondary">Wstrzym.</div>
                    </div>
                  </div>
                </>
              )}

              <div className="small mt-3 text-body-secondary">
                {resultsModal.type === "QUORUM" ? "Potwierdziło" : "Głosowało"} {resultsModal.resultCastCount ?? 0} z {resultsModal.resultEligibleCount ?? 0} uprawnionych
              </div>
              {resultsModal.figures && resultsModal.type !== "QUORUM" && <FiguresLine f={resultsModal.figures} />}
              {resultsModal.resultWeights && <WeightsLine w={resultsModal.resultWeights} />}

              {/* Przełączanie stron na PREZENTACJI - dostępne wprost w oknie wyników, bo gdy wynik
                  jest wpięty jako komunikat, strzałki panelu prezentacji bywają zasłonięte. */}
              {/* Przełączanie stron wyników na PREZENTACJI (lista i pakiet) - zawsze widoczne.
                  Strzałki zmieniają stronę o -1 / +1; prezentacja sama ogranicza numer do liczby stron. */}
              {(resultsModal.type === "LIST" || resultsModal.type === "PACKAGE") && (
                <div className="d-flex flex-wrap align-items-center justify-content-center gap-2 mt-3 pt-3 border-top">
                  <button
                    className="btn btn-sm"
                    disabled={pending || (state.display?.candidatePage ?? 0) <= 0}
                    onClick={() => act(`/api/meetings/${state.id}/display`, { displayCandidatePage: Math.max(0, (state.display?.candidatePage ?? 0) - 1) }, undefined, "PATCH")}
                  ><IconArrowLeft size={14} /> poprzednia strona</button>
                  <span className="small text-body-secondary">strona {(state.display?.candidatePage ?? 0) + 1}</span>
                  <button
                    className="btn btn-sm"
                    disabled={pending || (state.display?.candidatePage ?? 0) >= Math.max(0, resultsModal.options.length - 1)}
                    onClick={() => act(`/api/meetings/${state.id}/display`, { displayCandidatePage: Math.min(Math.max(0, resultsModal.options.length - 1), (state.display?.candidatePage ?? 0) + 1) }, undefined, "PATCH")}
                  >następna strona <IconArrowRight size={14} /></button>
                </div>
              )}
        </Modal>
        );
      })()}

      {moveVote && (
        <MoveModal vote={blockVote(moveVote)} blocks={blocks} votesOf={(sid) => seriesVotes(sid).map(blockVote)}
          onClose={() => setMoveVote(null)} onDone={() => { setMoveVote(null); refetch(); }} />
      )}
      {bulkBlock && <BulkSettingsModal block={bulkBlock} onClose={() => setBulkBlock(null)} onDone={() => { setBulkBlock(null); refetch(); }} />}
      {seriesModal && (
        <SeriesModal meetingId={state.id} series={seriesModal.series} initialIds={seriesModal.initialIds} votes={seriesVoteData()}
          kinds={{ SERIES: on("voteBlocks"), ELECTION: on("elections") }} defaultKind={seriesModal.kind}
          onClose={() => setSeriesModal(null)} onDone={() => { setSeriesModal(null); setBlockSel(new Set()); void refetch(); }} />
      )}
      {nextRoundSeries && (() => {
        const fresh = (state.voteSeries ?? []).find((x) => x.id === nextRoundSeries.id);
        return fresh?.election ? (
          <NextRoundModal series={fresh} votes={seriesVoteData()} onClose={() => setNextRoundSeries(null)} onDone={() => { setNextRoundSeries(null); void refetch(); }} />
        ) : null;
      })()}
      {importOpen && (
        <BulkImportModal
          meetingId={state.id}
          agenda={state.agenda.map((a) => ({ id: a.id, number: a.number, title: a.title }))}
          onClose={() => setImportOpen(false)}
          onDone={() => { setImportOpen(false); refetch(); }}
        />
      )}

      {opinionVote && <OpinionFromVoteModal vote={opinionVote} onClose={() => setOpinionVote(null)} />}
      {votesReportOpen && (
        <VotesReportModal meetingId={state.id} onClose={() => setVotesReportOpen(false)}
          votes={state.votes.filter((v) => v.status === "CLOSED")} agenda={state.agenda} sittings={state.sittings}
          blocks={(state.voteSeries ?? []).filter((x) => x.kind === "SERIES").map((x) => ({ id: x.id, title: x.title }))} />
      )}
      {sittingModal && (
        <SittingModal
          mode={sittingModal}
          meetingId={state.id}
          next={nextSitting}
          defaultLocation={state.location ?? null}
          onClose={() => setSittingModal(null)}
          onDone={async () => { setSittingModal(null); await refetch(); }}
        />
      )}
      {memosItemId && (() => { const it = state.agenda.find((x) => x.id === memosItemId); return it ? <AgendaMemosModal item={it} onClose={() => setMemosItemId(null)} /> : null; })()}
      {jointFromId && (
        <JointDiscussionModal
          meetingId={state.id}
          fromId={jointFromId}
          agenda={state.agenda}
          groups={jointGroupsList}
          speakerLists={state.speakerLists ?? []}
          onClose={() => setJointFromId(null)}
          onDone={() => { setJointFromId(null); refetch(); }}
        />
      )}
      {scopeCheckVoteId && <ScopeCheckModal voteId={scopeCheckVoteId} onClose={() => setScopeCheckVoteId(null)} />}

      {composerMode && (
        <VoteComposerModal
          meetingId={state.id}
          meetingName={state.name}
          mode={composerMode}
          agendaItemId={
            composerMode === "item" ? (currentItem?.id ?? null)
            : composerMode === "plan" ? (planningItem?.id ?? null)
            : null
          }
          agendaItemTitle={
            composerMode === "item" ? currentItem?.title
            : composerMode === "plan" ? planningItem?.title
            : undefined
          }
          agenda={state.agenda}
          orgUnits={on("jointCommittees") ? (state.orgUnits ?? []) : []}
          features={state.features}
          participants={state.participants.filter((p) => p.hasVotingRight).map((p) => ({
            id: p.id, name: p.name, groupShort: p.groupShort,
          }))}
          prepareOnly={!!insertAt}
          onClose={() => { setComposerMode(null); setPlanningItem(null); setInsertAt(null); }}
          onCreated={(voteId) => {
            setComposerMode(null); setPlanningItem(null);
            // Wstawienie nowej pozycji w wybrane miejsce bloku (bez otwierania).
            if (insertAt && voteId) {
              const at = insertAt; setInsertAt(null);
              blockItem(at.seriesId, { action: "add", voteIds: [voteId], index: at.index }, "Dodano pozycję do bloku.").then(() => setBlockPick((m) => ({ ...m, [at.seriesId]: voteId })));
            } else { setInsertAt(null); refetch(); }
          }}
        />
      )}

      {itemVote && (
        <VoteItemDialog
          vote={itemVote}
          agenda={state.agenda}
          onClose={() => setItemVote(null)}
          onSaved={() => { setItemVote(null); refetch(); }}
        />
      )}

      {editComposerVote && (
        <VoteComposerModal
          features={state.features}
          meetingId={state.id}
          meetingName={state.name}
          mode={editComposerVote.adHoc ? "adhoc" : "item"}
          agendaItemId={null}
          agenda={state.agenda}
          participants={state.participants.map((p) => ({ id: p.id, name: p.name, groupShort: p.groupShort ?? null }))}
          editVote={editComposerVote}
          irrelevance={on("voteBlocks") && editComposerVote.type === "STANDARD" && !editComposerVote.pollMode
            ? { vote: blockVote(editComposerVote), votes: state.votes.map(blockVote), onSaved: refetch } : undefined}
          onClose={() => setEditComposerVote(null)}
          onCreated={() => { setEditComposerVote(null); refetch(); }}
        />
      )}

      {signupsItemId && (() => {
        const item = state.agenda.find((x) => x.id === signupsItemId);
        const sl = listForItem(signupsItemId);
        if (!item || !sl) return null;
        return (
          <Modal
            title={`Zapisani - ${item.unnumbered ? item.title : `pkt ${item.number}. ${item.title}`}`}
            onClose={() => setSignupsItemId(null)}
          >
            <p className="small text-body-secondary">
              Kolejność, w jakiej osoby pojawią się na liście mówców po rozpoczęciu punktu (zapisy z priorytetem na początku).
              Do przyszłych punktów możliwy jest wyłącznie zwykły zapis - z priorytetem albo bez.
            </p>
            <FutureSignupList
              list={sl}
              participants={state.participants.map((p) => ({ userId: p.userId, name: p.name, hasVotingRight: p.hasVotingRight }))}
              act={act}
            />
          </Modal>
        );
      })()}

      {editVote && (
        <EditVoteModal
          initialTitle={editVote.title}
          initialContext={editVote.context}
          showContext={editVote.adHoc}
          onClose={() => setEditVote(null)}
          onSubmit={submitEditVote}
        />
      )}

      {recomputeVote && (
        <RecomputeMajorityModal
          vote={recomputeVote}
          onClose={() => setRecomputeVote(null)}
          onDone={() => { setRecomputeVote(null); refetch(); }}
        />
      )}

      {editingMeeting && (
        <EditMeetingModal
          meetingId={state.id}
          initialName={state.name}
          initialNumber={state.number}
          initialScheduledAt={state.scheduledAt}
          initialLocation={state.location ?? ""}
          initialNameInflected={state.nameInflected ?? ""}
          initialLocationInflected={state.locationInflected ?? ""}
          settings={state.settings}
          onClose={() => setEditingMeeting(false)}
          onSaved={() => { setEditingMeeting(false); refetch(); }}
        />
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
//  Przygotowanie posiedzenia (PREPARED/DRAFT - przed "Otwórz posiedzenie")
//  Pełny panel (głosowania na żywo, mówcy, obecność...) nie ma tu jeszcze sensu -
//  operator dostaje edytor porządku obrad i planer głosowań.
// ─────────────────────────────────────────────────────────────────────────

function PreparationView({
  meetingId, meetingName, meetingNumber, agenda, votes, onPlanVote, onEditVote, onChanged,
}: {
  meetingId: string;
  meetingName: string;
  meetingNumber: string;
  agenda: { id: string; order: number; number: string; title: string; status: AgendaItemStatus; isSubItem?: boolean; unnumbered?: boolean }[];
  votes: { id: string; title: string; agendaItemId: string | null; status: string }[];
  onPlanVote: (item: { id: string; title: string }) => void;
  onEditVote: (voteId: string) => void;
  onChanged: () => void;
}) {
  return (
    <div className="d-flex flex-column gap-4" style={{ maxWidth: 1100, marginInline: "auto" }}>
      <div className="alert alert-secondary d-flex align-items-center gap-2 mb-0">
        <span>
          Posiedzenie jeszcze nie zostało otwarte - pełny panel (głosowania na żywo, lista mówców,
          obecność) pojawi się po kliknięciu <strong>„Otwórz posiedzenie"</strong> w nagłówku.
          Teraz można przygotować porządek obrad i zaplanować głosowania - pojedyncze przyciskiem
          „+ Głosowanie” przy punkcie, a hurtowo (seryjnie) w planerze poniżej.
        </span>
      </div>
      <ReadinessCard meetingId={meetingId} />
      <AgendaEditorClient
        embedded
        meetingId={meetingId}
        meetingName={meetingName}
        meetingNumber={meetingNumber}
        initialAgenda={agenda}
        initialVotes={votes}
        onPlanVote={onPlanVote}
        onEditVote={onEditVote}
      />
      <VotePlannerCard meetingId={meetingId} agenda={agenda} onCreated={onChanged} />
      <MeetingParticipantsLoader meetingId={meetingId} meetingName={meetingName} meetingNumber={meetingNumber} />
    </div>
  );
}

// Planer głosowań - hurtowe tworzenie głosowań. Dwa tryby: "Z porządku obrad" (po jednym
// głosowaniu na zaznaczony punkt, z jego nazwą - endpoint bulk-by-agenda) i "Dowolne nazwy"
// (dowolna lista tytułów, jeden na linię - endpoint bulk, ten sam co "Importuj z tekstu" w
// pełnym panelu); w trybie dowolnym głosowanie można opcjonalnie przypiąć do punktu porządku
// albo zostawić "poza porządkiem" (ad hoc, bez punktu).
function VotePlannerCard({
  meetingId, agenda, onCreated,
}: {
  meetingId: string;
  agenda: { id: string; number: string; title: string; unnumbered?: boolean }[];
  onCreated?: () => void;
}) {
  const [mode, setMode] = useState<"agenda" | "text">("agenda");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [text, setText] = useState("");
  const [linkAgendaItemId, setLinkAgendaItemId] = useState<string>("");
  const [voteType, setVoteType] = useState<"STANDARD" | "QUORUM">("STANDARD");
  const [visibility, setVisibility] = useState<"OPEN" | "SECRET">("OPEN");
  const [majorityKind, setMajorityKind] = useState<MajorityKind>("SIMPLE");
  const [majorityBase, setMajorityBase] = useState<MajorityBase>("OF_VOTERS");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);

  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function submit() {
    setBusy(true); setError(null); setDone(null);
    const url = mode === "agenda" ? `/api/meetings/${meetingId}/votes/bulk-by-agenda` : `/api/meetings/${meetingId}/votes/bulk`;
    const body = mode === "agenda"
      ? { agendaItemIds: Array.from(selected), type: voteType, visibility, majorityKind, majorityBase }
      : { text, type: voteType, visibility, majorityKind, majorityBase, adHoc: linkAgendaItemId === "", agendaItemId: linkAgendaItemId || null };
    const r = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    setBusy(false);
    if (!r.ok) { setError(await readUserError(r)); return; }
    setDone(mode === "agenda" ? selected.size : lines.length);
    onCreated?.();
    setSelected(new Set());
    setText("");
  }

  const count = mode === "agenda" ? selected.size : lines.length;

  return (
    <div className="card">
      <CardHeader title="Planer głosowań" />
      <div className="card-body">
        <p className="text-body-secondary small mb-3">
          Utwórz głosowania z wyprzedzeniem - zostaną zapisane jako „Przygotowane" i uruchomisz je
          ręcznie po rozpoczęciu obrad.
        </p>
        <div className="btn-group mb-3" role="group">
          <button type="button" className={`btn btn-sm ${mode === "agenda" ? "btn-primary" : "btn-outline-secondary"}`} onClick={() => setMode("agenda")}>Z porządku obrad</button>
          <button type="button" className={`btn btn-sm ${mode === "text" ? "btn-primary" : "btn-outline-secondary"}`} onClick={() => setMode("text")}>Dowolne nazwy</button>
        </div>
        {mode === "agenda" ? (
          agenda.length === 0 ? (
            <p className="text-body-secondary small mb-0">Brak punktów porządku obrad.</p>
          ) : (
            <div className="list-group mb-3" style={{ maxHeight: 260, overflowY: "auto" }}>
              {agenda.map((a) => (
                <label key={a.id} className="list-group-item list-group-item-action d-flex align-items-start gap-2">
                  <input type="checkbox" className="form-check-input flex-shrink-0" style={{ marginTop: ".2rem" }} checked={selected.has(a.id)} onChange={() => toggle(a.id)} />
                  <span className="num text-body-secondary flex-shrink-0 text-end" style={{ minWidth: "2.5rem" }}>{a.unnumbered ? "-" : `${a.number}.`}</span>
                  <span className="flex-grow-1" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{a.title}</span>
                </label>
              ))}
            </div>
          )
        ) : (
          <>
            <textarea
              className="form-control mb-2"
              rows={5}
              placeholder={"Jedna linia = jedno głosowanie, dowolna nazwa, np.:\nPrzyjęcie porządku obrad\nWniosek radnego Kowalskiego o zmianę porządku"}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="mb-3">
              <label className="form-label" htmlFor="vp-item">Przypisz do punktu porządku (opcjonalnie)</label>
              <select id="vp-item" className="form-select" value={linkAgendaItemId} onChange={(e) => setLinkAgendaItemId(e.target.value)}>
                <option value="">- poza porządkiem (ad hoc) -</option>
                {agenda.map((a) => (
                  <option key={a.id} value={a.id}>{a.unnumbered ? "" : `${a.number}. `}{a.title.length > 90 ? a.title.slice(0, 90) + "…" : a.title}</option>
                ))}
              </select>
            </div>
          </>
        )}
        <div className="row g-3 mb-3">
          <div className="col-6 col-md-3">
            <label className="form-label" htmlFor="vp-type">Rodzaj</label>
            <select id="vp-type" className="form-select" value={voteType} onChange={(e) => setVoteType(e.target.value as "STANDARD" | "QUORUM")}>
              <option value="STANDARD">Zwykłe</option>
              <option value="QUORUM">Kworum</option>
            </select>
          </div>
          <div className="col-6 col-md-3">
            <label className="form-label" htmlFor="vp-vis">Jawność</label>
            <select id="vp-vis" className="form-select" value={visibility} onChange={(e) => setVisibility(e.target.value as "OPEN" | "SECRET")}>
              <option value="OPEN">Jawne</option>
              <option value="SECRET">Tajne</option>
            </select>
          </div>
          <div className="col-6 col-md-3">
            <label className="form-label" htmlFor="vp-maj">Większość</label>
            <select id="vp-maj" className="form-select" value={majorityKind} onChange={(e) => setMajorityKind(e.target.value as MajorityKind)}>
              <option value="SIMPLE">Zwykła</option>
              <option value="ABSOLUTE">Bezwzględna</option>
              <option value="QUALIFIED_TWO_THIRDS">Kwalifikowana 2/3</option>
              <option value="QUALIFIED_THREE_FIFTHS">Kwalifikowana 3/5</option>
            </select>
          </div>
          <div className="col-6 col-md-3">
            <label className="form-label" htmlFor="vp-base">Podstawa</label>
            <select id="vp-base" className="form-select" value={majorityBase} onChange={(e) => setMajorityBase(e.target.value as MajorityBase)} disabled={majorityKind === "SIMPLE"}>
              <option value="OF_VOTERS">Głosujących</option>
              <option value="OF_PRESENT">Obecnych</option>
              <option value="OF_FULL_BODY">Ustawowego składu</option>
            </select>
          </div>
        </div>
        {error && <div className="text-danger small mb-2">{error}</div>}
        {done != null && <div className="text-success small mb-2">Utworzono {done} głosowań.</div>}
        <button className="btn btn-primary" disabled={busy || count === 0} onClick={submit}>
          {busy ? "Tworzę…" : `Utwórz ${count || ""} głosowań`.trim()}
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
//  Aktywne głosowanie z live counterem
// ─────────────────────────────────────────────────────────────────────────

function ActiveVotePanel({
  vote, headerRight, onClose, onInterrupt, onCancel, pending, participants, onCastByOperator, onCastListByOperator, onCastPackageByOperator, onResetByOperator, scopeLabel, proxyCast = true,
}: {
  scopeLabel?: string | null;
  vote: VoteState;
  headerRight?: React.ReactNode;
  onClose: () => void;
  onInterrupt: () => void;
  onCancel: () => void;
  pending: boolean;
  participants: { userId: string; name: string; hasVotingRight: boolean; attendance: AttendanceStatus | null }[];
  onCastByOperator: (userId: string, choice: "YES" | "NO" | "ABSTAIN") => void;
  proxyCast?: boolean;
  onCastListByOperator: (userId: string, selectedOptionIds: string[]) => void;
  onCastPackageByOperator: (userId: string, packageChoices: { optionId: string; choice: "YES" | "NO" | "ABSTAIN" }[]) => void;
  onResetByOperator: (userId: string) => void;
}) {
  const [counter, setCounter] = useState<{
    castCount: number; pendingCount: number;
    yes: number; no: number; abstain: number;
    perOption: { id: string; label: string; count: number }[];
    packageOptions?: { id: string; label: string; yes: number; no: number; abstain: number }[];
    castByUser?: Record<string, { choice: string | null; optionIds: string[] }>;
    votedUserIds?: string[];
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const r = await fetch(`/api/votes/${vote.id}/counter`, { cache: "no-store" });
        if (r.ok && !cancelled) setCounter(await r.json());
      } catch { /* */ }
    };
    tick();
    const i = setInterval(tick, 1500);
    return () => { cancelled = true; clearInterval(i); };
  }, [vote.id]);

  const isList = vote.type === "LIST";

  const denom = vote.type === "QUORUM" ? (vote.resultEligibleCount ?? 0) : (vote.resultPresentCount ?? 0);
  const pct = counter ? Math.min(100, (counter.castCount / Math.max(1, denom)) * 100) : 0;

  return (
    <div className="card border-danger-subtle">
      <SectionHeader title="Trwa głosowanie" tone="live" right={headerRight} />
      <div className="card-body d-flex flex-column gap-3">
        <div>
          <div className="small text-body-secondary">
            {vote.visibility === "OPEN" ? "Jawne" : "Tajne"}{vote.boothMode ? " - tryb kotarkowy" : ""} - {vote.pollMode ? "ankieta" : `${labelForType(vote.type)} - ${formatMajority(vote.majorityKind, vote.majorityBase)}`}
          </div>
          <h3 className="fs-5 mb-0 mt-1" style={{ overflowWrap: "anywhere" }}>{vote.title}</h3>
          {scopeLabel && <div className="fw-semibold mt-1">Głosuje: {scopeLabel}</div>}
          {vote.voteQuorum && (vote.orgUnitIds?.length ?? 0) > 0 && (
            <div className={`small mt-1${vote.voteQuorum.met ? " text-body-secondary" : " text-danger fw-semibold"}`}>
              Kworum: obecnych {vote.voteQuorum.present}, wymagane {vote.voteQuorum.required}{vote.voteQuorum.met ? "" : " - brak kworum"}
            </div>
          )}
        </div>

        {vote.pinRequired && vote.pinCode && (
          <div className="alert alert-info d-flex align-items-center gap-3 mb-0 py-2">
            <span className="small fw-semibold">PIN głosowania</span>
            <span className="mono fs-4 fw-bold" style={{ letterSpacing: ".2em" }}>{vote.pinCode}</span>
          </div>
        )}

        {/* Pasek postępu - ile osób zagłosowało (dla kworum: w stosunku do uprawnionych) */}
        <div>
          <div className="d-flex justify-content-between small mb-1">
            <span className="text-body-secondary">{vote.type === "QUORUM" ? "Potwierdziło obecność" : "Oddało głos"}</span>
            <span className="mono fw-semibold">
              {counter?.castCount ?? "-"}
              <span className="text-body-secondary fw-normal"> / {denom || "?"}</span>
            </span>
          </div>
          <div className="progress" role="progressbar" aria-label="Oddane głosy" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} style={{ height: 8 }}>
            <div className="progress-bar" style={{ width: `${pct}%`, transition: "width 300ms ease" }} />
          </div>
        </div>

        {/* Tryb kotarkowy: zamiast liczników - panel kabiny. Serwer i tak nie zwraca liczników
            do zamknięcia (przy jednej osobie w kabinie zdradzałyby jej wybór). */}
        {vote.boothMode ? (
          <BoothPanel voteId={vote.id} />
        ) : vote.type === "QUORUM" ? (
          <div className="border rounded-2 py-3 text-center">
            <div className="small text-body-secondary">Liczba potwierdzeń obecności</div>
            <div className="num fw-semibold text-success lh-1 my-1" style={{ fontSize: "2.75rem" }}>
              {counter?.castCount ?? "-"}
            </div>
            <div className="small text-body-secondary">z {vote.resultEligibleCount ?? "?"} uprawnionych</div>
          </div>
        ) : vote.visibility === "SECRET" ? (
          // Głosowanie tajne: serwer nie zwraca rozkładu głosów przed zamknięciem (także operatorowi).
          <div className="border rounded-2 py-3 px-3 text-center small text-body-secondary">
            Rozkład głosów tajnych będzie dostępny po zamknięciu głosowania.
          </div>
        ) : vote.type === "PACKAGE" ? (
          <div className="table-responsive">
            <table className="table table-bordered table-sm mb-0 align-middle">
              <thead>
                <tr className="table-light">
                  <th>Pozycja</th>
                  <th className="text-center" style={{ width: 72 }}>Za</th>
                  <th className="text-center" style={{ width: 72 }}>Przeciw</th>
                  <th className="text-center" style={{ width: 72 }}>Wstrz.</th>
                </tr>
              </thead>
              <tbody>
                {(counter?.packageOptions ?? vote.options.map((o) => ({ id: o.id, label: o.label, yes: 0, no: 0, abstain: 0 }))).map((o, i) => (
                  <PackageCounterRow key={o.id} idx={i} label={o.label} yes={counter ? o.yes : null} no={counter ? o.no : null} abstain={counter ? o.abstain : null} />
                ))}
              </tbody>
            </table>
          </div>
        ) : !isList ? (
          <div className="row row-cols-3 g-0 border rounded-2 overflow-hidden">
            <BallotCounter label="Za" color="yes" value={counter?.yes} bordered />
            <BallotCounter label="Przeciw" color="no" value={counter?.no} bordered />
            <BallotCounter label="Wstrzymało się" color="abstain" value={counter?.abstain} />
          </div>
        ) : (
          <ul className="list-group">
            {(counter?.perOption ?? vote.options.map((o) => ({ id: o.id, label: o.label, count: 0 }))).map((o, i) => (
              <li key={o.id} className="list-group-item d-flex align-items-center justify-content-between gap-2">
                <span className="min-w-0"><span className="row-num mono small me-1">{i + 1}.</span>{o.label}</span>
                <span className="num fw-semibold">{counter ? o.count : "-"}</span>
              </li>
            ))}
          </ul>
        )}

        {/* Głosowanie w imieniu uczestnika (tylko jawne) */}
        {vote.visibility === "OPEN" && proxyCast && (
          <OperatorOnBehalfPanel
            vote={vote}
            participants={participants}
            onCast={onCastByOperator}
            onCastList={onCastListByOperator}
            onCastPackage={onCastPackageByOperator}
            onReset={onResetByOperator}
            castByUser={counter?.castByUser}
            pending={pending}
          />
        )}

        {/* Głos tajny nie jest nigdzie zapisywany - nie da się go wyzerować; pomyłka = anulowanie i powtórzenie. */}
        {vote.visibility === "SECRET" && vote.type !== "QUORUM" && (
          <p className="small text-body-secondary mb-0">
            Treść głosów tajnych nie jest zapisywana, więc pojedynczego głosu nie można wyzerować. Przy pomyłce anuluj głosowanie i przeprowadź je ponownie.
          </p>
        )}

        <div className="d-flex gap-2 flex-wrap pt-1">
          <button className="btn btn-primary" disabled={pending} onClick={onClose}>Zamknij głosowanie</button>
          <button className="btn" disabled={pending} onClick={onInterrupt}>Przerwij</button>
          <button className="btn btn-danger" disabled={pending} onClick={onCancel}>Anuluj</button>
        </div>
      </div>
    </div>
  );
}

function OperatorOnBehalfPanel({
  vote, participants, onCast, onCastList, onCastPackage, onReset, castByUser, pending,
}: {
  vote: VoteState;
  participants: { userId: string; name: string; hasVotingRight: boolean; attendance: AttendanceStatus | null }[];
  onCast: (userId: string, choice: "YES" | "NO" | "ABSTAIN") => void;
  onCastList: (userId: string, selectedOptionIds: string[]) => void;
  onCastPackage: (userId: string, packageChoices: { optionId: string; choice: "YES" | "NO" | "ABSTAIN" }[]) => void;
  onReset: (userId: string) => void;
  castByUser?: Record<string, { choice: string | null; optionIds: string[] }>;
  pending: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [expandedUser, setExpandedUser] = useState<string | null>(null);
  const eligible = participants.filter((p) => p.hasVotingRight && (vote.type === "QUORUM" || p.attendance === "PRESENT"));
  const filtered = eligible.filter((p) => p.name.toLowerCase().includes(search.toLowerCase()));
  const isList = vote.type === "LIST";
  const isPackage = vote.type === "PACKAGE";
  const choiceLabel = (c: string | null) => c === "YES" ? "ZA" : c === "NO" ? "PRZECIW" : c === "ABSTAIN" ? "WSTRZYM." : "";

  const castCls = (c: string | null) => c === "YES" ? "text-success" : c === "NO" ? "text-danger" : "text-warning";

  return (
    <div className="border rounded-2">
      <button
        type="button"
        className="btn w-100 border-0 rounded-2 d-flex justify-content-between"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="d-inline-flex align-items-center gap-2"><IconUsers size={15} /> Oddaj głos w imieniu uczestnika</span>
        <span className="text-body-secondary">{open ? <IconChevronDown size={14} style={{ transform: "rotate(180deg)" }} /> : <IconChevronDown size={14} />}</span>
      </button>
      {open && (
        <div className="border-top p-2 bg-body-tertiary">
          <input
            className="form-control form-control-sm mb-2"
            placeholder="Wyszukaj uczestnika…"
            aria-label="Wyszukaj uczestnika"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="list-group overflow-y-auto" style={{ maxHeight: 340 }}>
            {filtered.length === 0 && (
              <div className="list-group-item small text-body-secondary">
                Brak obecnych uczestników z prawem głosu.
              </div>
            )}
            {filtered.map((p) => {
              const cast = castByUser?.[p.userId];
              return (
              <div key={p.userId} className="list-group-item">
                <div className="d-flex flex-wrap align-items-center gap-2">
                  <div className="min-w-0 flex-grow-1">
                    <div className="text-truncate" title={p.name}>{p.name}</div>
                    {cast && (
                      <div className={`small fw-semibold ${isList || isPackage ? "text-body-secondary" : castCls(cast.choice)}`}>
                        {isList ? `oddał głos (${cast.optionIds.length})` : isPackage ? "oddał głos w pakiecie" : `oddał: ${choiceLabel(cast.choice)}`}
                      </div>
                    )}
                  </div>
                  <div className="d-flex flex-wrap gap-1">
                    {vote.type === "QUORUM" ? (
                      <button type="button" className="btn btn-yes btn-sm" disabled={pending} onClick={() => onCast(p.userId, "YES")}>Obecny</button>
                    ) : isList || isPackage ? (
                      <button type="button" className="btn btn-sm" disabled={pending} onClick={() => setExpandedUser(expandedUser === p.userId ? null : p.userId)} aria-expanded={expandedUser === p.userId}>
                        {expandedUser === p.userId ? "Zwiń" : (isPackage ? "Wybierz pozycje" : "Wybierz")}
                      </button>
                    ) : (
                      <div className="btn-group btn-group-sm" role="group" aria-label={`Głos w imieniu: ${p.name}`}>
                        <button type="button" className="btn btn-yes" disabled={pending} onClick={() => onCast(p.userId, "YES")} title="Za">Za</button>
                        <button type="button" className="btn btn-no" disabled={pending} onClick={() => onCast(p.userId, "NO")} title="Przeciw">Przeciw</button>
                        <button type="button" className="btn btn-abstain" disabled={pending} onClick={() => onCast(p.userId, "ABSTAIN")} title="Wstrzymuję się">Wstrz.</button>
                      </div>
                    )}
                    {cast && (
                      <button type="button" className="btn btn-sm btn-outline-danger" disabled={pending} onClick={async () => { if (await ask({ title: "Wyzerować głos?", message: `Oddany głos osoby ${p.name} zostanie usunięty.`, confirmLabel: "Wyzeruj głos", danger: true })) onReset(p.userId); }} title="Usuń oddany głos">Zeruj</button>
                    )}
                  </div>
                </div>
                {expandedUser === p.userId && isList && (
                  <OnBehalfListPicker vote={vote} pending={pending} onSubmit={(ids) => { onCastList(p.userId, ids); setExpandedUser(null); }} />
                )}
                {expandedUser === p.userId && isPackage && (
                  <OnBehalfPackagePicker vote={vote} pending={pending} onSubmit={(choices) => { onCastPackage(p.userId, choices); setExpandedUser(null); }} />
                )}
              </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
function OnBehalfListPicker({ vote, pending, onSubmit }: { vote: VoteState; pending: boolean; onSubmit: (ids: string[]) => void }) {
  const [sel, setSel] = useState<string[]>([]);
  const toggle = (id: string) => setSel((s) => s.includes(id) ? s.filter((x) => x !== id) : [...s, id]);
  return (
    <div className="mt-2 pt-2 border-top">
      <div className="d-flex flex-column gap-1 mb-2">
        {vote.options.map((o) => (
          <div key={o.id} className="form-check mb-0">
            <input className="form-check-input" type="checkbox" id={`obl-${o.id}`} checked={sel.includes(o.id)} onChange={() => toggle(o.id)} />
            <label className="form-check-label" htmlFor={`obl-${o.id}`}>{o.label}</label>
          </div>
        ))}
      </div>
      <button type="button" className="btn btn-primary btn-sm" disabled={pending} onClick={() => onSubmit(sel)}>
        Zatwierdź i wyślij głos
      </button>
    </div>
  );
}

// Wybór za/przeciw/wstrzym per pozycja przy głosowaniu pakietowym w imieniu.
function OnBehalfPackagePicker({ vote, pending, onSubmit }: { vote: VoteState; pending: boolean; onSubmit: (choices: { optionId: string; choice: "YES" | "NO" | "ABSTAIN" }[]) => void }) {
  const [choices, setChoices] = useState<Record<string, "YES" | "NO" | "ABSTAIN">>({});
  const set = (optionId: string, choice: "YES" | "NO" | "ABSTAIN") => setChoices((p) => ({ ...p, [optionId]: choice }));
  const meta: { key: "YES" | "NO" | "ABSTAIN"; label: string; cls: string }[] = [
    { key: "YES", label: "Za", cls: "btn-yes" },
    { key: "NO", label: "Przeciw", cls: "btn-no" },
    { key: "ABSTAIN", label: "Wstrz.", cls: "btn-abstain" },
  ];
  return (
    <div className="mt-2 pt-2 border-top">
      <div className="d-flex flex-column gap-2 mb-2">
        {vote.options.map((o, i) => (
          <div key={o.id} className="d-flex flex-wrap align-items-center justify-content-between gap-2">
            <span className="small flex-grow-1 min-w-0">{o.positionNumber ?? i + 1}. {o.label}</span>
            <div className="btn-group btn-group-sm" role="group">
              {meta.map((m) => (
                <button key={m.key} type="button" className={`btn ${choices[o.id] === m.key ? m.cls : ""}`} aria-pressed={choices[o.id] === m.key} disabled={pending} onClick={() => set(o.id, m.key)}>{m.label}</button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <button type="button" className="btn btn-primary btn-sm" disabled={pending || Object.keys(choices).length === 0} onClick={() => onSubmit(Object.entries(choices).map(([optionId, choice]) => ({ optionId, choice })))}>
        Zatwierdź i wyślij głosy
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
//  Modal tworzenia głosowania
// ─────────────────────────────────────────────────────────────────────────

/** Zmiana punktu porządku obrad głosowania (po zakończeniu; przed rozpoczęciem - w oknie edycji). */
function VoteItemDialog({ vote, agenda, onClose, onSaved }: {
  vote: VoteState;
  agenda: { id: string; number: string; title: string; unnumbered?: boolean }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [itemId, setItemId] = useState<string>(vote.agendaItemId ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setError(null);
    const r = await fetch(`/api/votes/${vote.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agendaItemId: itemId || null }),
    });
    setSaving(false);
    if (!r.ok) { setError(await readUserError(r)); return; }
    notify.success(itemId ? "Głosowanie przypisano do punktu." : "Głosowanie nie jest przypisane do punktu.");
    onSaved();
  }
  return (
    <>
      <div className="modal-backdrop show" />
      <div className="modal d-block" tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="vid-title" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="modal-dialog modal-dialog-centered">
          <form className="modal-content" onSubmit={save}>
            <div className="modal-header">
              <h2 id="vid-title" className="modal-title fs-6 fw-semibold me-auto">Punkt porządku obrad</h2>
              <button type="button" className="btn-close" aria-label="Zamknij" onClick={onClose} />
            </div>
            <div className="modal-body d-flex flex-column gap-2">
              <div className="small text-body-secondary" style={{ overflowWrap: "anywhere" }}>
                Głosowanie{vote.number != null ? ` nr ${vote.number}` : ""}: {vote.title}
              </div>
              <label className="form-label mb-0" htmlFor="vid-item">Przypisz do punktu</label>
              <select id="vid-item" className="form-select" autoFocus value={itemId} onChange={(e) => setItemId(e.target.value)}>
                <option value="">Bez przypisania do punktu</option>
                {agenda.map((a) => (
                  <option key={a.id} value={a.id}>{a.unnumbered || !a.number ? "" : `${a.number}. `}{a.title.length > 90 ? `${a.title.slice(0, 90)}…` : a.title}</option>
                ))}
              </select>
              {error && <div className="alert alert-danger py-2 mb-0 small">{error}</div>}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={onClose}>Anuluj</button>
              <button type="submit" className="btn btn-primary" disabled={saving || itemId === (vote.agendaItemId ?? "")}>
                {saving ? "Zapisuję…" : "Zapisz"}
              </button>
            </div>
          </form>
        </div>
      </div>
    </>
  );
}

// Dyskusja łączna (rozdz. 8): wybór punktów i podgląd zgłoszeń po połączeniu. Zgłoszenia nie są
// usuwane ani zmieniane; powtórne zgłoszenia tej samej osoby są oznaczone do uporządkowania.
function JointDiscussionModal({ meetingId, fromId, agenda, groups, speakerLists, onClose, onDone }: {
  meetingId: string;
  fromId: string;
  agenda: MeetingClientState["agenda"];
  groups: JointGroup[];
  speakerLists: NonNullable<MeetingClientState["speakerLists"]>;
  onClose: () => void;
  onDone: () => void;
}) {
  const start = groupOfItem(groups, fromId);
  const [selected, setSelected] = useState<string[]>(start ? start.items.map((i) => i.id) : [fromId]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectable = agenda.filter((a) => a.status !== "COMPLETED" && a.status !== "SKIPPED" && a.status !== "WITHDRAWN");
  const chosen = agenda.filter((a) => selected.includes(a.id)).sort((x, y) => x.order - y.order);
  const label = jointLabel(chosen.filter((a) => !a.unnumbered).map((a) => a.number));
  // Kolejność po połączeniu (jak na serwerze): dla każdego punktu w porządku obrad wspólna lista
  // jego dotychczasowej grupy (raz), potem jego własna lista.
  const seenLists = new Set<string>();
  const preview: { itemLabel: string; entry: NonNullable<MeetingClientState["speakerLists"]>[number]["entries"][number] }[] = [];
  for (const a of chosen) {
    const lists = [
      a.discussionLeadId ? speakerLists.find((x) => x.jointLeadId === a.discussionLeadId) : undefined,
      speakerLists.find((x) => x.agendaItemId === a.id),
    ];
    for (const l of lists) {
      if (!l || seenLists.has(l.id)) continue;
      seenLists.add(l.id);
      for (const e of [...l.entries].sort((x, y) => x.order - y.order)) {
        if (e.status === "WAITING" || e.status === "SPEAKING") preview.push({ itemLabel: a.unnumbered ? a.title : `Pkt ${a.number}`, entry: e });
      }
    }
  }
  // Rodzaje zgłoszeń zachowują swoje miejsce na liście (wnioski formalne, ad vocem, zwykłe).
  const band = (t: string) => t === "FORMAL_MOTION" ? 0 : t === "AD_VOCEM" ? 1 : 2;
  preview.sort((x, y) => band(x.entry.entryType) - band(y.entry.entryType));
  const countByPerson = new Map<string, number>();
  for (const p of preview) if (p.entry.entryType === "REGULAR") {
    const k = p.entry.userId ?? p.entry.userName;
    countByPerson.set(k, (countByPerson.get(k) ?? 0) + 1);
  }
  const typeLabel = (t: string) => t === "AD_VOCEM" ? "ad vocem" : t === "FORMAL_MOTION" ? "wniosek formalny" : "zgłoszenie";

  async function submit() {
    setBusy(true); setError(null);
    const r = await fetch(`/api/meetings/${meetingId}/joint-discussion`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ itemIds: chosen.map((a) => a.id) }) });
    setBusy(false);
    if (!r.ok) { setError(await readUserError(r)); return; }
    notify.success("Utworzono dyskusję łączną", label);
    onDone();
  }

  return (
    <>
      <div className="modal-backdrop show" />
      <div className="modal d-block" tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="joint-title" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="modal-dialog modal-dialog-scrollable modal-lg">
          <div className="modal-content">
            <div className="modal-header">
              <h2 id="joint-title" className="modal-title fs-5">Dyskusja łączna</h2>
              <button type="button" className="btn-close" aria-label="Zamknij" onClick={onClose} />
            </div>
            <div className="modal-body d-flex flex-column gap-3">
              <fieldset>
                <legend className="form-label fs-6">Punkty</legend>
                <div className="d-flex flex-column gap-1">
                  {selectable.map((a) => (
                    <label key={a.id} className="form-check">
                      <input className="form-check-input" type="checkbox" checked={selected.includes(a.id)}
                        onChange={(e) => setSelected((cur) => e.target.checked ? [...cur, a.id] : cur.filter((x) => x !== a.id))} />
                      <span className="form-check-label"><span className="mono me-2">{a.unnumbered ? "-" : a.number}</span>{a.title}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              {chosen.length >= 2 && <div className="fw-semibold">{label}</div>}
              {preview.length > 0 && (
                <div>
                  <div className="form-label fs-6">Zgłoszenia po połączeniu ({preview.length})</div>
                  <ol className="list-group list-group-numbered">
                    {preview.map((p) => {
                      const dup = p.entry.entryType === "REGULAR" && (countByPerson.get(p.entry.userId ?? p.entry.userName) ?? 0) > 1;
                      return (
                        <li key={p.entry.id} className="list-group-item d-flex gap-2 align-items-baseline">
                          <span className="flex-grow-1">{p.entry.userName}</span>
                          <span className="small text-body-secondary">{typeLabel(p.entry.entryType)} - {p.itemLabel}</span>
                          {dup && <span className="badge text-bg-warning">powtórne</span>}
                        </li>
                      );
                    })}
                  </ol>
                </div>
              )}
              {error && <div className="alert alert-danger mb-0">{error}</div>}
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={onClose}>Anuluj</button>
              <button className="btn btn-primary" disabled={busy || chosen.length < 2} onClick={submit}>Połącz</button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

interface ScopeCheckResult {
  voteId: string; scopeLabel: string | null; presentCount: number; excludedCount: number; canOpen: boolean;
  eligible: { userId: string; name: string; present: boolean }[];
  issues: { level: "error" | "warning"; text: string }[];
}

// Lista uprawnionych i niezgodności przed otwarciem (dla partii: każda komisja osobno).
function ScopeCheckModal({ voteId, onClose }: { voteId: string; onClose: () => void }) {
  const [checks, setChecks] = useState<ScopeCheckResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let off = false;
    fetch(`/api/votes/${voteId}/check`, { cache: "no-store" })
      .then(async (r) => { if (!r.ok) throw new Error(await r.text()); return r.json(); })
      .then((d: { checks: ScopeCheckResult[] }) => { if (!off) setChecks(d.checks); })
      .catch((e: Error) => { if (!off) setError(e.message); });
    return () => { off = true; };
  }, [voteId]);
  return (
    <>
      <div className="modal-backdrop show" />
      <div className="modal d-block" tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="scope-check-title" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="modal-dialog modal-dialog-scrollable modal-lg">
          <div className="modal-content">
            <div className="modal-header">
              <h2 id="scope-check-title" className="modal-title fs-5">Uprawnieni do głosowania</h2>
              <button type="button" className="btn-close" aria-label="Zamknij" onClick={onClose} />
            </div>
            <div className="modal-body d-flex flex-column gap-4">
              {error && <div className="alert alert-danger mb-0">{error}</div>}
              {!checks && !error && <div className="text-body-secondary">Wczytywanie...</div>}
              {checks?.map((c) => (
                <section key={c.voteId}>
                  <h3 className="fs-6 fw-semibold mb-1">{c.scopeLabel ?? "Wszyscy z prawem głosu"}</h3>
                  <div className="small text-body-secondary mb-2">
                    Uprawnieni {c.eligible.length} - obecni {c.presentCount}{c.excludedCount ? ` - wyłączeni ${c.excludedCount}` : ""}
                  </div>
                  {c.issues.map((i, k) => (
                    <div key={k} className={`alert ${i.level === "error" ? "alert-danger" : "alert-warning"} py-2 mb-2 small`}>{i.text}</div>
                  ))}
                  <ul className="list-unstyled mb-0 scope-check-list">
                    {c.eligible.map((p) => (
                      <li key={p.userId} className={p.present ? "" : "text-body-secondary"}>{p.name}{p.present ? "" : " - nieob."}</li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={onClose}>Zamknij</button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

function VoteComposerModal({
  meetingId, meetingName, mode, agendaItemId, agendaItemTitle, agenda, participants, editVote, onClose, onCreated, orgUnits = [], features, irrelevance, prepareOnly,
}: {
  features?: FeatureMap;
  /** Moduł „Bloki głosowań”: sekcja powiązań bezprzedmiotowości w edycji (wszystkie pozycje posiedzenia). */
  irrelevance?: { vote: BlockVote; votes: BlockVote[]; onSaved: () => void };
  /** Grupy posiedzenia: wybór uprawnionych (rozdz. 3). */
  orgUnits?: { id: string; name: string; shortName: string | null }[];
  meetingId: string;
  meetingName: string;
  mode: "item" | "adhoc" | "plan";
  agendaItemId: string | null;
  agendaItemTitle?: string;
  /** Punkty porządku obrad do wyboru przypisania głosowania. */
  agenda: { id: string; number: string; title: string; unnumbered?: boolean }[];
  participants: { id: string; name: string; groupShort: string | null }[];
  editVote?: VoteState | null;
  onClose: () => void;
  onCreated: (voteId?: string) => void;
  /** Wstawianie pozycji do bloku: bez otwierania od razu. */
  prepareOnly?: boolean;
}) {
  const isEdit = !!editVote;
  const src = editVote ?? null;
  // Zakres: przy kilku grupach domyślnie osobne rozstrzygnięcia komisji (wspólne posiedzenie).
  type ScopeMode = "ALL" | "SINGLE" | "SEPARATE" | "JOINT";
  const [scopeMode, setScopeMode] = useState<ScopeMode>(orgUnits.length >= 2 ? "SEPARATE" : "ALL");
  const [scopeUnits, setScopeUnits] = useState<string[]>(orgUnits.length >= 2 ? orgUnits.map((u) => u.id) : orgUnits.slice(0, 1).map((u) => u.id));
  // Default title: dla item/plan - tytuł punktu, dla adhoc - nazwa posiedzenia (z możliwością edycji)
  const defaultTitle = (mode === "item" || mode === "plan") ? (agendaItemTitle ?? "") : meetingName;
  const [title, setTitle] = useState(editVote ? editVote.title : defaultTitle);
  const [description, setDescription] = useState(editVote?.description ?? "");
  const [contextLabel, setContextLabel] = useState(editVote?.contextLabel ?? "");
  // Punkt porządku obrad: edycja - obecny; reasumpcja - punkt głosowania pierwotnego (także brak punktu);
  // nowe - punkt z kontekstu (bieżący / planowany), ad hoc - bez punktu.
  const [itemId, setItemId] = useState<string>(
    (editVote ? editVote.agendaItemId : mode === "adhoc" ? null : agendaItemId) ?? "",
  );
  const [type, setType] = useState<VoteType>(src?.type ?? "STANDARD");
  const [visibility, setVisibility] = useState<VoteVisibility>(src?.visibility ?? "OPEN");
  const [majorityKind, setMajorityKind] = useState<MajorityKind>(src?.majorityKind ?? "SIMPLE");
  const [majorityBase, setMajorityBase] = useState<MajorityBase>(src?.majorityBase ?? "OF_VOTERS");
  const [options, setOptions] = useState<string[]>(
    src?.options && src.options.length > 0 && (src.type === "LIST")
      ? src.options.map((o) => o.label)
      : ["", ""],
  );
  const [minSel, setMinSel] = useState<number>(src?.minSelections ?? 0);
  const [maxSel, setMaxSel] = useState<number>(src?.maxSelections ?? 1);
  // PIN zabezpieczający głosowanie
  const [pinRequired, setPinRequired] = useState(editVote?.pinRequired ?? false);
  // Pierwszy głos ważny per głosowanie: "" = globalne, "yes"/"no" = wymuś.
  const [firstVoteFinal, setFirstVoteFinal] = useState<"" | "yes" | "no">(
    editVote?.firstVoteFinal == null ? "" : editVote.firstVoteFinal ? "yes" : "no",
  );
  const [pinCode, setPinCode] = useState("");
  // Tryb kotarkowy (tylko tajne, bez kworum) - domyślnie wyłączony, ustalany przed otwarciem.
  const [boothMode, setBoothMode] = useState(editVote?.boothMode ?? false);
  const [pollMode, setPollMode] = useState(src?.pollMode ?? false);
  // Rozdz. 24: głosowanie ważone (świadomie dla tego głosowania) i głosowanie odmienne z każdej akcji.
  const [weighted, setWeighted] = useState(src?.weighted ?? false);
  const [quorumByWeight, setQuorumByWeight] = useState(src?.quorumByWeight ?? true);
  const [majorityByWeight, setMajorityByWeight] = useState(src?.majorityByWeight ?? true);
  const [splitVoting, setSplitVoting] = useState(src?.splitVoting ?? false);
  const on = (k: FeatureKey) => (features ? features[k] : true);
  const weightsAvailable = type === "STANDARD" && (on("weightedVotes") || !!src?.weighted);
  const splitAvailable = weightsAvailable && weighted && (on("splitVoting") || !!src?.splitVoting);
  const boothAvailable = visibility === "SECRET" && type !== "QUORUM" && (on("booth") || !!editVote?.boothMode);
  // Pakiet: pozycje (etykieta + opcjonalny numer/opis) i wymóg wszystkich pozycji.
  // Źródłem pozycji jest edytowane głosowanie (także kopia i reasumpcja - przygotowane po stronie serwera).
  const packageSource = (editVote?.type === "PACKAGE" && editVote.options.length > 0) ? editVote
    : null;
  const [packageItems, setPackageItems] = useState<{ label: string; description: string }[]>(
    packageSource
      ? packageSource.options.map((o) => ({ label: o.label, description: o.description ?? "" }))
      : [{ label: "", description: "" }, { label: "", description: "" }],
  );
  const [requireAllPositions, setRequireAllPositions] = useState(editVote?.requireAllPositions ?? true);
  // Tryb planowania domyślnie NIE otwiera od razu - operator uruchamia ręcznie
  const [openImmediately, setOpenImmediately] = useState(mode !== "plan" && !isEdit && !prepareOnly);
  const [excludedIds, setExcludedIds] = useState<string[]>([]);
  const [exclusionsReduceBase, setExclusionsReduceBase] = useState(false);
  const [showExclusions, setShowExclusions] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Modal wklejania pozycji z tekstu (wspólny dla listy i pakietu).
  const [pasteTarget, setPasteTarget] = useState<null | "list" | "package">(null);
  const [pasteText, setPasteText] = useState("");

  function applyPaste() {
    const lines = pasteText.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) { setPasteTarget(null); setPasteText(""); return; }
    if (pasteTarget === "list") {
      setOptions((arr) => { const filled = arr.filter((v) => v.trim() !== ""); return [...filled, ...lines]; });
    } else if (pasteTarget === "package") {
      setPackageItems((arr) => { const filled = arr.filter((v) => v.label.trim() !== ""); return [...filled, ...lines.map((l) => ({ label: l, description: "" }))]; });
    }
    setPasteTarget(null);
    setPasteText("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    const payload: Record<string, unknown> = isEdit
      ? {
          title, description: description || null,
          type, visibility, majorityKind, majorityBase,
          agendaItemId: itemId || null,
          contextLabel: itemId === "" ? (contextLabel.trim() || null) : undefined,
        }
      : {
          title, description: description || null,
          type, visibility,
          majorityKind, majorityBase,
          adHoc: itemId === "",
          contextLabel: itemId === "" ? (contextLabel.trim() || null) : null,
          agendaItemId: itemId || null,
          openImmediately: excludedIds.length > 0 ? false : openImmediately,
          exclusionsReduceBase: excludedIds.length > 0 && exclusionsReduceBase,
          scopeMode,
          orgUnitIds: scopeMode === "ALL" ? [] : scopeMode === "SINGLE" ? scopeUnits.slice(0, 1) : scopeUnits,
        };
    if (type === "LIST") {
      const opts = options.map((o) => o.trim()).filter(Boolean);
      payload.options = opts.map((label) => ({ label }));
      payload.minSelections = minSel;
      payload.maxSelections = maxSel;
    }
    if (type === "PACKAGE") {
      const items = packageItems.map((it, i) => ({ label: it.label.trim(), description: it.description.trim() || null, positionNumber: String(i + 1) })).filter((it) => it.label);
      if (items.length < 2) { setError("Pakiet wymaga co najmniej 2 pozycji."); setSubmitting(false); return; }
      payload.options = items;
      payload.requireAllPositions = requireAllPositions;
    }
    if (!isEdit && (scopeMode === "SEPARATE" || scopeMode === "JOINT") && scopeUnits.length < 2) {
      setError("Wybierz co najmniej dwie grupy."); setSubmitting(false); return;
    }
    if (pinRequired) {
      if (!isEdit || pinCode) {
        if (!/^\d{4}$/.test(pinCode)) { setError("PIN musi mieć 4 cyfry."); setSubmitting(false); return; }
      }
      payload.pinRequired = true;
      if (pinCode) payload.pinCode = pinCode;
    } else if (isEdit) {
      payload.pinRequired = false;
      payload.pinCode = null;
    }
    payload.firstVoteFinal = firstVoteFinal === "" ? null : firstVoteFinal === "yes";
    payload.boothMode = boothAvailable && boothMode;
    payload.pollMode = type === "LIST" && pollMode;
    if (weightsAvailable || src?.weighted) {
      payload.weighted = weightsAvailable && weighted;
      payload.quorumByWeight = quorumByWeight;
      payload.splitVoting = splitAvailable && splitVoting;
      payload.majorityByWeight = payload.splitVoting ? true : majorityByWeight;
    }

    if (isEdit && editVote) {
      // Tryb edycji: PATCH pełnych pól (dozwolone tylko dla nieotwartych).
      // Wersja z chwili otwarcia formularza: zmiana innej osoby w międzyczasie nie zostanie nadpisana.
      let r = await fetch(`/api/votes/${editVote.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, baseUpdatedAt: editVote.updatedAt }),
      });
      const c = await resolveConflict(r);
      if (c === "reload") { setSubmitting(false); onClose(); return; }
      if (c === "keep") { setSubmitting(false); return; }
      if (c === "overwrite") r = await fetch(`/api/votes/${editVote.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      if (!r.ok) { setError(await readUserError(r)); setSubmitting(false); return; }
      setSubmitting(false);
      onCreated();
      return;
    }

    const r = await fetch(`/api/meetings/${meetingId}/votes`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    if (!r.ok) { setError(await readUserError(r)); setSubmitting(false); return; }
    const { voteId, voteIds } = await r.json() as { voteId: string; voteIds?: string[] };

    // jeśli są wyłączenia - wyślij je przed otwarciem (w każdym głosowaniu komisji z partii)
    if (excludedIds.length > 0) {
      for (const vid of voteIds ?? [voteId]) for (const participantId of excludedIds) {
        const er = await fetch(`/api/votes/${vid}/exclusions`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ participantId, excluded: true }),
        });
        if (!er.ok) { setError(`Wyłączenia: ${await er.text()}`); setSubmitting(false); return; }
      }
      // jeśli operator chciał otworzyć od razu - zrób to teraz
      if (openImmediately) {
        const or = await fetch(`/api/votes/${voteId}/open`, { method: "POST" });
        if (!or.ok) { setError(`Otwarcie: ${await or.text()}`); setSubmitting(false); return; }
      }
    }

    setSubmitting(false);
    onCreated(voteId);
  }

  return (
    <>
      <div className="modal-backdrop show" />
      <div className="modal d-block" tabIndex={-1} role="dialog" aria-modal="true" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="modal-dialog modal-dialog-centered modal-dialog-scrollable modal-lg">
          <form className="modal-content" onSubmit={submit}>
            <div className="modal-header">
              <h2 className="modal-title fs-6 fw-semibold me-auto" style={{ overflowWrap: "anywhere" }}>
                {isEdit ? "Edytuj głosowanie" : mode === "plan" ? `Zaplanuj głosowanie - ${agendaItemTitle ?? ""}` : "Nowe głosowanie"}
              </h2>
              <button type="button" className="btn-close" aria-label="Zamknij" onClick={onClose} />
            </div>

            <div className="modal-body d-flex flex-column gap-3">
              <div>
                <label className="form-label" htmlFor="vc-title">Tytuł / wniosek</label>
                <input id="vc-title" className="form-control" required value={title} onChange={(e) => setTitle(e.target.value)} />
              </div>

              <div>
                <label className="form-label" htmlFor="vc-desc">Opis (opcjonalnie)</label>
                <textarea id="vc-desc" className="form-control" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
              </div>

              <div>
                <label className="form-label" htmlFor="vc-item">Punkt porządku obrad</label>
                <select id="vc-item" className="form-select" value={itemId} onChange={(e) => setItemId(e.target.value)}>
                  <option value="">Bez przypisania do punktu (np. wniosek formalny)</option>
                  {agenda.map((a) => (
                    <option key={a.id} value={a.id}>{a.unnumbered || !a.number ? "" : `${a.number}. `}{a.title.length > 90 ? `${a.title.slice(0, 90)}…` : a.title}</option>
                  ))}
                </select>
              </div>

              {itemId === "" && (
                <div>
                  <label className="form-label" htmlFor="vc-context">Kontekst w raporcie (opcjonalnie)</label>
                  <input id="vc-context" className="form-control" placeholder="np. Wniosek zgłoszony w pkt 4" value={contextLabel} onChange={(e) => setContextLabel(e.target.value)} />
                </div>
              )}

              {!isEdit && orgUnits.length > 0 && (
                <div>
                  <label className="form-label" htmlFor="vc-scope">Głosują</label>
                  <select id="vc-scope" className="form-select" value={scopeMode} onChange={(e) => {
                    const m = e.target.value as ScopeMode;
                    setScopeMode(m);
                    if (m === "SINGLE") setScopeUnits((u) => u.slice(0, 1).length ? u.slice(0, 1) : orgUnits.slice(0, 1).map((x) => x.id));
                    if ((m === "SEPARATE" || m === "JOINT") && scopeUnits.length < 2) setScopeUnits(orgUnits.map((x) => x.id));
                  }}>
                    <option value="ALL">Wszyscy z prawem głosu w posiedzeniu</option>
                    <option value="SINGLE">Jedna grupa</option>
                    {orgUnits.length >= 2 && <option value="SEPARATE">Kilka grup, osobne rozstrzygnięcia</option>}
                    {orgUnits.length >= 2 && <option value="JOINT">Kilka grup, wspólne rozstrzygnięcie</option>}
                  </select>
                  {scopeMode === "SINGLE" && (
                    <select className="form-select mt-2" aria-label="Grupa" value={scopeUnits[0] ?? ""} onChange={(e) => setScopeUnits([e.target.value])}>
                      {orgUnits.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                  )}
                  {(scopeMode === "SEPARATE" || scopeMode === "JOINT") && (
                    <div className="d-flex flex-column gap-1 mt-2">
                      {orgUnits.map((u) => (
                        <label key={u.id} className="form-check">
                          <input className="form-check-input" type="checkbox" checked={scopeUnits.includes(u.id)}
                            onChange={(e) => setScopeUnits((cur) => e.target.checked ? [...cur, u.id] : cur.filter((x) => x !== u.id))} />
                          <span className="form-check-label">{u.name}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {isEdit && editVote?.scopeLabel && (
                <div className="small"><span className="text-body-secondary">Głosują: </span>{editVote.scopeLabel}</div>
              )}

              <div className="row g-3">
                <div className="col-12 col-sm-6">
                  <label className="form-label" htmlFor="vc-type">Typ</label>
                  <select id="vc-type" className="form-select" value={type} onChange={(e) => setType(e.target.value as VoteType)}>
                    <option value="STANDARD">Zwykłe (za / przeciw / wstrzymuję się)</option>
                    <option value="LIST">Lista kandydatów / opcji</option>
                    {(on("packageVotes") || type === "PACKAGE") && <option value="PACKAGE">Pakietowe (wiele pozycji, każda za/przeciw/wstrzym)</option>}
                    <option value="QUORUM">Kworum (sprawdzenie obecności)</option>
                  </select>
                </div>
                <div className="col-12 col-sm-6">
                  <label className="form-label" htmlFor="vc-vis">Widoczność</label>
                  <select id="vc-vis" className="form-select" value={visibility} onChange={(e) => setVisibility(e.target.value as VoteVisibility)}>
                    <option value="OPEN">Jawne (z imienną historią)</option>
                    <option value="SECRET">Tajne (anonimowe po zamknięciu)</option>
                  </select>
                </div>
                {type !== "QUORUM" && !(type === "LIST" && pollMode) && (
                  <>
                    <div className="col-12 col-sm-6">
                      <label className="form-label" htmlFor="vc-maj">Typ większości</label>
                      <select id="vc-maj" className="form-select" value={majorityKind} onChange={(e) => setMajorityKind(e.target.value as MajorityKind)}>
                        <option value="SIMPLE">Zwykła (za &gt; przeciw, wstrzymania nie liczą)</option>
                        <option value="ABSOLUTE">Bezwzględna</option>
                        <option value="QUALIFIED_TWO_THIRDS">Kwalifikowana 2/3</option>
                        <option value="QUALIFIED_THREE_FIFTHS">Kwalifikowana 3/5</option>
                      </select>
                    </div>
                    {majorityKind !== "SIMPLE" && (
                      <div className="col-12 col-sm-6">
                        <label className="form-label" htmlFor="vc-base">Mianownik</label>
                        <select id="vc-base" className="form-select" value={majorityBase} onChange={(e) => setMajorityBase(e.target.value as MajorityBase)}>
                          <option value="OF_VOTERS">Od głosujących (oddanych głosów)</option>
                          <option value="OF_PRESENT">Od obecnych</option>
                          <option value="OF_FULL_BODY">Od pełnego składu</option>
                        </select>
                      </div>
                    )}
                  </>
                )}
              </div>

              {type === "LIST" && (
                <fieldset className="border-top pt-3">
                  <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
                    <legend className="form-label mb-0 fs-6 w-auto float-none">{pollMode ? "Odpowiedzi" : "Kandydaci / opcje"}</legend>
                    <div className="d-flex flex-wrap gap-1">
                      <button type="button" className="btn btn-sm" title="Wklej listę z tekstu - każda linia to jedna pozycja" onClick={() => { setPasteText(""); setPasteTarget("list"); }}>Wklej z tekstu</button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        title="Posortuj pozycje alfabetycznie (z polskimi znakami)"
                        onClick={() => setOptions((arr) => {
                          const filled = arr.filter((v) => v.trim() !== "").sort((a, b) => a.localeCompare(b, "pl", { sensitivity: "base" }));
                          const empty = arr.filter((v) => v.trim() === "");
                          return [...filled, ...empty];
                        })}
                      >Sortuj A-Z</button>
                      <button type="button" className="btn btn-sm" onClick={() => setOptions((o) => [...o, ""])}>+ Dodaj</button>
                    </div>
                  </div>
                  <ol className="list-unstyled d-flex flex-column gap-2 mb-0">
                    {options.map((o, i) => (
                      <li key={i} className="d-flex align-items-center gap-2">
                        <span className="row-num mono small text-end">{i + 1}.</span>
                        <input
                          className="form-control"
                          value={o}
                          aria-label={`Pozycja ${i + 1}`}
                          placeholder={pollMode ? "Treść odpowiedzi" : "Nazwisko i imię"}
                          onChange={(e) => setOptions((arr) => arr.map((v, idx) => (idx === i ? e.target.value : v)))}
                        />
                        <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => setOptions((arr) => arr.filter((_, idx) => idx !== i))}>Usuń</button>
                      </li>
                    ))}
                  </ol>
                  <div className="row g-3 mt-1">
                    <div className="col-6">
                      <label className="form-label" htmlFor="vc-min">Co najmniej zaznaczeń</label>
                      <input id="vc-min" type="number" min={0} className="form-control" value={minSel} onChange={(e) => setMinSel(parseInt(e.target.value || "0", 10))} />
                    </div>
                    <div className="col-6">
                      <label className="form-label" htmlFor="vc-max">Co najwyżej zaznaczeń</label>
                      <input id="vc-max" type="number" min={1} className="form-control" value={maxSel} onChange={(e) => setMaxSel(parseInt(e.target.value || "1", 10))} />
                    </div>
                  </div>
                  {(on("polls") || pollMode) && <div className="form-check form-switch mt-3">
                    <input className="form-check-input" type="checkbox" role="switch" id="vc-poll" checked={pollMode} onChange={(e) => setPollMode(e.target.checked)} />
                    <label className="form-check-label" htmlFor="vc-poll">Ankieta (własne odpowiedzi, bez rozstrzygnięcia)</label>
                  </div>}
                  {!pollMode && <div className="form-text">Każde niezaznaczone pole = głos przeciw danemu kandydatowi.</div>}
                </fieldset>
              )}

              {type === "PACKAGE" && (
                <fieldset className="border-top pt-3">
                  <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
                    <legend className="form-label mb-0 fs-6 w-auto float-none">Pozycje pakietu</legend>
                    <div className="d-flex flex-wrap gap-1">
                      <button type="button" className="btn btn-sm" title="Wklej pozycje z tekstu - każda linia to jedna pozycja" onClick={() => { setPasteText(""); setPasteTarget("package"); }}>Wklej z tekstu</button>
                      <button type="button" className="btn btn-sm" onClick={() => setPackageItems((o) => [...o, { label: "", description: "" }])}>+ Dodaj pozycję</button>
                    </div>
                  </div>
                  <ol className="list-unstyled d-flex flex-column gap-3 mb-0">
                    {packageItems.map((it, i) => (
                      <li key={i} className="d-flex align-items-start gap-2">
                        <span className="row-num mono small text-end pt-2">{i + 1}.</span>
                        <div className="flex-grow-1 d-flex flex-column gap-1">
                          <input
                            className="form-control"
                            value={it.label}
                            aria-label={`Tytuł pozycji ${i + 1}`}
                            placeholder="Tytuł pozycji (np. Poprawka nr 1)"
                            onChange={(e) => setPackageItems((arr) => arr.map((v, idx) => (idx === i ? { ...v, label: e.target.value } : v)))}
                          />
                          <input
                            className="form-control form-control-sm"
                            value={it.description}
                            aria-label={`Opis pozycji ${i + 1}`}
                            placeholder="Opis (opcjonalnie)"
                            onChange={(e) => setPackageItems((arr) => arr.map((v, idx) => (idx === i ? { ...v, description: e.target.value } : v)))}
                          />
                        </div>
                        <button type="button" className="btn btn-sm btn-outline-danger mt-1" onClick={() => setPackageItems((arr) => arr.filter((_, idx) => idx !== i))}>Usuń</button>
                      </li>
                    ))}
                  </ol>
                  <div className="form-check mt-3">
                    <input className="form-check-input" type="checkbox" id="vc-reqall" checked={requireAllPositions} onChange={(e) => setRequireAllPositions(e.target.checked)} />
                    <label className="form-check-label" htmlFor="vc-reqall">Wymagaj oddania głosu na wszystkie pozycje</label>
                  </div>
                </fieldset>
              )}

              {(on("votePin") || pinRequired) && <div className="border-top pt-3">
                <div className="form-check">
                  <input className="form-check-input" type="checkbox" id="vc-pin" checked={pinRequired} onChange={(e) => setPinRequired(e.target.checked)} />
                  <label className="form-check-label" htmlFor="vc-pin">Zabezpiecz PIN-em (radny wpisuje kod z ekranu sali){type === "QUORUM" ? " - zalecane przy kworum" : ""}</label>
                </div>
                {pinRequired && (
                  <div className="input-group mt-2" style={{ maxWidth: 260 }}>
                    <input
                      className="form-control mono text-center"
                      style={{ letterSpacing: ".3em" }}
                      value={pinCode}
                      aria-label="PIN"
                      placeholder="0000"
                      inputMode="numeric"
                      maxLength={4}
                      onChange={(e) => setPinCode(e.target.value.replace(/\D/g, "").slice(0, 4))}
                    />
                    <button type="button" className="btn" onClick={() => setPinCode(String(Math.floor(1000 + Math.random() * 9000)))}>Wylosuj</button>
                  </div>
                )}
              </div>}

              {weightsAvailable && (
                <fieldset className="border-top pt-3">
                  <legend className="visually-hidden">Wagi głosów</legend>
                  <div className="form-check form-switch">
                    <input className="form-check-input" type="checkbox" role="switch" id="vc-weighted" checked={weighted} onChange={(e) => setWeighted(e.target.checked)} />
                    <label className="form-check-label" htmlFor="vc-weighted">Głosowanie ważone</label>
                  </div>
                  {weighted && (
                    <div className="d-flex flex-column gap-2 mt-2 ms-4">
                      <div className="d-flex flex-wrap gap-3 align-items-center">
                        <label className="form-label mb-0" htmlFor="vc-wq">Kworum od</label>
                        <select id="vc-wq" className="form-select form-select-sm w-auto" value={quorumByWeight ? "w" : "p"} onChange={(e) => setQuorumByWeight(e.target.value === "w")}>
                          <option value="w">sumy wag</option>
                          <option value="p">liczby osób</option>
                        </select>
                        <label className="form-label mb-0" htmlFor="vc-wm">Większość od</label>
                        <select id="vc-wm" className="form-select form-select-sm w-auto" value={majorityByWeight || (splitAvailable && splitVoting) ? "w" : "p"} disabled={splitAvailable && splitVoting} onChange={(e) => setMajorityByWeight(e.target.value === "w")}>
                          <option value="w">sumy wag</option>
                          <option value="p">liczby osób</option>
                        </select>
                      </div>
                      {splitAvailable && (
                        <div className="form-check">
                          <input className="form-check-input" type="checkbox" id="vc-split" checked={splitVoting} onChange={(e) => setSplitVoting(e.target.checked)} />
                          <label className="form-check-label" htmlFor="vc-split">Głosowanie odmienne z każdej akcji (podział głosów)</label>
                        </div>
                      )}
                    </div>
                  )}
                </fieldset>
              )}

              {boothAvailable && (
                <div className="border-top pt-3">
                  <div className="form-check form-switch">
                    <input className="form-check-input" type="checkbox" role="switch" id="vc-booth" checked={boothMode} onChange={(e) => setBoothMode(e.target.checked)} aria-describedby="vc-booth-help" />
                    <label className="form-check-label" htmlFor="vc-booth">Tryb kotarkowy</label>
                  </div>
                  <div className="form-text" id="vc-booth-help">
                    Radni głosują pojedynczo za kotarką. Karta pojawia się na telefonie dopiero, gdy operator wybierze „Udostępnij” przy nazwisku osoby, która weszła. Ustawienia nie można zmienić po otwarciu głosowania.
                  </div>
                </div>
              )}

              <div className="border-top pt-3">
                <label className="form-label" htmlFor="vc-first">Pierwszy głos ważny (nie można zmienić)</label>
                <select id="vc-first" className="form-select" value={firstVoteFinal} onChange={(e) => setFirstVoteFinal(e.target.value as "" | "yes" | "no")}>
                  <option value="">Domyślnie (wg ustawień globalnych)</option>
                  <option value="yes">Tak - pierwszy głos ostateczny</option>
                  <option value="no">Nie - można zmieniać do zamknięcia</option>
                </select>
                <div className="form-text">
                  Dotyczy tylko tego głosowania. „Domyślnie” korzysta z konfiguracji globalnej (osobno jawne/tajne).
                </div>
              </div>

              {!isEdit && (
                <div className="border-top pt-3">
                  <button type="button" className="btn btn-link btn-sm px-0 text-decoration-none" onClick={() => setShowExclusions((v) => !v)} aria-expanded={showExclusions}>
                    {showExclusions ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
                    Wyłącz osoby z tego głosowania ({excludedIds.length})
                  </button>
                  {showExclusions && (
                    <div className="list-group mt-2 overflow-y-auto" style={{ maxHeight: 200 }}>
                      {participants.map((p) => {
                        const checked = excludedIds.includes(p.id);
                        return (
                          <label key={p.id} className="list-group-item list-group-item-action d-flex align-items-center gap-2 py-1">
                            <input
                              className="form-check-input"
                              type="checkbox"
                              checked={checked}
                              onChange={() => setExcludedIds((arr) => checked ? arr.filter((id) => id !== p.id) : [...arr, p.id])}
                            />
                            <span className="flex-grow-1">{p.name}</span>
                            {p.groupShort && <span className="small text-body-secondary">{p.groupShort}</span>}
                          </label>
                        );
                      })}
                    </div>
                  )}
                  {excludedIds.length > 0 && (
                    <div className="form-check mt-2">
                      <input className="form-check-input" type="checkbox" id="vc-excl-base" checked={exclusionsReduceBase} onChange={(e) => setExclusionsReduceBase(e.target.checked)} />
                      <label className="form-check-label" htmlFor="vc-excl-base">Wyłączeni pomniejszają pełny skład, liczbę obecnych i podstawę kworum</label>
                    </div>
                  )}
                </div>
              )}

              {!isEdit && (
                <div className="form-check">
                  <input className="form-check-input" type="checkbox" id="vc-open" checked={openImmediately} onChange={(e) => setOpenImmediately(e.target.checked)} />
                  <label className="form-check-label" htmlFor="vc-open">Otwórz od razu</label>
                </div>
              )}

              {isEdit && irrelevance && (
                <IrrelevanceSection vote={irrelevance.vote} votes={irrelevance.votes} agenda={agenda} onSaved={irrelevance.onSaved} />
              )}

              {error && <div className="alert alert-danger py-2 mb-0">{error}</div>}
            </div>

            <div className="modal-footer">
              <button type="button" className="btn" onClick={onClose}>Anuluj</button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? (isEdit ? "Zapisuję…" : "Tworzę…") : isEdit ? "Zapisz zmiany" : openImmediately ? "Utwórz i otwórz" : "Utwórz"}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Okno wklejania pozycji z tekstu - nad oknem głosowania. */}
      {pasteTarget && (
        <Modal
          title={`Wklej ${pasteTarget === "package" ? "pozycje pakietu" : "pozycje listy"} z tekstu`}
          onClose={() => setPasteTarget(null)}
          zIndex={1070}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setPasteTarget(null)}>Anuluj</button>
              <button type="button" className="btn btn-primary" onClick={applyPaste}>Dodaj pozycje</button>
            </>
          }
        >
          <p className="small text-body-secondary mb-2">
            Każda linia to jedna pozycja. Puste linie są pomijane. Pozycje zostaną dopisane do istniejących.
          </p>
          <textarea
            autoFocus
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            rows={10}
            className="form-control"
            aria-label="Pozycje do wklejenia"
            placeholder={"Jan Kowalski\nAnna Nowak\nPiotr Wiśniewski"}
          />
          <div className="form-text">Rozpoznane pozycje: {pasteText.split("\n").map((l) => l.trim()).filter(Boolean).length}</div>
        </Modal>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────
//  Tryb kotarkowy - panel kabiny (jedna kabina, operator udostępnia kartę)
// ─────────────────────────────────────────────────────────────────────────

interface BoothPersonState { userId: string; name: string; clubShort: string | null; present: boolean; status: "WAITING" | "GRANTED" | "VOTED" }
interface BoothStateResp {
  voteId: string; boothMode: boolean; status: string;
  boothUserId: string | null; boothUserName: string | null; boothGrantedAt: string | null;
  castCount: number; eligibleCount: number; people: BoothPersonState[];
}

/**
 * Potwierdzenie zamknięcia głosowania. W trybie kotarkowym stan kabiny pobieramy z serwera
 * (nie z pamięci panelu) - gdy karta jest nadal udostępniona, operator dostaje ostrzeżenie.
 * `alwaysConfirm` - skrót klawiszowy pyta zawsze; przycisk pyta tylko przy udostępnionej karcie.
 */
async function confirmCloseVote(vote: { id: string; boothMode?: boolean }, alwaysConfirm: boolean): Promise<boolean> {
  if (vote.boothMode) {
    let holder: string | null = null;
    let known = true;
    try {
      const r = await fetch(`/api/votes/${vote.id}/booth`, { cache: "no-store" });
      if (r.ok) { const s: BoothStateResp = await r.json(); holder = s.boothUserId ? (s.boothUserName ?? "osoba z listy") : null; }
      else known = false;
    } catch { known = false; }
    if (holder) {
      return ask({
        title: "Zamknąć głosowanie?",
        message: `Karta jest nadal udostępniona: ${holder}. Głos tej osoby nie został przyjęty.\n\nZamknięcie głosowania unieważni udostępnienie - ta osoba nie odda już głosu.`,
        confirmLabel: "Zamknij głosowanie",
        danger: true,
      });
    }
    if (!known) return ask({ title: "Zamknąć głosowanie?", message: "Nie udało się sprawdzić stanu kabiny. Jeśli karta jest udostępniona, zamknięcie ją unieważni.", confirmLabel: "Zamknij głosowanie", danger: true });
  }
  return alwaysConfirm ? ask({ title: "Zamknąć trwające głosowanie?", confirmLabel: "Zamknij głosowanie" }) : true;
}

const BOOTH_STATUS: Record<BoothPersonState["status"], { label: string; cls: string }> = {
  WAITING: { label: "Oczekuje", cls: "text-bg-light border" },
  GRANTED: { label: "Głosowanie udostępniono", cls: "bg-warning-subtle text-warning-emphasis border border-warning-subtle" },
  VOTED: { label: "Głos oddany", cls: "bg-success-subtle text-success-emphasis border border-success-subtle" },
};

function BoothPanel({ voteId }: { voteId: string }) {
  const [state, setState] = useState<BoothStateResp | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyUser, setBusyUser] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  // Stan zawsze z serwera: odświeżenie / restart panelu / drugi operator widzą to samo.
  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/votes/${voteId}/booth`, { cache: "no-store" });
      if (!r.ok) { setLoadError(true); return; }
      setState(await r.json());
      setLoadError(false);
    } catch { setLoadError(true); }
  }, [voteId]);

  useEffect(() => {
    load();
    const t = setInterval(load, 1500);
    return () => clearInterval(t);
  }, [load]);

  async function act(action: "grant" | "revoke", userId: string) {
    setError(null);
    setBusyUser(userId);
    try {
      const r = await fetch(`/api/votes/${voteId}/booth`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, userId }),
      });
      if (r.ok) setState(await r.json());
      else { setError(await readUserError(r)); await load(); }
    } catch {
      // Brak odpowiedzi - nie zakładamy wyniku; stan pobieramy ponownie z serwera.
      setError("Brak połączenia z serwerem. Stan kabiny odświeżono - sprawdź go przed kolejną czynnością.");
      await load();
    } finally {
      setBusyUser(null);
    }
  }

  if (!state) {
    return (
      <div className="border rounded-2 p-3 small text-body-secondary">
        {loadError ? "Nie udało się pobrać stanu kabiny. Ponawiam…" : "Wczytywanie stanu kabiny…"}
      </div>
    );
  }

  const holder = state.people.find((p) => p.userId === state.boothUserId) ?? null;
  const q = filter.trim().toLowerCase();
  const people = q ? state.people.filter((p) => `${p.name} ${p.clubShort ?? ""}`.toLowerCase().includes(q)) : state.people;

  return (
    <section className="border rounded-2" aria-label="Tryb kotarkowy - kabina">
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 px-3 py-2 border-bottom bg-body-tertiary">
        <span className="fw-semibold">Tryb kotarkowy</span>
        <span className="small">
          Oddane głosy: <span className="mono fw-semibold">{state.castCount}</span>
          <span className="text-body-secondary"> / {state.eligibleCount} uprawnionych</span>
        </span>
      </div>

      <div className="p-3 d-flex flex-column gap-3">
        <div className={`alert mb-0 py-2 d-flex flex-wrap align-items-center justify-content-between gap-2 ${holder ? "alert-warning" : "alert-light border"}`} role="status" aria-live="polite">
          {holder ? (
            <>
              <span>
                Karta udostępniona: <strong>{holder.name}</strong>
                {state.boothGrantedAt && (
                  <span className="text-body-secondary small"> (od {new Date(state.boothGrantedAt).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit", second: "2-digit" })})</span>
                )}
              </span>
              <button type="button" className="btn btn-sm btn-outline-danger" disabled={busyUser !== null} onClick={() => act("revoke", holder.userId)}>
                Cofnij udostępnienie
              </button>
            </>
          ) : (
            <span>Kabina wolna. Gdy radny wejdzie za kotarkę, wybierz <strong>Udostępnij</strong> przy jego nazwisku.</span>
          )}
        </div>

        {error && <div className="alert alert-danger mb-0 py-2 small" role="alert">{error}</div>}
        {loadError && <div className="small text-danger">Brak połączenia - pokazany stan może być nieaktualny.</div>}

        <input
          className="form-control form-control-sm"
          placeholder="Szukaj radnego…"
          aria-label="Szukaj radnego"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />

        {people.length === 0 ? (
          <div className="small text-body-secondary">{state.people.length === 0 ? "Brak obecnych radnych z prawem głosu." : "Brak wyników."}</div>
        ) : (
          <ul className="list-group overflow-y-auto" style={{ maxHeight: 420 }} aria-label="Uprawnieni do głosowania">
            {people.map((p) => {
              const st = BOOTH_STATUS[p.status];
              const isHolder = p.userId === state.boothUserId;
              return (
                <li key={p.userId} className={`list-group-item d-flex align-items-center justify-content-between gap-2 py-2${isHolder ? " list-group-item-warning" : ""}`}>
                  <span className="min-w-0">
                    <span className="fw-medium">{p.name}</span>
                    {p.clubShort && <span className="small text-body-secondary"> ({p.clubShort})</span>}
                    <span className={`badge ms-2 ${st.cls}`}>{st.label}</span>
                    {!p.present && p.status !== "VOTED" && <span className="small text-body-secondary ms-2">nieobecny</span>}
                  </span>
                  {p.status === "WAITING" && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary flex-shrink-0"
                      disabled={busyUser !== null || !!state.boothUserId || !p.present}
                      title={state.boothUserId ? "Kabina zajęta - najpierw głos albo cofnięcie udostępnienia" : undefined}
                      onClick={() => act("grant", p.userId)}
                    >
                      Udostępnij
                    </button>
                  )}
                  {p.status === "GRANTED" && (
                    <button type="button" className="btn btn-sm btn-outline-danger flex-shrink-0" disabled={busyUser !== null} onClick={() => act("revoke", p.userId)}>
                      Cofnij udostępnienie
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <div className="form-text mt-0">
          Wyniki (także cząstkowe) są niedostępne do zamknięcia głosowania. Panel pokazuje tylko, kto ma kartę i kto oddał głos.
        </div>
      </div>
    </section>
  );
}

function SectionHeader({ title, right, tone }: { title: string; right?: React.ReactNode; tone?: "live" }) {
  return <CardHeader title={title} right={right} tone={tone} />;
}

function OnlineList({ participants }: { participants: { userId: string; name: string; online?: boolean; groupShort: string | null }[] }) {
  const [open, setOpen] = useState(false);
  const online = participants.filter((p) => p.online);
  // Sortowanie po NAZWISKU (ostatni człon "Imię Nazwisko"), a nie po imieniu.
  const lastNameKey = (full: string) => {
    const parts = full.trim().split(/\s+/);
    return (parts[parts.length - 1] ?? full) + " " + parts.slice(0, -1).join(" ");
  };
  const sorted = [...participants].sort((a, b) => {
    if (!!a.online !== !!b.online) return a.online ? -1 : 1; // online najpierw
    return lastNameKey(a.name).localeCompare(lastNameKey(b.name), "pl");
  });
  return (
    <div className="mb-3">
      <button type="button" className="btn btn-link btn-sm px-0 text-body-secondary text-decoration-none" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className={`d-inline-block rounded-circle ${online.length > 0 ? "bg-success" : "bg-secondary"}`} style={{ width: 8, height: 8 }} />
        <span>Online: {online.length} / {participants.length}</span>
        {open ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
      </button>
      {open && (
        <div className="mt-1 d-flex flex-wrap gap-1">
          {sorted.map((p) => (
            <span key={p.userId} className={`badge text-bg-light border fw-normal d-inline-flex align-items-center gap-1${p.online ? "" : " opacity-50"}`}>
              <span className={`d-inline-block rounded-circle ${p.online ? "bg-success" : "bg-secondary"}`} style={{ width: 6, height: 6 }} aria-hidden="true" />
              {!p.online && <span className="visually-hidden">(bez połączenia)</span>}
              {p.name}{p.groupShort ? ` (${p.groupShort})` : ""}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Rozdz. 4: miejsca członek-zastępca - kto teraz reprezentuje miejsce (stan łączności osobno). */
function SeatsList({ participants }: { participants: MeetingClientState["participants"] }) {
  const byUser = new Map(participants.map((p) => [p.userId, p]));
  // Miejsca członków z przypiętym zastępcą lub upoważnionym (seat.ownerUserId z serwera).
  const owners = [...new Set(participants.map((p) => p.seat?.ownerUserId).filter((x): x is string => !!x && byUser.has(x)))];
  if (!owners.length) return null;
  const dot = (p: { online?: boolean }) => <><span className={`d-inline-block rounded-circle ${p.online ? "bg-success" : "bg-secondary"}`} style={{ width: 6, height: 6 }} title={p.online ? "połączenie" : "bez połączenia"} aria-hidden="true" />{!p.online && <span className="visually-hidden">(bez połączenia)</span>}</>;
  return (
    <div className="mb-3 small">
      <div className="text-body-secondary mb-1">Miejsca z zastępcami i upoważnionymi</div>
      <div className="d-flex flex-wrap gap-1">
        {owners.map((ownerId) => {
          const member = byUser.get(ownerId)!;
          const actor = participants.find((p) => p.seat?.role === "ACTING" && p.seat.ownerUserId === ownerId);
          const rep = actor ?? member;
          return (
            <span key={ownerId} className="badge text-bg-light border fw-normal d-inline-flex align-items-center gap-1">
              {member.name}: głosuje {dot(rep)} <strong className="fw-medium">{rep.name}</strong>
              {actor && <span className="text-body-secondary">({actor.seat?.kind === "PROXY" ? "upoważniony" : "zastępca"}, {actor.seat?.reason === "AUTO" ? "automatycznie" : "wybór operatora"})</span>}
            </span>
          );
        })}
      </div>
    </div>
  );
}

function StatCell({ label, value, sub }: { label: string; value: number; sub?: string }) {
  return (
    <div className="col-6 col-lg-3">
      <div className="card h-100">
        <div className="card-body">
          <div className="small text-body-secondary">{label}</div>
          <div className="num fs-3 fw-semibold lh-sm">{value}</div>
          {sub && <div className="small text-body-secondary">{sub}</div>}
        </div>
      </div>
    </div>
  );
}

function QuorumCell({ quorum }: { quorum: QuorumStatus }) {
  const ok = quorum.met;
  return (
    <div className="col-6 col-lg-3">
      <div className={`card h-100 ${ok ? "border-success-subtle bg-success-subtle" : "border-danger-subtle bg-danger-subtle"}`}>
        <div className={`card-body ${ok ? "text-success-emphasis" : "text-danger-emphasis"}`}>
          <div className="small">Kworum</div>
          <div className="num fs-3 fw-semibold lh-sm">{quorum.presentCount} / {quorum.requiredCount}</div>
          <div className="small">{ok ? "spełnione" : "niespełnione"} - {quorum.ruleLabel}</div>
        </div>
      </div>
    </div>
  );
}

function PackageCounterRow({ idx, label, yes, no, abstain }: { idx: number; label: string; yes: number | null; no: number | null; abstain: number | null }) {
  const cell = (v: number | null, color: string) => (
    <td className="text-center num" style={{ color: `var(--color-${color})` }}>{v === null ? "-" : v}</td>
  );
  return (
    <tr>
      <td><span className="mono me-2 text-body-secondary">{idx + 1}.</span>{label}</td>
      {cell(yes, "yes")}
      {cell(no, "no")}
      {cell(abstain, "abstain")}
    </tr>
  );
}

function BallotCounter({ label, color, value, bordered }: { label: string; color: "yes" | "no" | "abstain"; value?: number; bordered?: boolean }) {
  const cls = color === "yes" ? "text-success" : color === "no" ? "text-danger" : "text-warning";
  return (
    <div className={`col text-center py-3 bg-white ${bordered ? "border-end" : ""}`}>
      <div className={`small fw-semibold ${cls}`}>{label}</div>
      <div className={`num fs-2 fw-semibold lh-1 mt-1 ${cls}`}>
        {value === undefined ? "-" : value}
      </div>
    </div>
  );
}

function AgendaStatusPill({ status }: { status: AgendaItemStatus }) {
  if (status === "CURRENT") return <span className="badge badge-live">Rozpatrywany</span>;
  if (status === "PAUSED") return <span className="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle">Zawieszony</span>;
  // Punkt oznaczony ręcznie wygląda jak każdy zakończony (różni się wyłącznie brakiem godzin).
  if (status === "COMPLETED") return <span className="badge bg-success-subtle text-success-emphasis border border-success-subtle">Zakończony</span>;

  if (status === "SKIPPED") return <span className="badge text-bg-light border">Pominięty</span>;
  if (status === "WITHDRAWN") return <span className="badge text-bg-light border">Zdjęty z porządku</span>;
  return <span className="badge text-bg-light border">Oczekuje</span>;
}

function labelForType(t: VoteType): string {
  switch (t) {
    case "STANDARD": return "zwykłe";
    case "LIST": return "lista";
    case "PACKAGE": return "pakietowe";
    case "QUORUM": return "kworum";
    default: return "";
  }
}

// ─────────────────────────────────────────────────────────────────────────
//  Komunikaty
// ─────────────────────────────────────────────────────────────────────────

function MessagesPanel({
  meetingId, messages, pending, onPublished,
}: {
  meetingId: string;
  messages: { id: string; content: string; publishedAt: string; hidden: boolean }[];
  pending: boolean;
  onPublished: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  async function send() {
    if (!draft.trim()) return;
    setSending(true);
    const r = await fetch(`/api/meetings/${meetingId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: draft.trim() }),
    });
    setSending(false);
    if (!r.ok) { await notifyFailure(r); return; }
    notify.success("Komunikat został opublikowany.");
    setDraft("");
    onPublished();
  }

  async function toggleHidden(id: string, hidden: boolean) {
    const r = await fetch(`/api/messages/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hidden }),
    });
    if (!r.ok) { await notifyFailure(r); return; }
    onPublished();
  }

  async function removeMessage(id: string) {
    if (!(await ask({ title: "Usunąć komunikat?", message: "Komunikat zniknie z ekranów radnych.", confirmLabel: "Usuń", danger: true }))) return;
    const r = await fetch(`/api/messages/${id}`, { method: "DELETE" });
    if (!r.ok) { await notifyFailure(r); return; }
    notify.success("Komunikat został usunięty.");
    onPublished();
  }

  return (
    <div className="card">
      <SectionHeader title="Komunikaty" />
      <div className="card-body">
        <textarea
          className="form-control"
          rows={2}
          placeholder="Treść komunikatu dla uczestników…"
          aria-label="Treść komunikatu"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <div className="d-flex justify-content-end mt-2">
          <button
            className="btn btn-primary btn-sm"
            disabled={pending || sending || !draft.trim()}
            onClick={send}
          >
            {sending ? "Wysyłam…" : "Opublikuj"}
          </button>
        </div>
      </div>
      <ul className="list-group list-group-flush border-top overflow-y-auto" style={{ maxHeight: 300 }}>
        {messages.map((m) => (
          <li key={m.id} className={`list-group-item${m.hidden ? " opacity-50" : ""}`}>
            <div className="d-flex justify-content-between align-items-start gap-2">
              <div className="min-w-0">
                <div style={{ overflowWrap: "anywhere" }}>{m.content}</div>
                <div className="small text-body-secondary mono">
                  {formatTime(m.publishedAt)}
                  {m.hidden && <span className="ms-2 fst-italic">ukryty</span>}
                </div>
              </div>
              <div className="d-flex gap-1 flex-shrink-0">
                <button className="btn btn-sm" onClick={() => toggleHidden(m.id, !m.hidden)} title={m.hidden ? "Pokaż komunikat" : "Ukryj komunikat"}>
                  {m.hidden ? "Pokaż" : "Ukryj"}
                </button>
                <button className="btn btn-sm btn-outline-danger" onClick={() => removeMessage(m.id)} title="Usuń komunikat" aria-label="Usuń komunikat">
                  <IconClose size={13} />
                </button>
              </div>
            </div>
          </li>
        ))}
        {messages.length === 0 && (
          <li className="list-group-item small text-body-secondary">Brak komunikatów.</li>
        )}
      </ul>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
//  Modal edycji posiedzenia
// ─────────────────────────────────────────────────────────────────────────

function EditMeetingModal({
  meetingId, initialName, initialNumber, initialScheduledAt, initialLocation, initialNameInflected, initialLocationInflected, settings, onClose, onSaved,
}: {
  meetingId: string;
  initialName: string;
  initialNumber: string;
  initialScheduledAt: string;
  initialLocation: string;
  initialNameInflected: string;
  initialLocationInflected: string;
  settings: MeetingClientState["settings"];
  onClose: () => void;
  onSaved: () => void;
}) {
  // konwertuj ISO na "YYYY-MM-DDTHH:mm" w strefie Warszawy
  const toLocalInput = (iso: string) => {
    const d = new Date(iso);
    const fmt = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Europe/Warsaw",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hour12: false,
    }).formatToParts(d);
    const get = (t: string) => fmt.find((p) => p.type === t)?.value ?? "00";
    return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
  };

  const [name, setName] = useState(initialName);
  const [number, setNumber] = useState(initialNumber);
  const [scheduledLocal, setScheduledLocal] = useState(toLocalInput(initialScheduledAt));
  const [location, setLocation] = useState(initialLocation);
  const [nameInflected, setNameInflected] = useState(initialNameInflected);
  const [locationInflected, setLocationInflected] = useState(initialLocationInflected);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    const r = await fetch(`/api/meetings/${meetingId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name, number,
        scheduledAt: localInputToWarsawISO(scheduledLocal),
        location: location.trim() || null,
        nameInflected: nameInflected.trim() || null,
        locationInflected: locationInflected.trim() || null,
      }),
    });
    if (!r.ok) {
      setError(await readUserError(r));
      setSubmitting(false);
      return;
    }
    onSaved();
  }

  return (
    <Modal title="Edycja posiedzenia" onClose={onClose} size="lg" closeOnBackdrop={false}>
      <form onSubmit={save} className="d-flex flex-column gap-3">
        <div>
          <label className="form-label" htmlFor="em-name">Nazwa</label>
          <input id="em-name" className="form-control" value={name} onChange={(e) => setName(e.target.value)} required />
        </div>
        <div className="row g-3">
          <div className="col-12 col-sm-6">
            <label className="form-label" htmlFor="em-number">Numer (np. „XII/2025”)</label>
            <input id="em-number" className="form-control" value={number} onChange={(e) => setNumber(e.target.value)} required />
          </div>
          <div className="col-12 col-sm-6">
            <label className="form-label" htmlFor="em-date">Data i godzina</label>
            <input id="em-date" type="datetime-local" className="form-control" value={scheduledLocal} onChange={(e) => setScheduledLocal(e.target.value)} required />
            <div className="form-text">Czas warszawski.</div>
          </div>
          <div className="col-12">
            <label className="form-label" htmlFor="em-location">Miejsce <span className="text-body-secondary fw-normal">(opcjonalnie)</span></label>
            <input id="em-location" className="form-control" value={location} maxLength={300} onChange={(e) => setLocation(e.target.value)} />
          </div>
          <div className="col-12 col-sm-6">
            <label className="form-label" htmlFor="em-name-inf">Nazwa - forma odmieniona <span className="text-body-secondary fw-normal">(zwołuję kogo? co?)</span></label>
            <input id="em-name-inf" className="form-control" value={nameInflected} maxLength={500} placeholder="np. XX Sesję Młodzieżowej Rady Powiatu" onChange={(e) => setNameInflected(e.target.value)} />
          </div>
          <div className="col-12 col-sm-6">
            <label className="form-label" htmlFor="em-loc-inf">Miejsce - forma odmieniona <span className="text-body-secondary fw-normal">(w czym?)</span></label>
            <input id="em-loc-inf" className="form-control" value={locationInflected} maxLength={300} placeholder="np. Sali obrad Starostwa Powiatowego" onChange={(e) => setLocationInflected(e.target.value)} />
          </div>
        </div>
        {error && <div className="alert alert-danger py-2 mb-0">{error}</div>}
        <div className="d-flex gap-2 justify-content-end">
          <button type="button" className="btn" onClick={onClose} disabled={submitting}>Anuluj</button>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? "Zapisuję…" : "Zapisz"}
          </button>
        </div>
      </form>

      {/* Ustawienia posiedzenia (kworum, lista mówców, publikacja) - tutaj, razem z edycją */}
      <div className="mt-4">
        <MeetingSettingsPanel meetingId={meetingId} settings={settings} />
      </div>
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────────────────────
//  Modal korekty zadeklarowanej większości (przeliczenie wyniku)
// ─────────────────────────────────────────────────────────────────────────

function RecomputeMajorityModal({
  vote, onClose, onDone,
}: {
  vote: VoteState;
  onClose: () => void;
  onDone: () => void;
}) {
  const [kind, setKind] = useState<MajorityKind>(vote.majorityKind);
  const [base, setBase] = useState<MajorityBase>(vote.majorityBase);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const KIND_LABEL: Record<string, string> = {
    SIMPLE: "Zwykła",
    ABSOLUTE: "Bezwzględna",
    QUALIFIED_TWO_THIRDS: "Kwalifikowana 2/3",
    QUALIFIED_THREE_FIFTHS: "Kwalifikowana 3/5",
  };

  async function recompute() {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(`/api/votes/${vote.id}/recompute-majority`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ majorityKind: kind, majorityBase: base }),
      });
      if (!r.ok) { setMsg(await readUserError(r)); setBusy(false); return; }
      onDone();
    } catch (e) {
      setMsg(String(e)); setBusy(false);
    }
  }

  return (
    <Modal
      title="Przelicz większość"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Anuluj</button>
          <button className="btn btn-primary" onClick={recompute} disabled={busy}>
            {busy ? "Przeliczanie…" : "Przelicz wynik"}
          </button>
        </>
      }
    >
      <p className="fw-medium mb-1">{vote.title}</p>
      <p className="small text-body-secondary">
        Korekta błędnie zadeklarowanej większości. Wynik zostanie przeliczony z zachowanych liczników i zaktualizowany także na ekranach wizualizacji.
      </p>
      <div className="d-flex flex-column gap-3">
        <div>
          <label className="form-label" htmlFor="rm-kind">Rodzaj większości</label>
          <select id="rm-kind" className="form-select" value={kind} onChange={(e) => setKind(e.target.value as MajorityKind)}>
            {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        <div>
          <label className="form-label" htmlFor="rm-base">Podstawa</label>
          <select id="rm-base" className="form-select" value={base} onChange={(e) => setBase(e.target.value as MajorityBase)}>
            <option value="OF_VOTERS">głosujących</option>
            <option value="OF_PRESENT">obecnych</option>
            <option value="OF_FULL_BODY">ustawowego składu</option>
          </select>
        </div>
      </div>
      {msg && <div className="alert alert-danger py-2 mt-3 mb-0">{msg}</div>}
    </Modal>
  );
}

// Modal edycji nazwy głosowania oraz kontekstu w raporcie (zastępuje monity przeglądarki).
function EditVoteModal({
  initialTitle, initialContext, showContext, onClose, onSubmit,
}: {
  initialTitle: string;
  initialContext: string | null;
  showContext: boolean;
  onClose: () => void;
  onSubmit: (title: string, context: string | null) => void;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [context, setContext] = useState(initialContext ?? "");

  function save(e: React.FormEvent) {
    e.preventDefault();
    onSubmit(title, context);
  }

  return (
    <Modal title="Edycja głosowania" onClose={onClose} closeOnBackdrop={false}>
      <form onSubmit={save} className="d-flex flex-column gap-3">
        <div>
          <label className="form-label" htmlFor="ev-title">Nazwa głosowania</label>
          <input id="ev-title" className="form-control" value={title} onChange={(e) => setTitle(e.target.value)} required autoFocus />
        </div>
        {showContext && (
          <div>
            <label className="form-label" htmlFor="ev-ctx">Kontekst w raporcie</label>
            <input
              id="ev-ctx"
              className="form-control"
              value={context}
              onChange={(e) => setContext(e.target.value)}
              placeholder="np. Wniosek zgłoszony w pkt 4 (puste = nazwa posiedzenia)"
            />
            <div className="form-text">Puste pole = nazwa posiedzenia.</div>
          </div>
        )}
        <div className="d-flex gap-2 justify-content-end">
          <button type="button" className="btn" onClick={onClose}>Anuluj</button>
          <button type="submit" className="btn btn-primary">Zapisz</button>
        </div>
      </form>
    </Modal>
  );
}

// D4: podgląd i edycja zapisów do dyskusji w PRZYSZŁYCH punktach (bez ich otwierania).
// Operator widzi kto się zapisał, może usunąć wpis, włączyć zapisy/widoczność i ustawić limit.
function FutureSignupsPanel({
  agenda, speakerLists, currentItemId, act, participants,
}: {
  agenda: { id: string; number: string; title: string; status: string; unnumbered?: boolean }[];
  speakerLists: NonNullable<MeetingClientState["speakerLists"]>;
  currentItemId: string | null;
  act: (path: string, body?: Record<string, unknown>, confirm?: ConfirmOptions, method?: string, success?: string) => void;
  participants: { userId: string; name: string; hasVotingRight: boolean }[];
}) {
  const [open, setOpen] = useState(false);

  const future = agenda.filter((a) => a.status === "PENDING" && a.id !== currentItemId);
  const listByItem = new Map(speakerLists.filter((l) => l.agendaItemId).map((l) => [l.agendaItemId as string, l]));
  const relevant = future.filter((a) => listByItem.has(a.id));

  if (relevant.length === 0) return null;
  const totalSignups = relevant.reduce((n, a) => n + (listByItem.get(a.id)?.entries.filter((e) => e.status === "WAITING").length ?? 0), 0);

  return (
    <div className="card">
      <button type="button" className="card-header border-0 w-100 text-start" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="card-title-text">Zapisy do przyszłych punktów{totalSignups > 0 ? ` (${totalSignups})` : ""}</span>
        <span className="text-body-secondary small d-inline-flex align-items-center gap-1">{open ? <>Zwiń <IconChevronUp size={14} /></> : <>Rozwiń <IconChevronDown size={14} /></>}</span>
      </button>
      <div className={`collapse${open ? " show" : ""}`}>
        <ul className="list-group list-group-flush">
          {relevant.map((a) => {
            const list = listByItem.get(a.id)!;
            return (
              <li key={a.id} className="list-group-item">
                <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
                  <div className="fw-medium min-w-0">{a.unnumbered ? a.title : `Pkt ${a.number}. ${a.title}`}</div>
                  <div className="d-flex align-items-center gap-3 small">
                    <div className="form-check mb-0">
                      <input className="form-check-input" type="checkbox" id={`fs-self-${list.id}`} checked={list.selfSignupEnabled} onChange={(e) => act(`/api/speakerlists/${list.id}`, { selfSignupEnabled: e.target.checked }, undefined, "PATCH")} />
                      <label className="form-check-label" htmlFor={`fs-self-${list.id}`}>zapisy</label>
                    </div>
                    <div className="form-check mb-0">
                      <input className="form-check-input" type="checkbox" id={`fs-vis-${list.id}`} checked={list.visibleToParticipants} onChange={(e) => act(`/api/speakerlists/${list.id}`, { visibleToParticipants: e.target.checked }, undefined, "PATCH")} />
                      <label className="form-check-label" htmlFor={`fs-vis-${list.id}`}>widoczna</label>
                    </div>
                  </div>
                </div>
                <FutureSignupList list={list} participants={participants} act={act} />
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

// Zapisy jednego przyszłego punktu: osoby w aktualnej kolejności (priorytetowe wg kolejki),
// usuwanie zapisu i dotychczasowe dopisywanie (zwykły / priorytet). Wspólne dla zwijanej karty
// "Zapisy do przyszłych punktów" i okna "Zapisani" przy punkcie porządku obrad.
function FutureSignupList({ list, participants, act }: {
  list: NonNullable<MeetingClientState["speakerLists"]>[number];
  participants: { userId: string; name: string; hasVotingRight: boolean }[];
  act: (path: string, body?: Record<string, unknown>, confirm?: ConfirmOptions, method?: string, success?: string) => void;
}) {
  const waiting = list.entries.filter((e) => e.status === "WAITING").sort((x, y) => x.order - y.order);
  return (
    <>
      {waiting.length === 0 ? (
        <div className="small mb-2 text-body-secondary">Brak zapisanych.</div>
      ) : (
        <ol className="list-unstyled d-flex flex-column gap-1 mb-2" aria-label="Zapisani do punktu (w kolejności)">
          {waiting.map((e, i) => (
            <li key={e.id} className="d-flex align-items-center justify-content-between gap-2">
              <span className="text-truncate">
                <span className="row-num mono small">{i + 1}.</span> {e.userName}
                {e.groupShort && <span className="small text-body-secondary"> ({e.groupShort})</span>}
                {e.priority && <span className="badge bg-success-subtle text-success-emphasis border border-success-subtle ms-1">Priorytet</span>}
              </span>
              <button className="btn btn-sm btn-outline-danger" onClick={() => act(`/api/speaker-entries/${e.id}/withdraw`, undefined, { title: "Usunąć zapis?", message: `Czy na pewno chcesz usunąć ${e.userName} z listy zapisanych?`, confirmLabel: "Usuń", danger: true }, "POST", "Zapis został usunięty.")}>Usuń</button>
            </li>
          ))}
        </ol>
      )}
      <AddToListRow listId={list.id} participants={participants} act={act} />
    </>
  );
}

// Wiersz dopisania uczestnika do listy mówców (przyszły punkt lub wnioski formalne).
function AddToListRow({ listId, participants, act }: {
  listId: string;
  participants: { userId: string; name: string; hasVotingRight: boolean }[];
  act: (path: string, body?: Record<string, unknown>, confirm?: ConfirmOptions, method?: string, success?: string) => void;
}) {
  const [userId, setUserId] = useState("");
  return (
    <div className="input-group input-group-sm">
      <select className="form-select" aria-label="Uczestnik do dopisania" value={userId} onChange={(e) => setUserId(e.target.value)}>
        <option value="">Dopisz uczestnika…</option>
        {participants.map((p) => <option key={p.userId} value={p.userId}>{p.name}{!p.hasVotingRight && " (bez prawa)"}</option>)}
      </select>
      <button className="btn" disabled={!userId} onClick={() => { act(`/api/speakerlists/${listId}/entries`, { userId, entryType: "REGULAR" }, undefined, "POST", "Zapis został dodany."); setUserId(""); }}>Zwykły</button>
      <button className="btn btn-outline-success" disabled={!userId} onClick={() => { act(`/api/speakerlists/${listId}/entries`, { userId, entryType: "REGULAR", priority: true }, undefined, "POST", "Zapis z priorytetem został dodany."); setUserId(""); }}>Priorytet</button>
    </div>
  );
}

// T9: import głosowań z tekstu (linia = tytuł) ze wspólnymi ustawieniami dla wszystkich.
function BulkImportModal({ meetingId, agenda, onClose, onDone }: {
  meetingId: string;
  agenda: { id: string; number: string; title: string }[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [mode, setMode] = useState<"text" | "agenda">("text");
  const [text, setText] = useState("");
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());

  const [visibility, setVisibility] = useState<"OPEN" | "SECRET">("OPEN");
  const [majorityKind, setMajorityKind] = useState<MajorityKind>("SIMPLE");
  const [majorityBase, setMajorityBase] = useState<MajorityBase>("OF_VOTERS");
  const [voteType, setVoteType] = useState<"STANDARD" | "QUORUM">("STANDARD");
  const [agendaItemId, setAgendaItemId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);

  const toggleItem = (id: string) => {
    setSelectedItems((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const submit = async () => {
    setBusy(true); setError(null);
    const url = mode === "text" ? `/api/meetings/${meetingId}/votes/bulk` : `/api/meetings/${meetingId}/votes/bulk-by-agenda`;
    const body = mode === "text"
      ? { text, type: "STANDARD", visibility, majorityKind, majorityBase, adHoc: agendaItemId === "", agendaItemId: agendaItemId || null }
      : { agendaItemIds: Array.from(selectedItems), type: voteType, visibility, majorityKind, majorityBase };
    const r = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    setBusy(false);
    if (!r.ok) { setError(await readUserError(r)); return; }
    onDone();
  };

  return (
    <Modal
      title="Hurtowe tworzenie głosowań"
      onClose={onClose}
      closeOnBackdrop={false}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Anuluj</button>
          {mode === "text" ? (
            <button className="btn btn-primary" onClick={submit} disabled={busy || lines.length === 0}>
              {busy ? "Tworzę…" : `Importuj ${lines.length} głosowań`}
            </button>
          ) : (
            <button className="btn btn-primary" onClick={submit} disabled={busy || selectedItems.size === 0}>
              {busy ? "Tworzę…" : `Utwórz ${selectedItems.size} głosowań`}
            </button>
          )}
        </>
      }
    >
      <div className="d-flex flex-column gap-3">
        <div className="btn-group" role="group" aria-label="Sposób tworzenia">
          <button type="button" className={`btn btn-sm ${mode === "text" ? "btn-primary" : "btn-outline-secondary"}`} onClick={() => setMode("text")}>Import z tekstu</button>
          <button type="button" className={`btn btn-sm ${mode === "agenda" ? "btn-primary" : "btn-outline-secondary"}`} onClick={() => setMode("agenda")}>Dla wybranych punktów</button>
        </div>
        <p className="small text-body-secondary mb-0">
          {mode === "text" ? "Jedna linia = jedno głosowanie." : "Po jednym głosowaniu na każdy zaznaczony punkt, z nazwą punktu."}
          {" "}Ustawienia poniżej dotyczą wszystkich utworzonych głosowań.
        </p>
        {mode === "text" ? (
          <div>
            <textarea
              className="form-control" rows={8}
              aria-label="Tytuły głosowań"
              placeholder={"np.\nUchwała w sprawie budżetu\nUchwała w sprawie planu zagospodarowania\nUchwała w sprawie zmiany statutu"}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="form-text">Rozpoznano głosowań: <span className="fw-semibold">{lines.length}</span></div>
          </div>
        ) : (
          <>
            <div>
              <div className="list-group overflow-y-auto" style={{ maxHeight: 240 }}>
                {agenda.length === 0 && <div className="list-group-item small text-body-secondary">Brak punktów porządku.</div>}
                {agenda.map((a) => (
                  <label key={a.id} className="list-group-item list-group-item-action d-flex align-items-center gap-2">
                    <input className="form-check-input" type="checkbox" checked={selectedItems.has(a.id)} onChange={() => toggleItem(a.id)} />
                    <span>{a.number ? `${a.number}. ` : ""}{a.title}</span>
                  </label>
                ))}
              </div>
              <div className="form-text">Zaznaczono punktów: <span className="fw-semibold">{selectedItems.size}</span></div>
            </div>
            <div>
              <label className="form-label" htmlFor="bi-type">Rodzaj głosowania</label>
              <select id="bi-type" className="form-select" value={voteType} onChange={(e) => setVoteType(e.target.value as "STANDARD" | "QUORUM")}>
                <option value="STANDARD">Zwykłe</option>
                <option value="QUORUM">Kworum</option>
              </select>
            </div>
          </>
        )}

        <div className="row g-3">
          <div className="col-12 col-sm-4">
            <label className="form-label" htmlFor="bi-vis">Jawność</label>
            <select id="bi-vis" className="form-select" value={visibility} onChange={(e) => setVisibility(e.target.value as "OPEN" | "SECRET")}>
              <option value="OPEN">Jawne</option>
              <option value="SECRET">Tajne</option>
            </select>
          </div>
          <div className="col-12 col-sm-4">
            <label className="form-label" htmlFor="bi-maj">Rodzaj większości</label>
            <select id="bi-maj" className="form-select" value={majorityKind} onChange={(e) => setMajorityKind(e.target.value as MajorityKind)}>
              <option value="SIMPLE">Zwykła</option>
              <option value="ABSOLUTE">Bezwzględna</option>
              <option value="QUALIFIED_TWO_THIRDS">Kwalifikowana 2/3</option>
              <option value="QUALIFIED_THREE_FIFTHS">Kwalifikowana 3/5</option>
            </select>
          </div>
          <div className="col-12 col-sm-4">
            <label className="form-label" htmlFor="bi-base">Podstawa większości</label>
            <select id="bi-base" className="form-select" value={majorityBase} onChange={(e) => setMajorityBase(e.target.value as MajorityBase)} disabled={majorityKind === "SIMPLE"}>
              <option value="OF_VOTERS">Głosujących</option>
              <option value="OF_PRESENT">Obecnych</option>
              <option value="OF_FULL_BODY">Ustawowego składu</option>
            </select>
          </div>
        </div>

        {mode === "text" && (
          <div>
            <label className="form-label" htmlFor="bi-item">Punkt porządku (opcjonalnie)</label>
            <select id="bi-item" className="form-select" value={agendaItemId} onChange={(e) => setAgendaItemId(e.target.value)}>
              <option value="">Bez punktu (ad hoc)</option>
              {agenda.map((a) => <option key={a.id} value={a.id}>{a.number ? `${a.number}. ` : ""}{a.title}</option>)}
            </select>
          </div>
        )}

        {error && <div className="alert alert-danger py-2 mb-0">{error}</div>}
      </div>
    </Modal>
  );
}

function EmailMeetingModal({ meetingId, participants, onClose }: {
  meetingId: string;
  participants: { userId: string; name: string; hasVotingRight: boolean }[];
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set(participants.filter((p) => p.hasVotingRight).map((p) => p.userId)));
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [includePublicLink, setIncludePublicLink] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Odbiorcy spoza posiedzenia: pozostałe konta w systemie i dowolne adresy e-mail.
  const [others, setOthers] = useState<{ id: string; name: string; email: string }[] | null>(null);
  const [otherQuery, setOtherQuery] = useState("");
  const [extra, setExtra] = useState("");

  useEffect(() => {
    const inMeeting = new Set(participants.map((p) => p.userId));
    fetch("/api/users", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : []))
      .then((list: { id: string; email: string; firstName: string; lastName: string; active: boolean }[]) =>
        setOthers(list.filter((u) => u.active && !inMeeting.has(u.id))
          .map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}`, email: u.email }))
          .sort((x, y) => x.name.localeCompare(y.name, "pl"))))
      .catch(() => setOthers([]));
  }, [participants]);

  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const setMany = (ids: string[], on: boolean) => setSelected((prev) => {
    const next = new Set(prev);
    for (const id of ids) { if (on) next.add(id); else next.delete(id); }
    return next;
  });

  const extraList = extra.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  const badExtra = extraList.filter((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  const total = selected.size + extraList.length - badExtra.length;
  const q = otherQuery.trim().toLowerCase();
  const visibleOthers = (others ?? []).filter((u) => !q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q));

  async function submit() {
    if (badExtra.length) { setError(`Niepoprawne adresy: ${badExtra.join(", ")}`); return; }
    setBusy(true); setError(null);
    try {
      const r = await fetch(`/api/meetings/${meetingId}/email`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userIds: Array.from(selected), emails: extraList, subject, body, includePublicLink }),
      });
      if (!r.ok) { setError(await readUserError(r)); return; }
      const j = await r.json().catch(() => null);
      notify.success("Wiadomość wysłana.", j?.count ? `Odbiorców: ${j.count}` : undefined);
      onClose();
    } catch {
      setError("Nie udało się wysłać wiadomości. Spróbuj ponownie.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Wyślij e-mail"
      onClose={onClose}
      closeOnBackdrop={false}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Anuluj</button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || total <= 0 || !subject.trim() || !body.trim()}>
            {busy ? "Wysyłam…" : `Wyślij (${Math.max(0, total)})`}
          </button>
        </>
      }
    >
      <div className="d-flex flex-column gap-3">
        <div>
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-1">
            <div className="form-label mb-0">Uczestnicy posiedzenia</div>
            <div className="d-flex gap-1">
              <button type="button" className="btn btn-sm" onClick={() => setMany(participants.map((p) => p.userId), true)}>Zaznacz wszystkich</button>
              <button type="button" className="btn btn-sm" onClick={() => setMany(participants.map((p) => p.userId), false)}>Odznacz</button>
            </div>
          </div>
          <div className="list-group overflow-y-auto" style={{ maxHeight: 180 }}>
            {participants.map((p) => (
              <label key={p.userId} className="list-group-item list-group-item-action d-flex align-items-center gap-2 py-1">
                <input className="form-check-input" type="checkbox" checked={selected.has(p.userId)} onChange={() => toggle(p.userId)} />
                {p.name}
              </label>
            ))}
          </div>
        </div>
        <div>
          <label className="form-label mb-1" htmlFor="em-others">Inne osoby z kontem w systemie (spoza posiedzenia)</label>
          <input id="em-others" className="form-control form-control-sm mb-1" placeholder="Szukaj po nazwisku lub adresie" value={otherQuery} onChange={(e) => setOtherQuery(e.target.value)} />
          <div className="list-group overflow-y-auto" style={{ maxHeight: 160 }}>
            {others === null && <div className="list-group-item small text-body-secondary">Wczytywanie…</div>}
            {others !== null && visibleOthers.length === 0 && <div className="list-group-item small text-body-secondary">Brak osób do wyboru.</div>}
            {visibleOthers.map((u) => (
              <label key={u.id} className="list-group-item list-group-item-action d-flex align-items-center gap-2 py-1">
                <input className="form-check-input" type="checkbox" checked={selected.has(u.id)} onChange={() => toggle(u.id)} />
                <span className="min-w-0">{u.name} <span className="small text-body-secondary">{u.email}</span></span>
              </label>
            ))}
          </div>
        </div>
        <div>
          <label className="form-label mb-1" htmlFor="em-extra">Dodatkowe adresy e-mail</label>
          <textarea id="em-extra" className={`form-control${badExtra.length ? " is-invalid" : ""}`} rows={2} placeholder="np. media@gmina.pl, sekretariat@gmina.pl" value={extra} onChange={(e) => setExtra(e.target.value)} aria-describedby="em-extra-help" />
          <div id="em-extra-help" className={badExtra.length ? "invalid-feedback d-block" : "form-text"}>
            {badExtra.length ? `Niepoprawne adresy: ${badExtra.join(", ")}` : "Oddziel przecinkiem, średnikiem albo nową linią. Przy kilku odbiorcach adresy są ukryte (UDW)."}
          </div>
        </div>
        <div>
          <label className="form-label" htmlFor="em-subject">Temat</label>
          <input id="em-subject" className="form-control" value={subject} onChange={(e) => setSubject(e.target.value)} />
        </div>
        <div>
          <label className="form-label" htmlFor="em-body">Treść</label>
          <textarea id="em-body" className="form-control" rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
        </div>
        <div className="form-check">
          <input className="form-check-input" type="checkbox" id="em-public" checked={includePublicLink} onChange={(e) => setIncludePublicLink(e.target.checked)} />
          <label className="form-check-label" htmlFor="em-public">Dołącz link do widoku publicznego (jeśli włączony dla tego posiedzenia)</label>
        </div>
        {error && <div className="alert alert-danger py-2 mb-0">{error}</div>}
      </div>
    </Modal>
  );
}

/** Odroczenie dalszej części albo zmiana terminu zaplanowanej części (rozdz. 5). */
function SittingModal({ mode, meetingId, next, defaultLocation, onClose, onDone }: {
  mode: "adjourn" | "plan"; meetingId: string; next: SittingView | null; defaultLocation: string | null;
  onClose: () => void; onDone: () => void | Promise<void>;
}) {
  const local = (iso: string | null) => { if (!iso) return ""; const d = new Date(iso); const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return z.toISOString().slice(0, 16); };
  const [at, setAt] = useState(mode === "plan" ? local(next?.plannedAt ?? null) : "");
  const [location, setLocation] = useState((mode === "plan" ? next?.location : null) ?? defaultLocation ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    const iso = at ? new Date(at).toISOString() : null;
    const r = mode === "adjourn"
      ? await fetch(`/api/meetings/${meetingId}/adjourn`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ nextAt: iso, location: location || null, note: note || null }) })
      : await fetch(`/api/meetings/${meetingId}/sittings`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seq: next?.seq, plannedAt: iso, location: location || null }) });
    setBusy(false);
    if (!r.ok) { await notifyFailure(r); return; }
    notify.success(mode === "adjourn" ? "Posiedzenie odroczone" : "Zapisano termin", iso ? new Date(iso).toLocaleString("pl-PL", { dateStyle: "long", timeStyle: "short" }) : undefined);
    await onDone();
  }
  return (
    <Modal title={mode === "adjourn" ? "Odrocz dalszą część posiedzenia" : `Termin części ${next?.seq ?? ""}`} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Anuluj</button>
      <button className={`btn ${mode === "adjourn" ? "btn-danger" : "btn-primary"}`} disabled={busy} onClick={submit}>{mode === "adjourn" ? "Odrocz" : "Zapisz"}</button>
    </>}>
      <div className="row g-3">
        <div className="col-12 col-md-6">
          <label className="form-label" htmlFor="sit-at">Termin kontynuacji</label>
          <input id="sit-at" type="datetime-local" className="form-control" value={at} onChange={(e) => setAt(e.target.value)} />
        </div>
        <div className="col-12 col-md-6">
          <label className="form-label" htmlFor="sit-loc">Miejsce</label>
          <input id="sit-loc" className="form-control" value={location} maxLength={300} onChange={(e) => setLocation(e.target.value)} />
        </div>
        {mode === "adjourn" && (
          <div className="col-12">
            <label className="form-label" htmlFor="sit-note">Podstawa odroczenia</label>
            <input id="sit-note" className="form-control" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
          </div>
        )}
      </div>
      {mode === "adjourn" && <div className="small text-body-secondary mt-3">Bieżąca część zostanie zakończona, rozpatrywany punkt zawieszony, a obecność zamknięta. Numer posiedzenia, porządek i numeracja głosowań pozostają.</div>}
    </Modal>
  );
}

const SIT_TZ = "Europe/Warsaw";
const sitDate = (iso: string) => new Date(iso).toLocaleDateString("pl-PL", { timeZone: SIT_TZ, day: "numeric", month: "long", year: "numeric" });
const sitTime = (iso: string) => new Date(iso).toLocaleTimeString("pl-PL", { timeZone: SIT_TZ, hour: "2-digit", minute: "2-digit" });

/** Części posiedzenia: terminy, godziny, sposób zakończenia, dokumenty części. */
function SittingsCard({ meetingId, sittings, paused }: { meetingId: string; sittings: SittingView[]; paused: boolean }) {
  return (
    <section className="card mb-3" aria-label="Części posiedzenia">
      <div className="card-header d-flex align-items-center gap-2">
        <strong className="me-auto">Części posiedzenia</strong>
        {paused && <a className="btn btn-sm" href={`/meetings/${meetingId}/notices`}>Zawiadomienie o kontynuacji</a>}
      </div>
      <ul className="list-group list-group-flush">
        {sittings.map((x) => (
          <li key={x.seq} className="list-group-item d-flex flex-wrap align-items-baseline gap-3">
            <span className="fw-semibold" style={{ minWidth: 70 }}>Część {x.seq}</span>
            <span className="flex-grow-1">
              {x.startedAt
                ? <>{sitDate(x.startedAt)}, {sitTime(x.startedAt)}{x.endedAt ? ` - ${sitTime(x.endedAt)}` : ""}</>
                : x.plannedAt ? <>planowana: {sitDate(x.plannedAt)}, {sitTime(x.plannedAt)}</> : <span className="text-body-secondary">termin nieustalony</span>}
              {x.location && <span className="text-body-secondary">, {x.location}</span>}
              {x.note && <div className="small text-body-secondary">{x.note}</div>}
            </span>
            <span className="small">
              {!x.startedAt ? <span className="badge text-bg-light border">zaplanowana</span>
                : !x.endedAt ? <span className="badge bg-success-subtle text-success-emphasis border border-success-subtle">trwa</span>
                : x.endKind === "ADJOURNED" ? <span className="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle">odroczono</span>
                : <span className="badge text-bg-light border">zamknięto</span>}
            </span>
            {x.startedAt && (
              <span className="small d-flex gap-2">
                <a href={`/meetings/${meetingId}/attendance?czesc=${x.seq}`}>obecność</a>
                <a href={`/api/meetings/${meetingId}/votes-report?czesc=${x.seq}&participation=1`}>głosowania (PDF)</a>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Ocena wniosku w panelu operatora: brak kworum daje „bez rozstrzygnięcia” (wynik arytmetyczny w nawiasie). */
function decisionText(v: { resultPassed: boolean | null; resultQuorumMet?: boolean | null; resultArithmetic?: boolean | null }): string {
  if (v.resultPassed == null && v.resultQuorumMet === false)
    return `Brak kworum - bez rozstrzygnięcia${v.resultArithmetic == null ? "" : v.resultArithmetic ? " (arytmetycznie: próg spełniony)" : " (arytmetycznie: próg niespełniony)"}`;
  if (v.resultPassed == null) return "Bez rozstrzygnięcia";
  return v.resultPassed ? "Przyjęto" : "Odrzucono";
}

/** Pozostały czas automatycznego zamknięcia (odliczanie z serwera). */
function AutoCloseCountdown({ at }: { at: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);
  const left = Math.max(0, Math.ceil((new Date(at).getTime() - now) / 1000));
  return <span className="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle" data-autoclose-left={left}>Automatyczne zamknięcie za {left} s</span>;
}

/** Liczby głosowania (lib/voteFigures - te same co w dokumentach), każda osobno. */
/** Rozdz. 24: wynik ważony (sumy wag) z podstawami kworum i większości. */
function WeightsLine({ w }: { w: ResultWeights }) {
  return (
    <div className="small mt-2" data-weights>
      <div className="row row-cols-3 g-0 border rounded-2 overflow-hidden text-center">
        <div className="col py-1 border-end"><div className="num fw-semibold">{fmtWeight(w.yes)}</div><div className="text-body-secondary">głosy za</div></div>
        <div className="col py-1 border-end"><div className="num fw-semibold">{fmtWeight(w.no)}</div><div className="text-body-secondary">głosy przeciw</div></div>
        <div className="col py-1"><div className="num fw-semibold">{fmtWeight(w.abstain)}</div><div className="text-body-secondary">głosy wstrzym.</div></div>
      </div>
      <div className="text-body-secondary mt-1">
        Oddane głosy {fmtWeight(w.cast)} z {fmtWeight(w.fullBodyPresent)} obecnych ({fmtWeight(w.fullBody)} w składzie)
        {w.threshold != null ? `, próg ${fmtWeight(w.threshold)}` : ""}
        {` - kworum od ${w.quorumByWeight ? "wag" : "osób"}, większość od ${w.majorityByWeight ? "wag" : "osób"}`}
        {w.split > 0 ? ` - głosy podzielone: ${w.split}` : ""}
      </div>
    </div>
  );
}

function FiguresLine({ f }: { f: VoteFigures }) {
  const items: [string, number | null][] = [
    ["pełny skład", f.fullBody], ["obecni", f.present], ["miejsca reprezentowane", f.represented || null],
    ["uprawnieni po wyłączeniach", f.eligible], ["oddane karty", f.cards], ["ważne głosy", f.valid],
    ["wstrzymało się", f.abstain], ["bez głosu", f.notVoted], ["nieważne", f.invalid], ["kworum", f.quorumRequired],
  ];
  return (
    <div className="small text-body-secondary mt-1" data-figures>
      {items.filter(([, n]) => n != null).map(([k, n]) => `${k}: ${n}`).join(" - ")}
      {f.quorumMet === false && <span className="text-warning-emphasis"> - brak kworum</span>}
    </div>
  );
}

const MAJ_KIND: Record<string, string> = { SIMPLE: "zwykła", ABSOLUTE: "bezwzględna", QUALIFIED_TWO_THIRDS: "kwalifikowana 2/3", QUALIFIED_THREE_FIFTHS: "kwalifikowana 3/5" };
const MAJ_BASE: Record<string, string> = { OF_VOTERS: "głosujących", OF_PRESENT: "obecnych", OF_FULL_BODY: "pełnego składu" };
const decisionWord = (p: unknown) => (p === true ? "przyjęto" : p === false ? "odrzucono" : "bez rozstrzygnięcia");
const majWords = (x: Record<string, unknown>) => `${MAJ_KIND[String(x.majorityKind)] ?? x.majorityKind} ${MAJ_BASE[String(x.majorityBase)] ?? ""}`.trim();
const when = (iso: string) => new Date(iso).toLocaleString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Powiązania i historia korekt głosowania (panel operatora - z rozstrzygnięciem). */
function VoteLineage({ v }: { v: VoteState }) {
  const r = v.resumption;
  const lines: React.ReactNode[] = [];
  if (v.sourceKind && v.sourceVoteId) lines.push(<span key="src">{v.sourceKind === "RESUMPTION" ? "Reasumpcja" : "Ponowienie"} głosowania nr {v.sourceNumber ?? "-"}</span>);
  if (r?.conflict) lines.push(<span key="cf" className="text-warning-emphasis fw-semibold">Konflikt reasumpcji: głosowanie nr {r.conflict.sourceNumber ?? "-"} ma kilka skutecznych reasumpcji (nr {r.conflict.numbers.map((n) => n ?? "-").join(", ")}) - wynik nie został zmieniony.</span>);
  else if (r && v.status === "CLOSED") lines.push(r.effective
    ? <span key="ef" className="fw-semibold">Wynik stosowany</span>
    : <span key="ef">{r.effectiveNumber != null ? `Wynik stosowany: głosowanie nr ${r.effectiveNumber}` : "Bez skutecznego rozstrzygnięcia"}</span>);
  for (const c of v.corrections ?? []) {
    const head = `${when(c.createdAt)}${c.userName ? ` (${c.userName})` : ""}`;
    if (c.kind === "MAJORITY") lines.push(<span key={c.id}>Korekta większości {head}: {majWords(c.before)} → {majWords(c.after)}; {decisionWord(c.before.resultPassed)} → {decisionWord(c.after.resultPassed)}</span>);
    else lines.push(<span key={c.id}>Korekta opisu {head}: {Object.keys(c.after).map((k) => (k === "title" ? "tytuł" : k === "description" ? "opis" : "kontekst")).join(", ")}</span>);
  }
  if (!lines.length) return null;
  return <div className="small mt-1 d-flex flex-column">{lines}</div>;
}
