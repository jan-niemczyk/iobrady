"use client";

import { fmtWeight, splitError } from "@/lib/weightedVotes";
import { ChairDesk } from "@/components/chair/ChairDesk";
import { useEffect, useState, useTransition, createContext, useContext, useCallback, useRef } from "react";
import { useHotkeys } from "@/lib/useHotkeys";
import { VoteErrorBoundary } from "./VoteErrorBoundary";
import { ask, notify, notifyFailure, readUserError } from "@/lib/feedback";
import type { AttendanceStatus, VoteType, VoteVisibility, MajorityType, MajorityKind, MajorityBase, VoteChoice } from "@prisma/client";
import { IconBackspace, IconCheck, IconChevronDown, IconClose } from "@/components/ui/Icon";
import "@/app/ballot-bootstrap.css";

export interface ActiveVote {
  id: string;
  title: string;
  /** Komisja lub grupy, które głosują (głosowanie z zakresem grup). */
  scopeLabel?: string | null;
  agendaItemTitle?: string | null;
  agendaItemNumber?: string | null;
  description?: string | null;
  type: VoteType;
  visibility: VoteVisibility;
  majority: MajorityType;
  majorityKind: MajorityKind;
  majorityBase: MajorityBase;
  minSelections: number | null;
  maxSelections: number | null;
  /** Ankieta: własne odpowiedzi, bez rozstrzygnięcia. */
  pollMode?: boolean;
  options: { id: string; order: number; label: string; positionNumber?: string | null; description?: string | null }[];
  alreadyVoted: boolean;
  myChoice: VoteChoice | null;
  mySelectedOptionIds: string[];
  /** pakiet: mój głos per pozycja */
  myPackageChoices?: { optionId: string; choice: VoteChoice }[];
  voteIsFinal?: boolean;
  /** PIN */
  pinRequired?: boolean;
  pinAuthorized?: boolean;
  /** pakiet */
  requireAllPositions?: boolean;
  /** Podwójne zatwierdzenie: po wyborze pytanie „czy na pewno”. */
  confirmCast?: boolean;
  /** Rozdz. 24: głosowanie ważone, własna waga i podział głosów (art. 411³ KSH). */
  weighted?: boolean;
  splitVoting?: boolean;
  myWeight?: number | null;
  mySplit?: { yes: number; no: number; abstain: number } | null;
}

interface InitialState {
  participantId: string;
  meetingId: string;
  meetingName: string;
  meetingNumber: string;
  userName: string;
  userId: string;
  hasVotingRight: boolean;
  isChairperson?: boolean;
  canUseMiniDisplay?: boolean;
  hasPriorityRight?: boolean;
  excludedFromMeeting?: boolean;
  allowFormalMotions?: boolean;
  attendanceCheck?: { active: boolean; selfEnabled: boolean; myPresent: boolean } | null;
  isInvitedGuest: boolean;
  attendance: AttendanceStatus | null;
  attendanceOpen: boolean;
  currentAgendaItem: {
    number: string; title: string; attachments?: AgendaAttachment[];
    /** Dyskusja łączna: oznaczenie i punkty grupy (tytuły osobno). */
    joint?: { label: string; items: { number: string | null; title: string }[] } | null;
  } | null;
  openMeetings?: { meetingId: string; name: string; number: string; hasVotingRight: boolean }[];
}

/** Załącznik bieżącego punktu (widoczny dla uczestników) - pobierany przez /api/attachments/[id]/download. */
interface AgendaAttachment { id: string; fileName: string; mimeType: string; sizeBytes: number }

interface SpeakerEntry {
  id: string;
  userName: string;
  isMe: boolean;
  order: number;
  status: "WAITING" | "SPEAKING" | "FINISHED" | "WITHDRAWN";
  entryType: "REGULAR" | "FORMAL_MOTION" | "AD_VOCEM";
  timeLimitSec: number | null;
  timeAdjustmentSec: number;
  startedAt: string | null;
}

interface SpeakerListInfo {
  id: string;
  selfSignupEnabled: boolean;
  allowRegular: boolean;
  allowAdVocem: boolean;
  allowFormalMotion: boolean;
  visibleToParticipants: boolean;
  defaultTimeLimitSec: number | null;
  mySignedUp: boolean;
  entries: SpeakerEntry[];
}

interface FormalMotionEntry {
  id: string; userName: string; isMe: boolean; order: number;
  status: "WAITING" | "SPEAKING" | "FINISHED" | "WITHDRAWN";
  groupShort: string | null;
  timeLimitSec: number | null; timeAdjustmentSec: number; startedAt: string | null;
}
interface FormalMotionsInfo {
  listId: string;
  entries: FormalMotionEntry[];
}

interface LastClosedVote {
  id: string;
  title: string;
  type: VoteType;
  visibility: VoteVisibility;
  number: number | null;
  closedAt: string | null;
  resultYes: number;
  resultNo: number;
  resultAbstain: number;
  resultCastCount: number;
  resultPresentCount: number;
  resultPassed: boolean | null;
  pollMode?: boolean;
  myChoice: VoteChoice | null;
  /** Dla typu LIST - liczba głosów na każdego kandydata; dla PACKAGE - wyniki per pozycja */
  options: { id: string; order: number; label: string; resultCount: number; positionNumber?: string | null; resultYes?: number; resultNo?: number; resultAbstain?: number }[];
  requireAllPositions?: boolean;
}

/** Tryb kotarkowy: stan udziału radnego (bez treści głosu) - z serwera, odtwarzany po odświeżeniu. */
interface BoothInfo {
  voteId: string;
  title: string;
  /** czy ta osoba w ogóle głosuje (prawo głosu, obecność, brak wyłączenia) */
  canVote: boolean;
  /** karta udostępniona TEJ osobie, głos jeszcze nieprzyjęty */
  granted: boolean;
  /** głos przyjęty */
  voted: boolean;
  /** czy ktokolwiek ma teraz kartę (do ostrzeżenia przewodniczącego przy zamknięciu) */
  busy: boolean;
}

interface SessionResponse extends Omit<InitialState, never> {
  activeVote: ActiveVote | null;
  booth?: BoothInfo | null;
  /** Organy głosujące w trwających głosowaniach komisji. */
  openScopes?: string[];
  /** Czy osoba ma kartę w którymkolwiek trwającym głosowaniu. */
  canVoteOpen?: boolean;
  lastClosedVote?: LastClosedVote | null;
  messages?: { id: string; content: string; publishedAt: string }[];
  speakerList?: SpeakerListInfo | null;
  formalMotions?: FormalMotionsInfo | null;
  /** Pytania przed głosowaniem: zapis na żądanie (bez karty i tytułu planowanego głosowania). */
  questions?: { listId: string; open: boolean; context: string | null; myEntryId: string | null; myStatus: string | null } | null;
}

// ─── Toasty (kolorowe potwierdzenia oddania głosu) ────────────────────────────
type ToastTone = "yes" | "no" | "abstain" | "accent" | "neutral";
interface ToastItem { id: number; title: string; detail?: string; tone: ToastTone }
const ToastCtx = createContext<(t: Omit<ToastItem, "id">) => void>(() => {});

function toneColors(tone: ToastTone): { bg: string; fg: string; bar: string } {
  switch (tone) {
    case "yes": return { bg: "var(--color-yes-bg)", fg: "var(--color-yes)", bar: "var(--color-yes)" };
    case "no": return { bg: "var(--color-no-bg)", fg: "var(--color-no)", bar: "var(--color-no)" };
    case "abstain": return { bg: "var(--color-abstain-bg)", fg: "var(--color-abstain)", bar: "var(--color-abstain)" };
    case "accent": return { bg: "var(--color-paper-2)", fg: "var(--color-accent)", bar: "var(--color-accent)" };
    default: return { bg: "var(--color-paper-2)", fg: "var(--color-ink)", bar: "var(--color-ink-3)" };
  }
}

function ToastHost({ toasts }: { toasts: ToastItem[] }) {
  return (
    <div className="pt-toast-host">
      {toasts.map((t) => {
        const c = toneColors(t.tone);
        return (
          <div key={t.id} style={{
            pointerEvents: "auto", width: "100%", maxWidth: 460, background: c.bg, color: c.fg,
            border: `1px solid ${c.bar}`, borderRadius: 10, padding: "12px 16px",
            boxShadow: "0 6px 24px rgba(0,0,0,0.18)", animation: "esog-toast-in 180ms ease-out",
          }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>{t.title}</div>
            {t.detail && <div style={{ fontSize: 13, marginTop: 2, color: "var(--color-ink-2)" }}>{t.detail}</div>}
          </div>
        );
      })}
      <style>{`@keyframes esog-toast-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }`}</style>
    </div>
  );
}

// Przywrócenie zwiniętej nakładki głosowań z treści strony (przycisk „Otwórz kartę głosowania”).
const OPEN_VOTE_EVENT = "iobrady:open-vote";

export function ParticipantSessionClient({ initial }: { initial: InitialState }) {
  const [state, setState] = useState<SessionResponse>({ ...initial, activeVote: null });
  const [pending, startTransition] = useTransition();
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeq = useRef(0);
  // Tryb kotarkowy: po przyjęciu głosu pokazujemy wyłącznie "Głos został przyjęty." - bez
  // dodatkowego dymka karty "Głos zapisany" (karta wysyła go sama; tu go pomijamy).
  const boothActiveRef = useRef(false);
  const pushToast = useCallback((t: Omit<ToastItem, "id">) => {
    if (boothActiveRef.current && t.title === "Głos zapisany") return;
    const id = ++toastSeq.current;
    setToasts((arr) => [...arr, { ...t, id }]);
    setTimeout(() => setToasts((arr) => arr.filter((x) => x.id !== id)), 4500);
  }, []);

  // Toast przy ROZPOCZĘCIU sprawdzenia obecności (przejście brak -> aktywne).
  // Dotyczy wyłącznie sprawdzenia obecności; kworum to osobny mechanizm (nie ustawia attendanceCheck.active).
  const prevAttendanceActive = useRef<boolean>(!!initial.attendanceCheck?.active);
  const firstAttendanceCheck = useRef(true);
  useEffect(() => {
    const active = !!state.attendanceCheck?.active;
    if (firstAttendanceCheck.current) {
      firstAttendanceCheck.current = false;
      prevAttendanceActive.current = active;
      return;
    }
    if (active && !prevAttendanceActive.current) {
      pushToast({ title: "Rozpoczęto sprawdzenie obecności", detail: state.attendanceCheck?.selfEnabled ? "Potwierdź swoją obecność." : "Obecność odnotowuje prowadzący.", tone: "accent" });
    }
    prevAttendanceActive.current = active;
  }, [state.attendanceCheck?.active, state.attendanceCheck?.selfEnabled, pushToast]);

  // Utrata połączenia: dwa kolejne nieudane odświeżenia (ok. 3-6 s) -> widoczny komunikat.
  // Pojedynczy błąd (chwilowe zerwanie) nie migocze komunikatem.
  const [offline, setOffline] = useState(false);
  const failCount = useRef(0);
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
      const r = await fetch(`/api/me/session?m=${initial.meetingId}`, { cache: "no-store" });
      if (r.ok) {
        const j = await r.json();
        failCount.current = 0;
        setOffline(false);
        // Posiedzenie zamknięte / brak aktywnego -> przeładuj widok serwerowy (ekran „brak posiedzeń").
        if (!j?.meetingId) { window.location.reload(); return; }
        setState((s) => ({ ...s, ...j }));
        return;
      }
      if (r.status < 500) { failCount.current = 0; setOffline(false); return; }
    } catch { /* brak sieci */ }
    failCount.current += 1;
    if (failCount.current >= 2) setOffline(true);
  }

  useEffect(() => {
    // Pierwsze pobranie stanu
    refetch();

    // SSE - real-time eventy z serwera (push z backendu)
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    function connect() {
      es = new EventSource(`/api/meetings/${initial.meetingId}/stream`);
      es.onmessage = () => refetch();
      es.onerror = () => {
        es?.close();
        // odporność na zerwane SSE (proxy, sieć mobilna) - reconnect po 2s
        reconnectTimer = setTimeout(connect, 2000);
      };
    }
    connect();

    // Polling backstop co 3s - gwarantuje odświeżenie nawet gdy SSE nie dowiezie
    // eventu (np. zmiana statusu posiedzenia otwarte/zamknięte przy zerwanym SSE).
    const pollTimer = setInterval(refetch, 3000);

    // Odśwież gdy radny wraca na kartę (np. odblokował telefon)
    function onVis() { if (document.visibilityState === "visible") refetch(); }
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", refetch);

    return () => {
      es?.close();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(pollTimer);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", refetch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial.meetingId]);

  const isPresent = state.attendance === "PRESENT";
  const quorumActive = !!state.activeVote && state.activeVote.type === "QUORUM";
  // Gość nie potwierdza obecności - zgłasza się do dyskusji i wniosków jak obecny (nie głosuje).
  const isGuest = !!state.isInvitedGuest;
  // Nieobecni (poza aktywnym głosowaniem kworum) nie widzą nic poza statusem obecności.
  const notPresent = !isPresent && !quorumActive && !isGuest;
  // Trwa głosowanie (także kotarkowe, gdy karta nie jest udostępniona tej osobie).
  const voteInProgress = !!state.activeVote || !!state.booth;
  boothActiveRef.current = !!state.booth;

  async function chairCloseVote(voteId: string, boothBusy: boolean) {
    const ok = await ask({
      title: "Zamknąć głosowanie i policzyć wynik?",
      message: boothBusy ? "Karta do głosowania jest nadal udostępniona osobie za kotarką, a jej głos nie został przyjęty. Zamknięcie unieważni udostępnienie." : undefined,
      confirmLabel: "Zamknij głosowanie",
      danger: boothBusy,
    });
    if (!ok) return;
    startTransition(async () => {
      try {
        const r = await fetch(`/api/votes/${voteId}/close`, { method: "POST" });
        if (!r.ok) await notifyFailure(r);
        else notify.success("Głosowanie zostało zakończone.");
      } catch (e) { await notifyFailure(e); }
      refetch();
    });
  }

  return (
    <ToastCtx.Provider value={pushToast}>
    <div className="pt-page pt-session">
      {/* Na telefonie opakowania .pt-col mają display: contents - układ i kolejność bez zmian.
          Na szerokich ekranach: nagłówek u góry, kolumna główna i kolumna zgłoszeń obok siebie. */}
      <div className="pt-col pt-head">
      <header className="pt-page-header">
        <div className="pt-kicker">Posiedzenie nr <span className="num">{state.meetingNumber}</span></div>
        <h1 className="pt-h1">{state.meetingName}</h1>
        <div className="pt-meta-row">
          <span className="flex items-center gap-2 min-w-0">
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: "var(--color-yes)", display: "inline-block", flexShrink: 0 }} />
            <span className="min-w-0">Zalogowano jako <strong>{state.userName}</strong></span>
          </span>
          <span className="pt-btn-group">
            {state.canUseMiniDisplay && (
              <a href="/session/mini" target="_blank" rel="noopener" className="pt-btn pt-btn-sm" title="Otwórz wąski widok 'wyświetlacz' (do nałożenia na stream/prezentację)">
                Otwórz wyświetlacz
              </a>
            )}
          </span>
        </div>
      </header>

      {offline && (
        <div role="alert" className="pt-panel pt-panel-body pt-text-sm" style={{ borderColor: "var(--color-no)", color: "var(--color-no)" }}>
          Brak połączenia z serwerem. Widok może być nieaktualny, a oddany teraz głos może nie dotrzeć. Ponawiam połączenie...
        </div>
      )}

      {state.openMeetings && state.openMeetings.length > 1 && (
        <section>
          <div className="pt-label mb-2">Twoje otwarte posiedzenia ({state.openMeetings.length})</div>
          <div className="flex flex-wrap gap-2">
            {state.openMeetings.map((m) => {
              const isCurrent = m.meetingId === state.meetingId;
              return (
                <a
                  key={m.meetingId}
                  href={`/session?m=${m.meetingId}`}
                  className="pt-chip"
                  aria-current={isCurrent ? "true" : undefined}
                  title={m.hasVotingRight ? "Masz prawo głosu" : "Bez prawa głosu"}
                >
                  Nr {m.number} - {m.name}{!m.hasVotingRight && " (bez prawa)"}
                </a>
              );
            })}
          </div>
        </section>
      )}

      <div className="pt-stats">
        <div className="pt-stat">
          <div className="pt-label">Status</div>
          <div className="pt-stat-value">
            {state.hasVotingRight ? "Z prawem głosu" : state.isInvitedGuest ? "Gość" : "Bez prawa głosu"}
          </div>
        </div>
        {!isGuest && (
          <div className={`pt-stat${state.attendance === "PRESENT" ? " pt-stat-ok" : ""}`}>
            <div className="pt-label">Obecność</div>
            <div className="pt-stat-value">
              {state.attendance === "PRESENT" ? <>Potwierdzona <IconCheck size={18} /></> : "Nie potwierdzona"}
            </div>
          </div>
        )}
      </div>
      </div>

      <div className="pt-col pt-col-main">

      {/* Tryb kotarkowy: stan radnego na samej górze - na telefonie widoczny bez przewijania. */}
      {state.booth && !notPresent && (
        <BoothStatusPanel
          booth={state.booth}
          isChairperson={!!state.isChairperson}
          pending={pending}
          onClose={() => chairCloseVote(state.booth!.voteId, state.booth!.busy)}
        />
      )}

      {state.currentAgendaItem && (
        <section className="pt-panel">
          <div className="pt-panel-body">
            {state.currentAgendaItem.joint ? (
              <>
                <div className="pt-label mb-1">Dyskusja łączna: {state.currentAgendaItem.joint.label}</div>
                {state.currentAgendaItem.joint.items.map((it, i) => (
                  <div key={i} className="flex items-baseline gap-3">
                    {it.number && <span className="num pt-muted" style={{ fontSize: 15 }}>{it.number}.</span>}
                    <span style={{ fontSize: 17, lineHeight: 1.3, fontWeight: 500 }}>{it.title}</span>
                  </div>
                ))}
              </>
            ) : (
              <>
                <div className="pt-label mb-1">Rozpatrywany punkt</div>
                <div className="flex items-baseline gap-3">
                  <span className="num pt-muted" style={{ fontSize: 15 }}>{state.currentAgendaItem.number}</span>
                  <span style={{ fontSize: 19, lineHeight: 1.3, fontWeight: 500 }}>{state.currentAgendaItem.title}</span>
                </div>
              </>
            )}
            {(state.currentAgendaItem.attachments?.length ?? 0) > 0 && (
              <ItemAttachments attachments={state.currentAgendaItem.attachments!} />
            )}
          </div>
        </section>
      )}

      {/* Komunikaty od obsługi i ściąga - tylko dla wskazanych odbiorców / prowadzącego (pusty = ukryty). */}
      <ChairDeskPanel meetingId={initial.meetingId} canManage={!!state.isChairperson} />

      <div>
        <a href={`/session/posiedzenie/${state.meetingId}`} className="pt-btn pt-btn-sm">
          Pełny porządek obrad, materiały i wyniki głosowań
        </a>
      </div>

      {/* KOMUNIKATY OPERATORA */}
      {state.messages && state.messages.length > 0 && (
        <section className="pt-panel pt-panel-accent pt-shrink" aria-label="Komunikaty operatora">
          <div className="pt-panel-head">
            <h2 className="pt-panel-title" style={{ color: "var(--color-seal)" }}>
              Komunikaty operatora ({state.messages.length})
            </h2>
          </div>
          <ul className="pt-list pt-scroll" aria-label="Lista komunikatów">
            {state.messages.map((m) => (
              <li key={m.id} style={{ alignItems: "flex-start" }}>
                <span className="num pt-muted shrink-0" style={{ fontSize: 13, paddingTop: 2 }}>
                  {new Date(m.publishedAt).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" })}
                </span>
                <span className="pt-grow">{m.content}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* SPRAWDZENIE OBECNOŚCI - samodzielne potwierdzenie w migawce */}
      {state.attendanceCheck?.active && (
        <AttendanceConfirm
          meetingId={state.meetingId}
          userId={initial.userId}
          selfEnabled={state.attendanceCheck.selfEnabled}
          myPresent={state.attendanceCheck.myPresent}
          onUpdate={refetch}
        />
      )}

      {/* Nakładka głosowań PONAD wyborem posiedzenia - obsługuje też kilka głosowań naraz. */}
      {/* Granica błędów: zerwane połączenie przy wysyłaniu głosu nie wywraca strony,
          a stan głosu jest pobierany ponownie z serwera (bez fałszywego potwierdzenia). */}
      <VoteErrorBoundary fullScreen onRecover={refetch}>
        <ActiveVotesOverlay showMeetingNames={(state.openMeetings?.length ?? 0) > 1} />
      </VoteErrorBoundary>

      {notPresent ? (
        <div className="pt-panel">
          <div className="pt-panel-body pt-text-sm pt-muted">
            Nie potwierdzono obecności. Poczekaj na sprawdzenie obecności przez prowadzącego - do tego czasu nie możesz głosować ani zapisywać się do dyskusji.
          </div>
        </div>
      ) : state.booth ? (
        null /* panel kotarkowy jest na górze kolumny */
      ) : state.activeVote ? (
        <div className="pt-panel">
          <div className="pt-panel-body">
            <p className="pt-text-sm pt-muted" style={{ margin: 0 }}>
              Trwa głosowanie.{state.openScopes && state.openScopes.length > 0 ? ` Głosuje: ${state.openScopes.join(", ")}.` : ""}
            </p>
            {(state.canVoteOpen ?? state.hasVotingRight) && (
              <button
                type="button"
                className="pt-btn pt-btn-primary mt-3"
                style={{ minHeight: 44 }}
                onClick={() => window.dispatchEvent(new Event(OPEN_VOTE_EVENT))}
              >
                Otwórz kartę głosowania
              </button>
            )}
            {state.isChairperson && (
              <button
                className="pt-btn pt-btn-sm pt-btn-outline-danger mt-3"
                disabled={pending}
                onClick={() => chairCloseVote(state.activeVote!.id, false)}
              >
                Zamknij głosowanie
              </button>
            )}
          </div>
        </div>
      ) : state.lastClosedVote ? (
        <LastResultsCard vote={state.lastClosedVote} />
      ) : (
        <div className="pt-panel">
          <div className="pt-panel-body pt-text-sm pt-muted">
            {state.hasVotingRight
              ? "Czekaj na otwarcie głosowania przez operatora."
              : "Uczestniczysz w posiedzeniu bez prawa głosu."}
          </div>
        </div>
      )}
      </div>

      {/* Poza głosowaniem: wniosek, lista mówców, zapisy - tylko dla obecnych, POD głosowaniem (D3). */}
      <div className="pt-col pt-col-side">
        {!notPresent && !voteInProgress && (isPresent || isGuest) && (
          <>
            {state.allowFormalMotions && !state.excludedFromMeeting && (
              <FormalMotionButton meetingId={state.meetingId} />
            )}
            {state.questions && !state.excludedFromMeeting && (
              <QuestionsSignup q={state.questions} pending={pending} onUpdate={refetch} />
            )}
            {state.speakerList && (state.speakerList.visibleToParticipants || state.speakerList.entries.length > 0) && (
              <SpeakerListView speakerList={state.speakerList} pending={pending} onUpdate={refetch} hasPriorityRight={state.hasPriorityRight} isChairperson={!!state.isChairperson} />
            )}
            {/* Kolejka wniosków formalnych - widoczna dla wszystkich; przewodniczący steruje. */}
            {state.formalMotions && state.formalMotions.entries.length > 0 && (
              <FormalMotionsQueue formalMotions={state.formalMotions} isChairperson={!!state.isChairperson} pending={pending} onUpdate={refetch} />
            )}
            {!state.excludedFromMeeting && (
              <SignupLists meetingId={state.meetingId} />
            )}
          </>
        )}
      </div>
    </div>
    <ToastHost toasts={toasts} />
    </ToastCtx.Provider>
  );
}

// Załączniki rozpatrywanego punktu - bezpośrednio pod jego nazwą. Pobieranie istniejącą drogą
// (/api/attachments/[id]/download - te same uprawnienia co w porządku obrad).
function fileKind(a: AgendaAttachment): string {
  const ext = a.fileName.includes(".") ? a.fileName.split(".").pop()!.toUpperCase() : "";
  if (ext && ext.length <= 5) return ext;
  if (a.mimeType === "application/pdf") return "PDF";
  return "PLIK";
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

function ItemAttachments({ attachments }: { attachments: AgendaAttachment[] }) {
  return (
    <ul className="pt-files" aria-label="Załączniki do punktu">
      {attachments.map((a) => (
        <li key={a.id}>
          <a href={`/api/attachments/${a.id}/download`} className="pt-file" title={`Pobierz: ${a.fileName}`}>
            <svg className="pt-file-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
              <path d="M14 3v5h5" />
            </svg>
            <span className="pt-file-name">{a.fileName}</span>
            <span className="pt-file-meta">{fileKind(a)}, {formatFileSize(a.sizeBytes)}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

// Tryb kotarkowy - ekrany wokół karty (sama karta pokazuje się w nakładce głosowań, gdy
// operator udostępni ją tej osobie). Treść głosu nigdy nie jest tu pokazywana.
function BoothStatusPanel({ booth, isChairperson, pending, onClose }: {
  booth: BoothInfo; isChairperson: boolean; pending: boolean; onClose: () => void;
}) {
  return (
    <section className="pt-panel" aria-label="Głosowanie tajne w trybie kotarkowym">
      <div className="pt-panel-body pt-booth" role="status" aria-live="polite">
        {booth.voted ? (
          <p className="pt-booth-msg">Głos został przyjęty.</p>
        ) : (
          <>
            <div className="pt-label">Głosowanie tajne</div>
            <div className="pt-booth-title">{booth.title}</div>
            {!booth.canVote ? (
              <p className="pt-booth-sub">Trwa głosowanie w trybie kotarkowym.</p>
            ) : booth.granted ? (
              <p className="pt-booth-msg">Karta do głosowania jest udostępniona.</p>
            ) : (
              <p className="pt-booth-msg">Poczekaj na wywołanie i udostępnienie głosowania</p>
            )}
          </>
        )}
        {isChairperson && (
          <button className="pt-btn pt-btn-sm pt-btn-outline-danger mt-3" disabled={pending} onClick={onClose}>
            Zamknij głosowanie
          </button>
        )}
      </div>
    </section>
  );
}

// ─────────────────────────────────────────────────────────────────────────
//  Karta do głosowania
// ─────────────────────────────────────────────────────────────────────────

export function VoteBallot({ vote, onCast }: { vote: ActiveVote; onCast: () => void }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>(vote.mySelectedOptionIds);
  const pushToast = useContext(ToastCtx);

  // Komponent montowany z key={vote.id}, więc stan startowy ustawia się raz dla danego
  // głosowania. NIE synchronizujemy z pollingiem - inaczej refetch co 3s nadpisałby
  // niewysłane jeszcze zaznaczenia radnego pustą tablicą z serwera.

  // Pewność oddania głosu: wysyłanie -> przyjęty przez serwer (toast) / odrzucony (komunikat
  // serwera) / nieznany (brak odpowiedzi - stan pobierany ponownie z serwera, bez fałszywego
  // potwierdzenia). Blokada ref chroni przed podwójnym wysłaniem (np. dwa szybkie skróty).
  const inFlight = useRef(false);
  const [sending, setSending] = useState(false);
  type CastPayload = { choice?: string; selectedOptionIds?: string[]; packageChoices?: { optionId: string; choice: VoteChoice }[]; invalid?: boolean; split?: { yes: number; no: number; abstain: number } };
  // Podwójne zatwierdzenie (ustawienie instancji albo wybór radnego): wybór, potem „czy na pewno”.
  const confirming = useRef(false);
  async function cast(payload: CastPayload) {
    if (inFlight.current || confirming.current) return;
    if (vote.confirmCast && vote.type !== "QUORUM") {
      confirming.current = true;
      const label: Record<string, string> = { YES: "ZA", NO: "PRZECIW", ABSTAIN: "WSTRZYMUJĘ SIĘ" };
      const short: Record<string, string> = { YES: "za", NO: "przeciw", ABSTAIN: "wstrz." };
      let title = "Oddać głos?", message: string | undefined;
      if (payload.invalid) { title = "Obecny, bez oddania głosu?"; }
      else if (payload.choice) { title = `Oddać głos: ${label[payload.choice] ?? payload.choice}?`; }
      else if (payload.split) { title = "Oddać głosy podzielone?"; message = splitText(payload.split); }
      else if (payload.selectedOptionIds) {
        const names = vote.options.filter((o) => payload.selectedOptionIds!.includes(o.id)).map((o) => o.label);
        message = names.length ? `Wskazano: ${names.join(", ")}` : "Bez wskazań.";
      } else if (payload.packageChoices) {
        const by = new Map(payload.packageChoices.map((c) => [c.optionId, c.choice as string]));
        message = vote.options.map((o, i) => `${o.positionNumber ?? i + 1}. ${short[by.get(o.id) ?? ""] ?? "-"}`).join("\n");
      }
      const ok = await ask({ title, message, confirmLabel: "Potwierdzam", cancelLabel: "Zmień wybór" });
      confirming.current = false;
      if (!ok) return;
    }
    send(payload);
  }
  // Stan zapisu głosu: wysyłanie, brak potwierdzenia (sprawdzanie na serwerze), wynik sprawdzenia.
  // Odmowa serwera trafia do `error`. Tajne: komunikaty bez treści wyboru.
  const [castNote, setCastNote] = useState<{ tone: "info" | "warning"; text: string } | null>(null);
  function send(payload: CastPayload) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    setCastNote({ tone: "info", text: "Wysyłanie głosu..." });
    // Jedno żądanie = jeden identyfikator; ponowienie po zerwanym połączeniu wysyła ten sam
    // identyfikator i chwilę wyboru, więc serwer nie doda drugiego głosu ani nie cofnie nowszego.
    const requestId = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    const body = JSON.stringify({ ...payload, requestId, clientAt: Date.now() });
    const post = async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      try {
        return await fetch(`/api/votes/${vote.id}/cast`, { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: ctrl.signal });
      } finally { clearTimeout(timer); }
    };
    startTransition(async () => {
      try {
        let r: Response | null = null;
        try { r = await post(); } catch { r = null; }
        if (!r) {
          setCastNote({ tone: "warning", text: "Brak potwierdzenia zapisu. Sprawdzanie stanu głosu..." });
          try { r = await post(); } catch { r = null; }
        }
        if (!r) {
          // Brak odpowiedzi nie przesądza o wyniku: pytamy serwer o stan zapisu tego żądania.
          let state: { status: string; voted: boolean; recorded: boolean } | null = null;
          try {
            const c = await fetch(`/api/votes/${vote.id}/cast?requestId=${encodeURIComponent(requestId)}`, { cache: "no-store" });
            if (c.ok) state = await c.json();
          } catch { state = null; }
          if (!state) setCastNote({ tone: "warning", text: "Brak potwierdzenia zapisu. Nie wiadomo, czy głos dotarł - sprawdź połączenie." });
          else if (state.recorded) { setCastNote(null); showCastToast(payload); }
          else if (state.voted) setCastNote({ tone: "info", text: "Głos jest zapisany." });
          else setCastNote({ tone: "warning", text: state.status === "OPEN" ? "Głos nie został zapisany. Zagłosuj ponownie." : "Głos nie został zapisany. Głosowanie jest zakończone." });
          onCast();
          return;
        }
        if (!r.ok) {
          setCastNote(null);
          setError(`Głos odrzucony. ${await readUserError(r)}`);
          onCast();
          return;
        }
        setCastNote(null);
        showCastToast(payload);
        onCast();
      } finally {
        inFlight.current = false;
        setSending(false);
      }
    });
  }

  // Kolorowy toast z konkretnym oddanym głosem (także lista/pakiet).
  function showCastToast(payload: CastPayload) {
    // Tajne: NIE ujawniamy jak zagłosowano - wyłącznie neutralne potwierdzenie.
    if (vote.visibility === "SECRET") {
      pushToast({ title: "Głos zapisany", detail: vote.title, tone: "neutral" });
      return;
    }
    if (vote.type === "QUORUM") {
      pushToast({ title: "Potwierdzono obecność", tone: "yes" });
      return;
    }
    if (vote.type === "STANDARD" && payload.split) {
      pushToast({ title: "Głosy zapisane", detail: splitText(payload.split), tone: "accent" });
      return;
    }
    if (vote.type === "STANDARD" && payload.choice) {
      const map: Record<string, { t: string; tone: ToastTone }> = {
        YES: { t: "ZA", tone: "yes" }, NO: { t: "PRZECIW", tone: "no" }, ABSTAIN: { t: "WSTRZYMUJĘ SIĘ", tone: "abstain" },
      };
      const m = map[payload.choice] ?? { t: payload.choice, tone: "accent" as ToastTone };
      pushToast({ title: `Głos zapisany: ${m.t}`, detail: vote.title, tone: m.tone });
      return;
    }
    if (vote.type === "LIST") {
      const labels = vote.options.filter((o) => (payload.selectedOptionIds ?? []).includes(o.id)).map((o) => o.label);
      pushToast({
        title: "Głos zapisany",
        detail: labels.length ? `Wskazano: ${labels.join(", ")}` : "Brak wskazań",
        tone: "accent",
      });
      return;
    }
    if (vote.type === "PACKAGE" && payload.packageChoices) {
      const label: Record<string, string> = { YES: "za", NO: "przeciw", ABSTAIN: "wstrz." };
      const byOption = new Map(payload.packageChoices.map((c) => [c.optionId, c.choice as string]));
      const parts = vote.options.map((o, i) => `${o.positionNumber ?? i + 1}. ${label[byOption.get(o.id) ?? ""] ?? "-"}`);
      pushToast({ title: "Głos zapisany", detail: parts.join(", "), tone: "accent" });
      return;
    }
    pushToast({ title: "Głos zapisany", detail: vote.title, tone: "accent" });
  }

  const isList = vote.type === "LIST";
  const bsTheme = useBsTheme();

  return (
    <div className="bs-ballot slide-in">
    <div className="card vote-card" data-bs-theme={bsTheme}>
      <div className="card-header py-2">
        <span className="badge rounded-pill live-pill">
          Trwa głosowanie - {vote.visibility === "SECRET" ? "tajne" : "jawne"}
        </span>
      </div>
      {vote.scopeLabel && (
        <div className="vote-scope">Głosuje: {vote.scopeLabel}</div>
      )}
      <div className="card-body p-4">
        {vote.agendaItemTitle && (
          <div className="small text-body-secondary mb-1">
            {vote.agendaItemNumber ? `Punkt ${vote.agendaItemNumber}. ` : ""}{vote.agendaItemTitle}
          </div>
        )}
        <h2 className="vote-title fw-medium mb-3">{vote.title}</h2>
        {vote.description && (
          <p className="small text-body-secondary mb-3">{vote.description}</p>
        )}

        {(() => {
          // "Pierwszy głos ostateczny": po oddaniu głosu chowamy panel głosowania w całości
          // (przyciski/lista niepotrzebne). Zostaje sam komunikat "Twój głos" poniżej.
          // Oddanie wykrywamy przez alreadyVoted (marker/ballot) lub zapamiętany wybór.
          const hasVoted = vote.alreadyVoted || vote.myChoice != null || vote.mySelectedOptionIds.length > 0;
          const hideBallot = !!vote.voteIsFinal && hasVoted;
          if (hideBallot) return null;
          // Bramka PIN: dopóki radny nie wpisze poprawnego PIN-u, przyciski głosowania są ukryte.
          if (vote.pinRequired && !vote.pinAuthorized) {
            return <PinGate voteId={vote.id} onAuthorized={onCast} />;
          }
          return vote.type === "QUORUM" ? (
            <QuorumBallot
              confirmed={vote.myChoice === "YES"}
              onCast={() => cast({ choice: "YES" })}
              pending={pending}
            />
          ) : vote.type === "PACKAGE" ? (
            <PackageBallot
              vote={vote}
              secret={vote.visibility === "SECRET"}
              onCast={(choices) => cast({ packageChoices: choices })}
              onInvalid={() => cast({ invalid: true })}
              pending={pending}
            />
          ) : !isList ? (
            <>
              {vote.weighted && vote.myWeight != null && (
                <div className="small text-body-secondary mb-2" data-my-weight>Liczba Twoich głosów: <span className="num fw-semibold">{fmtWeight(vote.myWeight)}</span></div>
              )}
              <StandardBallot
                myChoice={vote.myChoice}
                secret={vote.visibility === "SECRET"}
                alreadyVoted={vote.alreadyVoted}
                onCast={(choice) => cast({ choice })}
                onInvalid={() => cast({ invalid: true })}
                pending={pending}
              />
              {vote.weighted && vote.splitVoting && (vote.myWeight ?? 1) > 1 && (
                <SplitBallot key={vote.mySplit ? "s" : "n"} weight={vote.myWeight ?? 1} initial={vote.mySplit ?? null} pending={pending} onCast={(split) => cast({ split })} />
              )}
            </>
          ) : (
            <ListBallot
              options={vote.options}
              selectedIds={selectedIds}
              setSelectedIds={setSelectedIds}
              min={vote.minSelections ?? 0}
              max={vote.maxSelections ?? vote.options.length}
              poll={vote.pollMode === true}
              onCast={() => cast({ selectedOptionIds: selectedIds })}
              pending={pending}
              alreadyVoted={vote.alreadyVoted}
            />
          );
        })()}

        <div role="status" aria-live="polite" data-cast-note={castNote ? castNote.tone : undefined} className={castNote ? `small mt-3 mb-0 ${castNote.tone === "warning" ? "alert alert-warning py-2 px-3" : "text-body-secondary"}` : "visually-hidden"}>{castNote?.text ?? (sending ? "Wysyłanie głosu..." : "")}</div>
        {error && <div role="alert" className="alert alert-danger small py-2 px-3 mt-3 mb-0">{error}</div>}

        {vote.alreadyVoted && vote.visibility === "OPEN" && vote.mySplit && vote.type === "STANDARD" && (
          <div className="text-center border border-2 border-dark rounded-1 bg-body-tertiary px-3 py-3 mt-4" data-my-split>
            <div className="small text-body-secondary">Twoje głosy</div>
            <div className="fs-5 fw-medium">{splitText(vote.mySplit)}</div>
            <p className="small text-body-secondary mt-1 mb-0">
              {vote.voteIsFinal ? "Głos jest ostateczny - nie można go zmienić." : "Możesz zmienić swój głos do czasu zamknięcia głosowania."}
            </p>
          </div>
        )}

        {vote.alreadyVoted && vote.visibility === "OPEN" && vote.myChoice && vote.type !== "QUORUM" && (
          <div className={`text-center border border-2 border-dark rounded-1 px-3 py-3 mt-4 ${vote.myChoice === "YES" ? "bg-success-subtle" : vote.myChoice === "NO" ? "bg-danger-subtle" : "bg-warning-subtle"}`}>
            <div className="small text-body-secondary">Twój głos</div>
            <div className={`fs-5 fw-medium ${vote.myChoice === "YES" ? "text-success" : vote.myChoice === "NO" ? "text-danger" : "text-warning-emphasis"}`}>
              {vote.myChoice === "YES" ? "ZA" : vote.myChoice === "NO" ? "PRZECIW" : "WSTRZYMUJĘ SIĘ"}
            </div>
            <p className="small text-body-secondary mt-1 mb-0">
              {vote.voteIsFinal ? "Głos jest ostateczny - nie można go zmienić." : "Możesz zmienić swój głos do czasu zamknięcia głosowania."}
            </p>
          </div>
        )}

        {vote.alreadyVoted && vote.visibility === "OPEN" && isList && (
          <div className="text-center border border-2 border-dark rounded-1 bg-success-subtle px-3 py-3 mt-4">
            <div className="small text-body-secondary">Twój głos</div>
            <div className="fs-5 fw-medium text-success">Głos został oddany</div>
            <p className="small text-body-secondary mt-1 mb-0">
              {vote.voteIsFinal ? "Głos jest ostateczny - nie można go zmienić." : "Możesz zmienić swój wybór do czasu zamknięcia głosowania."}
            </p>
          </div>
        )}

        {vote.alreadyVoted && vote.visibility === "SECRET" && (
          <div className="text-center border border-2 border-dark rounded-1 bg-body-tertiary px-3 py-3 mt-4">
            <div className="small text-body-secondary">Głosowanie tajne</div>
            <div className="fs-5 fw-medium">Twój głos został oddany</div>
            <p className="small text-body-secondary mt-1 mb-0">Wybór pozostaje anonimowy i nie jest nigdzie zapisywany.</p>
          </div>
        )}
      </div>
    </div>
    </div>
  );
}

/** Motyw Bootstrapa karty zgodny z trybem panelu (atrybut data-theme na <html>, przełącznik „Tryb czarny”). */
function useBsTheme(): "light" | "dark" {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  useEffect(() => {
    const el = document.documentElement;
    const read = () => setTheme(el.getAttribute("data-theme") === "dark" ? "dark" : "light");
    read();
    const mo = new MutationObserver(read);
    mo.observe(el, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);
  return theme;
}

/** Podział głosów jako tekst (za, przeciw, wstrzymuję się). */
function splitText(s: { yes: number; no: number; abstain: number }): string {
  return `za ${fmtWeight(s.yes)}, przeciw ${fmtWeight(s.no)}, wstrzymuję się ${fmtWeight(s.abstain)}`;
}

/**
 * Głosowanie odmienne z każdej akcji (art. 411³ KSH): uczestnik dzieli swoje głosy między
 * odpowiedzi. Głosy nierozdzielone nie są oddane.
 */
function SplitBallot({ weight, initial, pending, onCast }: {
  weight: number;
  initial: { yes: number; no: number; abstain: number } | null;
  pending: boolean;
  onCast: (split: { yes: number; no: number; abstain: number }) => void;
}) {
  const [open, setOpen] = useState(!!initial);
  const [vals, setVals] = useState<{ yes: string; no: string; abstain: string }>({
    yes: initial ? String(initial.yes) : "", no: initial ? String(initial.no) : "", abstain: initial ? String(initial.abstain) : "",
  });
  const num = (v: string) => (v.trim() === "" ? 0 : Number(v));
  const split = { yes: num(vals.yes), no: num(vals.no), abstain: num(vals.abstain) };
  const err = splitError(weight, split);
  const rest = weight - split.yes - split.no - split.abstain;
  if (!open) {
    return (
      <div className="mt-3 text-center">
        <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => setOpen(true)}>Podziel głosy</button>
      </div>
    );
  }
  const field = (k: "yes" | "no" | "abstain", label: string) => (
    <div className="col">
      <label className="form-label small mb-1" htmlFor={`split-${k}`}>{label}</label>
      <input id={`split-${k}`} className="form-control num text-end" inputMode="numeric" value={vals[k]}
        onChange={(e) => setVals((v) => ({ ...v, [k]: e.target.value.replace(/\D/g, "").slice(0, 10) }))} />
    </div>
  );
  return (
    <fieldset className="border rounded-2 p-3 mt-3" data-split-ballot>
      <legend className="fs-6 fw-medium float-none w-auto px-1 mb-0">Podział głosów</legend>
      <div className="row g-2">
        {field("yes", "Za")}
        {field("no", "Przeciw")}
        {field("abstain", "Wstrzymuję się")}
      </div>
      <div className={`small mt-2 ${rest < 0 ? "text-danger" : "text-body-secondary"}`} aria-live="polite">
        {rest >= 0 ? `Nierozdzielone: ${fmtWeight(rest)} z ${fmtWeight(weight)}` : `Przekroczono liczbę głosów o ${fmtWeight(-rest)}`}
      </div>
      <button type="button" className="btn btn-primary w-100 mt-2" disabled={pending || !!err} onClick={() => onCast(split)}>Oddaj podzielone głosy</button>
    </fieldset>
  );
}

function StandardBallot({
  myChoice, secret, onCast, onInvalid, pending, locked,
}: {
  myChoice: VoteChoice | null;
  secret: boolean;
  alreadyVoted: boolean;
  locked?: boolean;
  onCast: (c: VoteChoice) => void;
  onInvalid: () => void;
  pending: boolean;
}) {
  const buttons: { choice: VoteChoice; label: string; cls: string }[] = [
    { choice: "YES", label: "Za", cls: "btn-success" },
    { choice: "NO", label: "Przeciw", cls: "btn-danger" },
    { choice: "ABSTAIN", label: "Wstrzymuję się", cls: "btn-warning" },
  ];
  // Skróty: Z/P/W oddają głos od razu (auto-wysłanie). O - obecny bez głosu (tajne).
  const canVote = !pending && !locked;
  // Który przycisk wysłano - w jawnym pokazujemy „wysyłanie…” na nim, w tajnym tylko ogólny napis.
  const [sentChoice, setSentChoice] = useState<VoteChoice | null>(null);
  const cast = (c: VoteChoice) => { setSentChoice(c); onCast(c); };
  useHotkeys([
    { key: "z", enabled: canVote, action: () => cast("YES"), description: "Głos: Za" },
    { key: "p", enabled: canVote, action: () => cast("NO"), description: "Głos: Przeciw" },
    { key: "w", enabled: canVote, action: () => cast("ABSTAIN"), description: "Głos: Wstrzymuję się" },
    { key: "o", enabled: canVote && secret, action: () => onInvalid(), description: "Obecny, bez głosu" },
  ], [canVote, secret]);
  return (
    <div className="d-grid gap-2">
      {buttons.map((b) => {
        // W głosowaniu TAJNYM nigdy nie pokazujemy który przycisk został wybrany
        // (brak ptaszka, brak obramówki). W jawnym - pokazujemy.
        const isMine = !secret && myChoice === b.choice;
        return (
          <button
            key={b.choice}
            disabled={pending || locked}
            onClick={() => cast(b.choice)}
            className={`btn ${b.cls} btn-vote${isMine ? " btn-mine" : ""}`}
          >
            {b.label}{isMine && !pending && <> <IconCheck size={20} strokeWidth={2.4} /></>}{pending && !secret && sentChoice === b.choice && " - wysyłanie…"}
          </button>
        );
      })}
      {/* Tylko tajne: „Obecny” - obecny, nie głosuje. W trakcie liczy się jako oddana karta (żeby nie
          zdradzać wyboru), po zamknięciu jako „nie głosowało”. */}
      {secret && (
        <button
          disabled={pending || locked}
          onClick={onInvalid}
          className="btn btn-outline-dark btn-vote"
          title="Obecny, bez oddania głosu"
        >
          Obecny
        </button>
      )}
      {pending && secret && <div aria-hidden="true" className="small text-center text-body-secondary">Wysyłanie głosu…</div>}
    </div>
  );
}

function ListBallot({
  options, selectedIds, setSelectedIds, min, max, onCast, pending, alreadyVoted, locked, poll,
}: {
  poll?: boolean;
  options: { id: string; order: number; label: string }[];
  selectedIds: string[];
  setSelectedIds: (s: string[]) => void;
  min: number; max: number;
  onCast: () => void;
  pending: boolean;
  alreadyVoted: boolean;
  locked?: boolean;
}) {
  function toggle(id: string) {
    if (selectedIds.includes(id)) {
      setSelectedIds(selectedIds.filter((s) => s !== id));
    } else {
      if (selectedIds.length >= max) return; // przekroczono maks
      setSelectedIds([...selectedIds, id]);
    }
  }

  const remaining = max - selectedIds.length;
  const tooFew = selectedIds.length < min;

  // Lista z aktywną pozycją przesuwaną strzałkami (działa przy dowolnej liczbie kandydatów).
  // Domyślnie każda pozycja = "przeciw" (niezaznaczona). Z lub "+" zaznacza aktywną jako ZA,
  // "-" kasuje. O zatwierdza (wyróżniony przycisk zatwierdzenia).
  const [activeIdx, setActiveIdx] = useState(0);
  const canAct = !pending && !locked;
  const markActive = () => {
    const o = options[activeIdx];
    if (!o) return;
    if (!selectedIds.includes(o.id) && selectedIds.length >= max) return;
    if (!selectedIds.includes(o.id)) {
      setSelectedIds([...selectedIds, o.id]);
      // po zaznaczeniu przejdź do kolejnej pozycji (wygoda przy wyborze wielu)
      if (activeIdx < options.length - 1) setActiveIdx((i) => i + 1);
    }
  };
  const unmarkActive = () => {
    const o = options[activeIdx];
    if (!o) return;
    if (selectedIds.includes(o.id)) setSelectedIds(selectedIds.filter((s) => s !== o.id));
  };
  useHotkeys([
    { key: "ArrowDown", enabled: canAct, action: () => setActiveIdx((i) => Math.min(options.length - 1, i + 1)), description: "Następna pozycja" },
    { key: "ArrowUp", enabled: canAct, action: () => setActiveIdx((i) => Math.max(0, i - 1)), description: "Poprzednia pozycja" },
    { key: "z", enabled: canAct, action: markActive, description: "ZA dla aktywnej pozycji" },
    { key: "+", enabled: canAct, action: markActive, description: "ZA dla aktywnej pozycji" },
    { key: "=", enabled: canAct, action: markActive, description: "ZA dla aktywnej pozycji" },
    { key: "-", enabled: canAct, action: unmarkActive, description: "Kasuj wybór aktywnej pozycji" },
    { key: "o", enabled: canAct && !tooFew, action: onCast, description: "Zatwierdź i wyślij głos" },
  ], [canAct, tooFew, activeIdx, selectedIds.join(","), options.map((o) => o.id).join(",")]);

  return (
    <div>
      <p className="small text-body-secondary mb-3">
        Wybierz {min === max ? `dokładnie ${min}` : `od ${min} do ${max}`} {poll ? "odpowiedzi" : "opcji"}.{!poll && <> <strong>Niezaznaczenie = głos przeciw danemu kandydatowi.</strong></>}
      </p>
      <ul className="list-group border border-dark rounded-1">
        {options.map((o, i) => {
          const checked = selectedIds.includes(o.id);
          const disabled = locked || (!checked && selectedIds.length >= max);
          const isActive = i === activeIdx;
          return (
            <li key={o.id} className={`list-group-item p-0 border-0 border-bottom${checked ? " list-group-item-success" : ""}${isActive ? " ballot-item-active" : ""}`}>
              <label
                className={`d-flex align-items-center gap-3 px-3 py-2 w-100 ${disabled ? "opacity-50" : ""}`}
                style={{ cursor: disabled ? "default" : "pointer", minHeight: 52 }}
                onClick={() => setActiveIdx(i)}
              >
                <input
                  type="checkbox"
                  className="form-check-input ballot-check"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => toggle(o.id)}
                />
                <span className="small text-body-secondary font-monospace" style={{ width: 24 }}>{o.order}.</span>
                <span className="flex-grow-1">{o.label}</span>
                {checked
                  ? <span className="badge text-bg-success">ZA</span>
                  : <span className="badge border border-danger text-danger bg-danger-subtle fw-normal">PRZECIW</span>}
              </label>
            </li>
          );
        })}
      </ul>

      <div className="d-flex align-items-center justify-content-between mt-3 small text-body-secondary">
        <span>
          Zaznaczono: <span className="font-monospace">{selectedIds.length}</span> / {max}
          {remaining > 0 && ` (pozostało ${remaining})`}
        </span>
        {tooFew && <span className="text-danger">Wymagane co najmniej {min}</span>}
      </div>

      <button
        className="btn btn-dark btn-vote w-100 mt-3"
        disabled={pending || tooFew || locked}
        onClick={onCast}
      >
        {locked ? "Głos oddany" : pending ? "Wysyłam…" : alreadyVoted ? "Aktualizuj głos" : "Zatwierdź i wyślij głos"}
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
//  Widok listy mówców dla uczestnika
// ─────────────────────────────────────────────────────────────────────────

/** Pytania przed głosowaniem: zapis i wycofanie w osobnej kolejce (oddzielnej od dyskusji nad punktem). */
function QuestionsSignup({ q, pending, onUpdate }: { q: NonNullable<SessionResponse["questions"]>; pending: boolean; onUpdate: () => void }) {
  const [busy, setBusy] = useState(false);
  async function run(url: string, body?: object, ok?: string) {
    setBusy(true);
    const r = await fetch(url, { method: "POST", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
    setBusy(false);
    if (!r.ok) { await notifyFailure(r); return; }
    if (ok) notify.success(ok);
    onUpdate();
  }
  return (
    <section className="pt-panel pt-shrink" data-testid="questions-signup">
      <div className="pt-panel-head">
        <h2 className="pt-panel-title">Pytania przed głosowaniem</h2>
      </div>
      <div className="pt-panel-body">
        {q.context && <div className="pt-muted mb-2" style={{ overflowWrap: "anywhere" }}>{q.context}</div>}
        {q.myEntryId ? (
          <div className="d-flex align-items-center gap-2 flex-wrap">
            <span>{q.myStatus === "SPEAKING" ? "Zadajesz pytanie." : "Zapisano do pytań."}</span>
            {q.myStatus === "WAITING" && (
              <button className="pt-btn pt-btn-sm" disabled={pending || busy} onClick={() => run(`/api/speaker-entries/${q.myEntryId}/withdraw`, undefined, "Zapis został wycofany.")}>Wycofaj</button>
            )}
          </div>
        ) : q.open ? (
          <button className="pt-btn pt-btn-primary pt-btn-wide" disabled={pending || busy} onClick={() => run(`/api/speakerlists/${q.listId}/entries`, { entryType: "REGULAR" }, "Zapis został dodany.")}>+ Zapisz się do pytań</button>
        ) : null}
      </div>
    </section>
  );
}

function SpeakerListView({
  speakerList, pending, onUpdate, hasPriorityRight, isChairperson,
}: {
  speakerList: SpeakerListInfo;
  pending: boolean;
  onUpdate: () => void;
  hasPriorityRight?: boolean;
  isChairperson?: boolean;
}) {
  const [signingUp, setSigningUp] = useState(false);

  // Akcje przewodniczącego (te same endpointy co operator; autoryzacja po fladze).
  const chairAct = async (url: string, method = "POST", body?: object) => {
    const r = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) await notifyFailure(r);
    onUpdate();
  };

  const speaking = speakerList.entries.find((e) => e.status === "SPEAKING");
  const waiting = speakerList.entries.filter((e) => e.status === "WAITING");
  // Wszystkie aktualne zapisy zalogowanego uczestnika (może być w kilku kategoriach)
  const myEntries = speakerList.entries.filter((e) => e.isMe && (e.status === "WAITING" || e.status === "SPEAKING"));
  const myRegular = myEntries.find((e) => e.entryType === "REGULAR");
  const myFormal = myEntries.find((e) => e.entryType === "FORMAL_MOTION");
  const myAdVocem = myEntries.find((e) => e.entryType === "AD_VOCEM");

  async function signUp(entryType: "REGULAR" | "FORMAL_MOTION" | "AD_VOCEM", priority = false) {
    setSigningUp(true);
    const r = await fetch(`/api/speakerlists/${speakerList.id}/entries`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entryType, priority }),
    });
    setSigningUp(false);
    if (!r.ok) { await notifyFailure(r); return; }
    notify.success("Zapis został dodany.");
    onUpdate();
  }

  async function withdraw(entryId: string) {
    if (!(await ask({ title: "Wycofać ten zapis?", confirmLabel: "Wycofaj", danger: true }))) return;
    setSigningUp(true);
    const r = await fetch(`/api/speaker-entries/${entryId}/withdraw`, { method: "POST" });
    setSigningUp(false);
    if (!r.ok) { await notifyFailure(r); return; }
    notify.success("Zapis został wycofany.");
    onUpdate();
  }

  // Skróty listy mówców (działają, gdy zapisy są otwarte i uczestnik nie pisze w polu):
  //  D - zgłoś się do dyskusji, Shift+D - dyskusja z priorytetem, A - ad vocem,
  //  F - wniosek formalny (w obrębie listy mówców). Powtórne naciśnięcie D/A/F wycofuje własny zapis.
  const canSign = !pending && !signingUp && speakerList.selfSignupEnabled;
  useHotkeys([
    { key: "d", enabled: canSign, description: "Dyskusja (zgłoś/wycofaj)", action: () => myRegular ? withdraw(myRegular.id) : signUp("REGULAR") },
    { key: "d", shift: true, enabled: canSign && !myRegular, description: "Dyskusja z priorytetem", action: () => signUp("REGULAR", true) },
    { key: "a", enabled: canSign, description: "Ad vocem (zgłoś/wycofaj)", action: () => myAdVocem ? withdraw(myAdVocem.id) : signUp("AD_VOCEM") },
    { key: "f", shift: true, enabled: canSign, description: "Wniosek formalny na liście mówców (zgłoś/wycofaj)", action: () => myFormal ? withdraw(myFormal.id) : signUp("FORMAL_MOTION") },
  ], [canSign, myRegular?.id, myAdVocem?.id, myFormal?.id]);

  const busy = pending || signingUp;
  return (
    <section className="pt-panel pt-shrink pt-grow-panel">
      <div className="pt-panel-head">
        <h2 className="pt-panel-title">Lista mówców</h2>
        {isChairperson && (
          <button
            className="pt-btn pt-btn-sm"
            onClick={() => chairAct(`/api/speakerlists/${speakerList.id}`, "PATCH", { selfSignupEnabled: !speakerList.selfSignupEnabled })}
            title={speakerList.selfSignupEnabled ? "Zamknij zapisy uczestników" : "Otwórz zapisy uczestników"}
          >
            {speakerList.selfSignupEnabled ? "Zamknij zapisy" : "Otwórz zapisy"}
          </button>
        )}
      </div>
      {speakerList.selfSignupEnabled && (
        <div className="pt-panel-body pt-btn-group pt-signup-btns" style={{ borderBottom: "1px solid var(--color-rule-soft)" }}>
          {!myRegular ? (
            speakerList.allowRegular && (
              <>
                <button className="pt-btn pt-btn-primary pt-btn-wide" disabled={busy} onClick={() => signUp("REGULAR")}>
                  + Zapisz się
                </button>
                {hasPriorityRight && (
                  <button className="pt-btn pt-btn-outline-yes" disabled={busy} onClick={() => signUp("REGULAR", true)} title="Zgłoś się z priorytetem - wskakujesz na początek kolejki">
                    + Priorytet
                  </button>
                )}
              </>
            )
          ) : (
            <button className="pt-btn pt-btn-wide" disabled={busy} onClick={() => withdraw(myRegular.id)}>
              <IconClose size={14} /> Wycofaj zapis
            </button>
          )}
          {!myFormal ? (
            speakerList.allowFormalMotion && (
              <button className="pt-btn pt-btn-outline-warn" disabled={busy} onClick={() => signUp("FORMAL_MOTION")} title="Wniosek formalny - najwyższy priorytet">
                + Wniosek formalny
              </button>
            )
          ) : (
            <button className="pt-btn" disabled={busy} onClick={() => withdraw(myFormal.id)}>
              <IconClose size={14} /> Wycofaj wniosek
            </button>
          )}
          {!myAdVocem ? (
            speakerList.allowAdVocem && (
              <button className="pt-btn pt-btn-outline-danger" disabled={busy} onClick={() => signUp("AD_VOCEM")} title="Ad vocem">
                + Ad vocem
              </button>
            )
          ) : (
            <button className="pt-btn" disabled={busy} onClick={() => withdraw(myAdVocem.id)}>
              <IconClose size={14} /> Wycofaj ad vocem
            </button>
          )}
        </div>
      )}

      {speaking && (
        <div className="pt-speaking">
          <div className="min-w-0">
            <div className="pt-label" style={{ color: "var(--color-no)" }}>Przemawia</div>
            <div className="pt-speaking-name" style={{ fontWeight: speaking.isMe ? 700 : 600 }}>
              {speaking.userName}{speaking.isMe && " (Ty)"}
            </div>
            {isChairperson && (
              <div className="pt-btn-group mt-2">
                <button className="pt-btn pt-btn-sm" onClick={() => chairAct(`/api/speaker-entries/${speaking.id}`, "PATCH", { addSeconds: -30 })}>−30 s</button>
                <button className="pt-btn pt-btn-sm" onClick={() => chairAct(`/api/speaker-entries/${speaking.id}`, "PATCH", { addSeconds: 30 })}>+30 s</button>
                <button className="pt-btn pt-btn-sm pt-btn-primary" onClick={() => chairAct(`/api/speaker-entries/${speaking.id}/end`)}>Zakończ</button>
              </div>
            )}
          </div>
          <ParticipantSpeakerTimer entry={speaking} />
        </div>
      )}

      {waiting.length === 0 && !speaking ? (
        <div className="pt-empty">Brak zgłoszeń.</div>
      ) : waiting.length > 0 && (
        <ol className={`pt-list pt-scroll${isChairperson ? " pt-list-wrap" : ""}`} aria-label="Kolejka mówców">
          {waiting.map((e, idx) => (
            <li key={e.id} className={e.isMe ? "pt-me" : undefined}>
              <span className="pt-num">{idx + 1}.</span>
              <span className="pt-grow pt-truncate">{e.userName}{e.isMe && " (Ty)"}</span>
              {e.entryType === "FORMAL_MOTION" && <span className="pt-badge pt-badge-warn" title="Wniosek formalny">Wniosek formalny</span>}
              {e.entryType === "AD_VOCEM" && <span className="pt-badge pt-badge-no" title="Ad vocem">Ad vocem</span>}
              {isChairperson && (
                <span className="pt-row-actions">
                  <button className="pt-btn pt-btn-sm pt-btn-primary" disabled={!!speaking} onClick={() => chairAct(`/api/speaker-entries/${e.id}/start`)} title="Udziel głosu">
                    Udziel
                  </button>
                  <button className="pt-btn pt-btn-sm pt-btn-outline-danger" onClick={async () => { if (await ask({ title: "Usunąć z listy mówców?", message: `Czy na pewno chcesz usunąć ${e.userName} z listy mówców?`, confirmLabel: "Usuń", danger: true })) chairAct(`/api/speaker-entries/${e.id}`, "DELETE"); }} title="Usuń z listy">
                    Usuń
                  </button>
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

// Timer aktualnie przemawiającego - widok uczestnika (tylko prezentacja).
function ParticipantSpeakerTimer({ entry }: { entry: SpeakerEntry }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(i);
  }, []);

  if (!entry.startedAt) return null;
  const elapsed = Math.floor((now - new Date(entry.startedAt).getTime()) / 1000);
  const limit = entry.timeLimitSec;
  const displaySec = limit != null ? limit - elapsed : elapsed;
  const over = displaySec < 0;

  return (
    <div className="pt-timer">
      <div className={over ? "pt-timer-over" : undefined}>{formatDuration(displaySec)}</div>
      {limit != null && (
        <div className="pt-label" style={{ marginTop: 2 }}>limit: {formatDuration(limit)}</div>
      )}
    </div>
  );
}

function formatDuration(sec: number): string {
  const sign = sec < 0 ? "-" : "";
  const abs = Math.abs(sec);
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const s = abs % 60;
  return `${sign}${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

// Głosowanie typu KWORUM - jeden przycisk "OBECNY"
function QuorumBallot({
  confirmed, onCast, pending,
}: {
  confirmed: boolean;
  onCast: () => void;
  pending: boolean;
}) {
  // Skrót: O lub Enter potwierdza obecność (auto).
  const canConfirm = !pending && !confirmed;
  useHotkeys([
    { key: "o", enabled: canConfirm, action: onCast, description: "Potwierdź obecność (kworum)" },
    { key: "Enter", enabled: canConfirm, action: onCast, description: "Potwierdź obecność (kworum)" },
  ], [canConfirm]);
  return (
    <div className="d-grid gap-2">
      <button
        disabled={pending || confirmed}
        onClick={onCast}
        className={`btn btn-success btn-vote text-uppercase${confirmed ? " btn-mine" : ""}`}
      >
        {confirmed ? <>Obecność potwierdzona <IconCheck size={18} /></> : "Obecny"}
      </button>
      {confirmed && (
        <p className="small text-center text-body-secondary mb-0">
          Twoja obecność została odnotowana. Możesz zaczekać na zakończenie głosowania.
        </p>
      )}
    </div>
  );
}

// Naprawiamy też wyświetlanie czasu w licznikach uczestnika - po przekroczeniu znak "-" włącznie z "00:00:00"

// Karta z wynikami ostatniego zamkniętego głosowania - widoczna gdy nic nie trwa
function LastResultsCard({ vote }: { vote: LastClosedVote }) {
  const myChoiceLabel = vote.type === "QUORUM" && vote.myChoice === "YES" ? "Potwierdziłeś obecność"
    : vote.myChoice === "YES" ? "Zagłosowałeś ZA"
    : vote.myChoice === "NO" ? "Zagłosowałeś PRZECIW"
    : vote.myChoice === "ABSTAIN" ? "Wstrzymałeś się"
    : null;
  return (
    <section className="pt-panel">
      <div className="pt-panel-head">
        <h2 className="pt-panel-title">Wyniki ostatniego głosowania</h2>
        <span className="pt-label">Nr {vote.number ?? "-"} - {vote.visibility === "SECRET" ? "Tajne" : "Jawne"}</span>
      </div>
      <div className="pt-panel-body">
        <h3 style={{ margin: "0 0 12px", fontSize: 16, fontWeight: 600, lineHeight: 1.35 }}>{vote.title}</h3>

        {vote.type === "STANDARD" ? (
          <div className="pt-results">
            <ResultCell label="Za" value={vote.resultYes} color="var(--color-yes)" />
            <ResultCell label="Przeciw" value={vote.resultNo} color="var(--color-no)" />
            <ResultCell label="Wstrz." value={vote.resultAbstain} color="var(--color-abstain)" />
            <ResultCell label="Głosowało" value={vote.resultCastCount} />
          </div>
        ) : vote.type === "QUORUM" ? (
          <div className="pt-result" style={{ textAlign: "center" }}>
            <div className="pt-result-value" style={{ fontSize: 30 }}>{vote.resultCastCount}</div>
            <div className="pt-label">obecnych</div>
          </div>
        ) : vote.type === "PACKAGE" ? (
          <PackageResultsBreakdown options={vote.options} requireAll={vote.requireAllPositions !== false} castCount={vote.resultCastCount} />
        ) : (
          // LIST - per kandydat + "głosujący" + "przeciw wszystkim"
          <ListResultsBreakdown options={vote.options} castCount={vote.resultCastCount} poll={vote.pollMode === true} />
        )}

        {myChoiceLabel && (
          <p className="pt-text-sm" style={{ margin: "14px 0 0", fontWeight: 500, textAlign: "center", color: "var(--color-ink-2)" }}>
            {myChoiceLabel}
          </p>
        )}
      </div>
    </section>
  );
}

function ResultCell({ label, value, color }: { label: string; value: number; color?: string }) {
  return (
    <div className="pt-result">
      <div className="pt-label" style={color ? { color } : undefined}>{label}</div>
      <div className="pt-result-value">{value}</div>
    </div>
  );
}

// Wyniki pakietu u radnego: tabela pozycji z kolumnami Za/Przeciw/Wstrz.
function PackageResultsBreakdown({
  options, requireAll, castCount,
}: { options: { id: string; label: string; positionNumber?: string | null; resultYes?: number; resultNo?: number; resultAbstain?: number }[]; requireAll: boolean; castCount: number }) {
  return (
    <div>
      {requireAll && (
        <div className="pt-text-sm mb-2" style={{ color: "var(--color-ink-2)" }}>
          Głosowało: <strong>{castCount}</strong>
        </div>
      )}
      <div className="pt-table-scroll">
        <table className="pt-table">
          <thead>
            <tr>
              <th>Pozycja</th>
              {!requireAll && <th className="pt-c">Gł.</th>}
              <th className="pt-c" style={{ color: "var(--color-yes)" }}>Za</th>
              <th className="pt-c" style={{ color: "var(--color-no)" }}>Prz.</th>
              <th className="pt-c" style={{ color: "var(--color-abstain)" }}>Ws.</th>
            </tr>
          </thead>
          <tbody>
            {options.map((o, i) => {
              const y = o.resultYes ?? 0, n = o.resultNo ?? 0, a = o.resultAbstain ?? 0;
              return (
                <tr key={o.id}>
                  <td>
                    <span className="num pt-muted" style={{ marginRight: 6 }}>{o.positionNumber ?? i + 1}.</span>{o.label}
                  </td>
                  {!requireAll && <td className="pt-c num">{y + n + a}</td>}
                  <td className="pt-c num" style={{ color: "var(--color-yes)", fontWeight: 600 }}>{y}</td>
                  <td className="pt-c num" style={{ color: "var(--color-no)", fontWeight: 600 }}>{n}</td>
                  <td className="pt-c num" style={{ color: "var(--color-abstain)", fontWeight: 600 }}>{a}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// Wyniki dla głosowania na listę: per kandydat + osoby, które nie wybrały nikogo ("przeciw wszystkim")
function ListResultsBreakdown({
  options, castCount, poll,
}: { options: { id: string; order: number; label: string; resultCount: number }[]; castCount: number; poll?: boolean }) {
  // Na razie pokazujemy tylko wynik per kandydat - "przeciw wszystkim" wymaga osobnego pola w API
  // (jedna osoba może zaznaczyć wielu kandydatów, więc nie da się tego policzyć z tego widoku).
  const sorted = [...options].sort((a, b) => b.resultCount - a.resultCount);
  return (
    <div>
      <table className="pt-table">
        <thead>
          <tr>
            <th>{poll ? "Odpowiedź" : "Kandydat"}</th>
            <th className="pt-r">{poll ? "Wskazań" : "Głosów ZA"}</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((o, i) => (
            <tr key={o.id}>
              <td>
                <span className="num pt-muted" style={{ marginRight: 8 }}>{i + 1}.</span>
                {o.label}
              </td>
              <td className="pt-r num" style={{ fontWeight: 600 }}>{o.resultCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="pt-label" style={{ marginTop: 8, textAlign: "center" }}>
        Głosowało: <span className="num">{castCount}</span>
      </div>
    </div>
  );
}


// ── Bramka PIN: klawiatura cyfrowa; poprawny PIN odblokowuje głosowanie ──
function PinGate({ voteId, onAuthorized }: { voteId: string; onAuthorized: () => void }) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function press(d: string) {
    if (pin.length >= 4) return;
    setError(null);
    setPin((p) => p + d);
  }
  function backspace() { setError(null); setPin((p) => p.slice(0, -1)); }

  function submit(code: string) {
    startTransition(async () => {
      const r = await fetch(`/api/votes/${voteId}/pin-auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: code }),
      });
      if (!r.ok) { setError(await readUserError(r)); setPin(""); return; }
      onAuthorized();
    });
  }

  // auto-submit po 4 cyfrach
  if (pin.length === 4 && !pending && !error) submit(pin);

  return (
    <div className="text-center">
      <p className="small text-body-secondary mb-4">
        Wprowadź 4-cyfrowy PIN wyświetlony na sali, aby odblokować głosowanie.
      </p>
      <div className="d-flex justify-content-center gap-3 mb-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={`pin-cell d-flex align-items-center justify-content-center${pin.length > i ? " bg-body-tertiary" : ""}`}>
            {pin.length > i ? "-" : ""}
          </div>
        ))}
      </div>
      {error && <div className="small text-danger mb-3">{error}</div>}
      <div className="pin-pad">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button key={d} type="button" className="btn btn-outline-secondary" disabled={pending} onClick={() => press(d)}>{d}</button>
        ))}
        <button type="button" className="btn btn-outline-secondary" disabled={pending} onClick={backspace} aria-label="Usuń ostatnią cyfrę"><IconBackspace size={22} /></button>
        <button type="button" className="btn btn-outline-secondary" disabled={pending} onClick={() => press("0")}>0</button>
        <span aria-hidden="true" />
      </div>
    </div>
  );
}

// ── Głosowanie pakietowe: dla każdej pozycji za/przeciw/wstrzym, jeden przycisk wysłania ──
function PackageBallot({
  vote, secret, onCast, onInvalid, pending,
}: {
  vote: ActiveVote;
  secret: boolean;
  onCast: (choices: { optionId: string; choice: VoteChoice }[]) => void;
  onInvalid: () => void;
  pending: boolean;
}) {
  const initial: Record<string, VoteChoice> = {};
  for (const c of vote.myPackageChoices ?? []) initial[c.optionId] = c.choice;
  const [choices, setChoices] = useState<Record<string, VoteChoice>>(initial);

  const set = (optionId: string, choice: VoteChoice) =>
    setChoices((p) => {
      // Ponowny klik w już wybraną opcję ODZNACZA ją (gdy ktoś niechcący kliknął lub nie głosuje w tej pozycji).
      if (p[optionId] === choice) {
        const next = { ...p };
        delete next[optionId];
        return next;
      }
      return { ...p, [optionId]: choice };
    });

  const requireAll = vote.requireAllPositions !== false;
  const answered = Object.keys(choices).length;
  const canSend = requireAll ? answered === vote.options.length : answered > 0;

  // Nawigacja klawiaturą: aktywna pozycja (strzałki góra/dół), Z/P/W ustawia głos aktywnej pozycji
  // i przechodzi do następnej; Enter wysyła cały pakiet.
  const [activeIdx, setActiveIdx] = useState(0);
  const setChoiceAndAdvance = (choice: VoteChoice) => {
    const o = vote.options[activeIdx];
    if (!o) return;
    set(o.id, choice);
    if (activeIdx < vote.options.length - 1) setActiveIdx((i) => i + 1);
  };
  useHotkeys([
    { key: "ArrowDown", enabled: !pending, action: () => setActiveIdx((i) => Math.min(vote.options.length - 1, i + 1)), description: "Następna pozycja" },
    { key: "ArrowUp", enabled: !pending, action: () => setActiveIdx((i) => Math.max(0, i - 1)), description: "Poprzednia pozycja" },
    { key: "z", enabled: !pending, action: () => setChoiceAndAdvance("YES"), description: "Aktywna pozycja: Za" },
    { key: "p", enabled: !pending, action: () => setChoiceAndAdvance("NO"), description: "Aktywna pozycja: Przeciw" },
    { key: "w", enabled: !pending, action: () => setChoiceAndAdvance("ABSTAIN"), description: "Aktywna pozycja: Wstrzymuję się" },
    { key: "o", enabled: !pending && canSend, action: () => onCast(Object.entries(choices).map(([optionId, choice]) => ({ optionId, choice }))), description: "Zatwierdź i wyślij pakiet" },
    { key: "Enter", enabled: !pending && canSend, action: () => onCast(Object.entries(choices).map(([optionId, choice]) => ({ optionId, choice }))), description: "Wyślij pakiet" },
  ], [pending, canSend, activeIdx, JSON.stringify(choices), vote.options.map((o) => o.id).join(",")]);

  const CHOICE_META: { key: VoteChoice; label: string; cls: string }[] = [
    { key: "YES", label: "Za", cls: "btn-outline-success" },
    { key: "NO", label: "Przeciw", cls: "btn-outline-danger" },
    { key: "ABSTAIN", label: "Wstrzymuję się", cls: "btn-outline-warning" },
  ];

  return (
    <div>
      <div className="vstack gap-3">
        {vote.options.map((o, idx) => (
          <div key={o.id} className={`pb-3${idx < vote.options.length - 1 ? " border-bottom" : ""}${idx === activeIdx ? " ballot-item-active" : ""}`}>
            <div className="fw-semibold mb-2">
              {o.positionNumber ? `${o.positionNumber}. ` : `${idx + 1}. `}{o.label}
            </div>
            {o.description && <div className="small text-body-secondary mb-2">{o.description}</div>}
            <div className="row g-2" role="radiogroup" aria-label={`Głos: pozycja ${o.positionNumber ?? idx + 1}`}>
              {CHOICE_META.map((m) => {
                const active = choices[o.id] === m.key;
                const inputId = `pkg-${o.id}-${m.key}`;
                return (
                  <div key={m.key} className="col-4">
                    {/* Ponowny klik w zaznaczoną pozycję odznacza ją - obsługa w onClick, nie onChange. */}
                    <input type="radio" className="btn-check" id={inputId} name={`pkg-${o.id}`} checked={active} disabled={pending} onChange={() => {}} onClick={() => set(o.id, m.key)} />
                    <label className={`btn ${m.cls} btn-pkg w-100 h-100 d-flex align-items-center justify-content-center`} htmlFor={inputId}>{m.label}</label>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <button
        className={`btn ${canSend ? "btn-dark" : "btn-secondary"} btn-vote w-100 mt-4`}
        disabled={pending || !canSend}
        onClick={() => onCast(Object.entries(choices).map(([optionId, choice]) => ({ optionId, choice })))}
      >
        {pending ? "Wysyłam…" : vote.alreadyVoted ? "Aktualizuj głosy" : "Zatwierdź i wyślij głosy"}
      </button>
      {!canSend && requireAll && (
        <p className="small text-center text-body-secondary mt-2 mb-0">
          Oddaj głos na wszystkie pozycje ({answered}/{vote.options.length}).
        </p>
      )}
      {secret && (
        <button type="button" className="btn btn-outline-dark btn-sm w-100 mt-2" disabled={pending} onClick={onInvalid}>
          Obecny
        </button>
      )}
    </div>
  );
}

// Zapisy do dyskusji w wybranych punktach porządku (także nierozpoczętych),
// dla których operator włączył „Zapisy uczestników".
function SignupLists({ meetingId }: { meetingId: string }) {
  const [lists, setLists] = useState<{
    listId: string; agendaNumber: string; agendaTitle: string; agendaStatus: string;
    allowRegular: boolean; mySignedUp: boolean; waitingCount: number;
    canPriority?: boolean; myPriority?: boolean;
  }[]>([]);
  const [pending, startTransition] = useTransition();

  const load = () => {
    fetch(`/api/meetings/${meetingId}/signup-lists`, { cache: "no-store" })
      .then((r) => r.ok ? r.json() : { lists: [] })
      .then((d) => setLists(d.lists ?? []))
      .catch(() => {});
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meetingId]);

  if (lists.length === 0) return null;

  function toggle(listId: string, signedUp: boolean, priority = false) {
    startTransition(async () => {
      if (signedUp) {
        // wypisanie: znajdź swój wpis i wycofaj
        const r = await fetch(`/api/speakerlists/${listId}/entries?mine=1`, { method: "DELETE" });
        if (!r.ok) await notifyFailure(r);
        else notify.success("Zapis został usunięty.");
      } else {
        const r = await fetch(`/api/speakerlists/${listId}/entries`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entryType: "REGULAR", priority }),
        });
        if (!r.ok) await notifyFailure(r);
        else notify.success(priority ? "Zapis z priorytetem został dodany." : "Zapis został dodany.");
      }
      load();
    });
  }

  return (
    <section className="pt-panel pt-shrink">
      <div className="pt-panel-head">
        <h2 className="pt-panel-title">Zapisy do dyskusji</h2>
      </div>
      <ul className="pt-list pt-list-wrap pt-scroll" aria-label="Punkty z zapisami do dyskusji">
        {lists.map((l) => (
          <li key={l.listId}>
            <div className="pt-grow">
              <div style={{ fontWeight: 500 }}>{l.agendaNumber ? `${l.agendaNumber}. ` : ""}{l.agendaTitle}</div>
              <div className="pt-label">
                punkt zaplanowany - zapisanych: {l.waitingCount}
                {l.mySignedUp && l.myPriority ? " - Twój zapis: z priorytetem" : ""}
              </div>
            </div>
            <span className="pt-btn-group" style={{ flexShrink: 0 }}>
              {!l.mySignedUp && l.canPriority && (
                <button
                  className="pt-btn pt-btn-sm pt-btn-outline-yes"
                  disabled={pending || !l.allowRegular}
                  onClick={() => toggle(l.listId, false, true)}
                  title="Zapis z priorytetem - na początek kolejki tego punktu"
                >
                  Z priorytetem
                </button>
              )}
              <button
                className={`pt-btn pt-btn-sm${l.mySignedUp ? "" : " pt-btn-primary"}`}
                disabled={pending || !l.allowRegular}
                onClick={() => toggle(l.listId, l.mySignedUp)}
              >
                {l.mySignedUp ? "Wypisz się" : "Zapisz się"}
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Zawsze dostępny przycisk zgłoszenia wniosku formalnego (osobna kolejka posiedzenia).
function FormalMotionButton({ meetingId }: { meetingId: string }) {
  const [pending, startTransition] = useTransition();
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function submit() {
    setError(null);
    startTransition(async () => {
      const r = await fetch(`/api/meetings/${meetingId}/formal-motions/submit`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
      });
      if (!r.ok) { setError(await readUserError(r)); return; }
      setSubmitted(true);
    });
  }

  // Skrót: F - zgłoś wniosek formalny (duży osobny przycisk, przekazywany prowadzącemu).
  // Rozróżnienie: F = ten duży czerwony przycisk; Shift+F = wniosek formalny na liście mówców.
  useHotkeys([
    { key: "f", enabled: !pending && !submitted, action: submit, description: "Zgłoś wniosek formalny (do prowadzącego)" },
  ], [pending, submitted]);

  return (
    <section className="pt-panel">
      <div className="pt-panel-body">
        {submitted ? (
          <div className="pt-text-sm" style={{ color: "var(--color-yes)", fontWeight: 500 }}>
            Zgłoszenie wniosku formalnego zostało przekazane prowadzącemu.
          </div>
        ) : (
          <>
            <button
              className="pt-btn pt-btn-lg pt-btn-block pt-btn-danger"
              disabled={pending}
              onClick={submit}
            >
              {pending ? "Zgłaszam…" : "Zgłoś wniosek formalny"}
            </button>
            {error && <div className="pt-text-sm mt-2" style={{ color: "var(--color-no)" }}>{error}</div>}
          </>
        )}
      </div>
    </section>
  );
}

// Samodzielne potwierdzenie obecności w trakcie sprawdzenia (migawki).
// Gdy operator wyłączył samodzielne potwierdzanie, pokazujemy tylko status (bez przycisku).
function AttendanceConfirm({
  meetingId, userId, selfEnabled, myPresent, onUpdate,
}: {
  meetingId: string;
  userId: string;
  selfEnabled: boolean;
  myPresent: boolean;
  onUpdate: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const pushToast = useContext(ToastCtx);

  function confirm() {
    startTransition(async () => {
      const r = await fetch(`/api/meetings/${meetingId}/attendance-check/mark`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, present: true }),
      });
      if (!r.ok) { await notifyFailure(r); return; }
      pushToast({ title: "Potwierdzono obecność", tone: "yes" });
      onUpdate();
    });
  }

  const canConfirmAtt = !pending && !myPresent && selfEnabled;
  useHotkeys([
    { key: "o", enabled: canConfirmAtt, action: confirm, description: "Potwierdź obecność" },
    { key: "Enter", enabled: canConfirmAtt, action: confirm, description: "Potwierdź obecność" },
  ], [canConfirmAtt]);

  return (
    <section className="pt-panel pt-panel-alert">
      <div className="pt-panel-head">
        <h2 className="pt-panel-title">Sprawdzenie obecności</h2>
      </div>
      <div className="pt-panel-body">
        {myPresent ? (
          <div className="pt-text-sm" style={{ color: "var(--color-yes)", fontWeight: 500 }}>Twoja obecność została potwierdzona.</div>
        ) : selfEnabled ? (
          <>
            <p className="pt-text-sm" style={{ margin: "0 0 12px" }}>Trwa sprawdzenie obecności. Potwierdź swoją obecność.</p>
            <button className="pt-btn pt-btn-lg pt-btn-block pt-btn-primary" disabled={pending} onClick={confirm}>
              {pending ? "Potwierdzam…" : "Potwierdzam obecność"}
            </button>
          </>
        ) : (
          <p className="pt-text-sm pt-muted" style={{ margin: 0 }}>Trwa sprawdzenie obecności - obecność odnotowuje prowadzący.</p>
        )}
      </div>
    </section>
  );
}

// Nakładka głosowań działająca PONAD wyborem posiedzenia:
// pokazuje wszystkie otwarte głosowania radnego ze wszystkich posiedzeń.
// Naraz jedno do oddania; po oddaniu przechodzi do kolejnego (także z innego posiedzenia).
function ActiveVotesOverlay({ showMeetingNames }: { showMeetingNames: boolean }) {
  const [items, setItems] = useState<{ meetingId: string; meetingName: string; meetingNumber: string; vote: ActiveVote }[]>([]);
  const [minimized, setMinimized] = useState(false);
  useEffect(() => {
    const open = () => setMinimized(false);
    window.addEventListener(OPEN_VOTE_EVENT, open);
    return () => window.removeEventListener(OPEN_VOTE_EVENT, open);
  }, []);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    const load = () => {
      fetch("/api/me/active-votes", { cache: "no-store" })
        .then((r) => r.ok ? r.json() : { votes: [] })
        .then((d) => { if (!stop) setItems(d.votes ?? []); })
        .catch(() => {});
    };
    load();
    const t = setInterval(load, 2000);
    return () => { stop = true; clearInterval(t); };
  }, []);

  const refresh = () => {
    fetch("/api/me/active-votes", { cache: "no-store" })
      .then((r) => r.ok ? r.json() : { votes: [] })
      .then((d) => setItems(d.votes ?? []))
      .catch(() => {});
  };

  // Które głosowania wymagają widoku nakładki:
  // - nieoddane zawsze;
  // - oddane, ale gdy "pierwszy głos ważny" WYŁĄCZONE (voteIsFinal === false) - zostają,
  //   żeby radny mógł zmienić głos aż do zamknięcia (VoteBallot pokazuje komunikat + możliwość zmiany).
  // Gdy głos finalny (voteIsFinal === true) - znika z nakładki (oddany głos widać w panelu).
  const overlayVotes = items.filter((it) => !it.vote.alreadyVoted || it.vote.voteIsFinal === false);
  if (overlayVotes.length === 0) return null;

  // Nazwa posiedzenia tylko przy kartach z różnych posiedzeń (kilka komisji jednego posiedzenia - bez niej).
  const multi = showMeetingNames || new Set(items.map((i) => i.meetingId)).size > 1;
  const notYet = overlayVotes.filter((it) => !it.vote.alreadyVoted);

  // Wybrane głosowanie: z ręcznego wyboru (jeśli nadal aktywne) albo pierwsze nieoddane.
  const current = overlayVotes.find((it) => it.vote.id === selectedId)
    ?? notYet[0] ?? overlayVotes[0];
  const remainingToCast = notYet.length;

  // Zminimalizowane: pasek na dole ekranu z możliwością przywrócenia.
  if (minimized) {
    return (
      <button
        type="button"
        style={{ position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 100, width: "100%", minHeight: 64, border: 0, textAlign: "left", background: "#B91C1C", color: "#fff", padding: "10px 16px", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, boxShadow: "0 -4px 16px rgba(0,0,0,0.2)" }}
        onClick={() => setMinimized(false)}
      >
        <span style={{ fontSize: 15, fontWeight: 600 }}>
          Trwa głosowanie{overlayVotes.length > 1 ? ` (${overlayVotes.length})` : ""}
          {remainingToCast > 0 ? ` - do oddania: ${remainingToCast}` : " - oddano"}
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", minHeight: 44, padding: "0 16px", borderRadius: 8, fontSize: 15, fontWeight: 600, background: "#fff", color: "#B91C1C", flexShrink: 0 }}>Otwórz głosowanie</span>
      </button>
    );
  }

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 100, background: "var(--pt-page-bg, var(--color-paper))", overflowY: "auto", padding: "20px 16px" }}>
      <div className="max-w-[720px] mx-auto">
        <div className="flex items-center justify-between mb-2">
          <div className="eyebrow" style={{ color: "var(--color-seal)", fontSize: 12 }}>
            {current.vote.alreadyVoted ? "Trwa głosowanie - możesz zmienić głos" : "Trwa głosowanie - oddaj głos"}
            {remainingToCast > 1 ? ` (do oddania: ${remainingToCast})` : ""}
          </div>
          <button className="btn" style={{ padding: "4px 12px", fontSize: 12, display: "inline-flex", alignItems: "center", gap: 4 }} onClick={() => setMinimized(true)} title="Zwiń - wrócisz do panelu, głosowanie zostaje dostępne na pasku">
            Zwiń <IconChevronDown size={12} />
          </button>
        </div>

        {/* Przełącznik między trwającymi głosowaniami (gdy jest ich kilka naraz) */}
        {overlayVotes.length > 1 && (
          <div className="flex flex-wrap gap-1 mb-3">
            {overlayVotes.map((it) => {
              const isCur = it.vote.id === current.vote.id;
              return (
                <button
                  key={it.vote.id}
                  className="pill"
                  aria-pressed={isCur}
                  style={{ padding: "8px 14px", fontSize: 14, minHeight: 40, cursor: "pointer",
                    background: isCur ? "var(--color-ink)" : undefined, color: isCur ? "var(--color-paper)" : undefined, borderColor: isCur ? "var(--color-ink)" : undefined }}
                  onClick={() => setSelectedId(it.vote.id)}
                >
                  {multi && !it.vote.scopeLabel ? `nr ${it.meetingNumber}: ` : ""}
                  {(() => { const t = it.vote.scopeLabel ?? it.vote.title; return t.length > 28 ? t.slice(0, 28) + "…" : t; })()}
                  {it.vote.alreadyVoted ? <> <IconCheck size={12} /></> : ""}
                </button>
              );
            })}
          </div>
        )}

        {multi && (
          <div className="mb-3" style={{ fontSize: 14, fontWeight: 600 }}>
            Posiedzenie nr {current.meetingNumber} - {current.meetingName}
          </div>
        )}
        <VoteBallot key={current.vote.id} vote={current.vote} onCast={refresh} />
      </div>
    </div>
  );
}

function ChairDeskPanel({ meetingId, canManage }: { meetingId: string; canManage: boolean }) {
  return (
    <div className="pt-chair-desk">
      <ChairDesk meetingId={meetingId} canManage={canManage} />
    </div>
  );
}

// Etykieta oddanego głosu radnego (do komunikatu przy głosowaniu jawnym niefinalnym).
function myVoteLabel(v: ActiveVote): string | null {
  if (v.type === "STANDARD" || v.type === "QUORUM") {
    return v.myChoice === "YES" ? "ZA" : v.myChoice === "NO" ? "PRZECIW" : v.myChoice === "ABSTAIN" ? "WSTRZYMUJĘ SIĘ" : null;
  }
  if (v.type === "LIST") {
    const labels = v.options.filter((o) => v.mySelectedOptionIds.includes(o.id)).map((o) => o.label);
    return labels.length ? labels.join(", ") : "brak wskazań";
  }
  return null; // pakiet - zbyt złożone na jedną etykietę; VoteBallot pokazuje szczegóły
}

// Kolejka wniosków formalnych - widoczna dla WSZYSTKICH radnych. Przewodniczący steruje
// (udziel głosu / zakończ / ±30s / limit przed udzieleniem) - te same przyciski co ma operator.
function FormalMotionsQueue({ formalMotions, isChairperson, pending, onUpdate }: {
  formalMotions: FormalMotionsInfo;
  isChairperson: boolean;
  pending: boolean;
  onUpdate: () => void;
}) {
  const speaking = formalMotions.entries.find((e) => e.status === "SPEAKING") ?? null;
  const waiting = formalMotions.entries.filter((e) => e.status === "WAITING");

  const act = async (url: string, method = "POST", body?: object) => {
    const r = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) await notifyFailure(r);
    onUpdate();
  };

  return (
    <section className="pt-panel pt-panel-warn pt-shrink">
      <div className="pt-panel-head">
        <h2 className="pt-panel-title">Wnioski formalne</h2>
      </div>

      {speaking && (
        <div className="pt-speaking pt-speaking-warn">
          <div className="min-w-0">
            <div className="pt-label" style={{ color: "var(--color-abstain)" }}>Trwa wniosek</div>
            <div className="pt-speaking-name">{speaking.userName}{speaking.groupShort ? ` (${speaking.groupShort})` : ""}</div>
            {isChairperson && (
              <div className="pt-btn-group mt-2">
                <button className="pt-btn pt-btn-sm" onClick={() => act(`/api/speaker-entries/${speaking.id}`, "PATCH", { addSeconds: -30 })}>−30 s</button>
                <button className="pt-btn pt-btn-sm" onClick={() => act(`/api/speaker-entries/${speaking.id}`, "PATCH", { addSeconds: 30 })}>+30 s</button>
                <button className="pt-btn pt-btn-sm pt-btn-primary" onClick={() => act(`/api/speaker-entries/${speaking.id}/end`)}>Zakończ</button>
              </div>
            )}
          </div>
          <ParticipantSpeakerTimer entry={{ ...speaking, entryType: "FORMAL_MOTION", userName: speaking.userName } as unknown as SpeakerEntry} />
        </div>
      )}

      {waiting.length === 0 && !speaking ? (
        <div className="pt-empty">Brak wniosków.</div>
      ) : waiting.length > 0 && (
        <ol className="pt-list pt-list-wrap pt-scroll" aria-label="Kolejka wniosków formalnych">
          {waiting.map((e, idx) => (
            <li key={e.id} className={e.isMe ? "pt-me" : undefined}>
              <span className="pt-num">{idx + 1}.</span>
              <span className="pt-grow pt-truncate">{e.userName}{e.isMe && " (Ty)"}{e.groupShort ? ` (${e.groupShort})` : ""}</span>
              {(isChairperson || e.isMe) && (
                <span className="pt-row-actions">
                  {isChairperson && (
                    <>
                      <input
                        type="text"
                        inputMode="numeric"
                        className="pt-input"
                        defaultValue={e.timeLimitSec ? String(e.timeLimitSec) : ""}
                        placeholder="s"
                        aria-label="Limit (sekundy) przed udzieleniem głosu"
                        title="Limit (sekundy) przed udzieleniem głosu"
                        onBlur={(ev) => {
                          const s = parseInt(ev.target.value, 10);
                          const sec = Number.isFinite(s) && s > 0 ? s : null;
                          if (sec !== (e.timeLimitSec ?? null)) act(`/api/speaker-entries/${e.id}`, "PATCH", { timeLimitSec: sec });
                        }}
                        onKeyDown={(ev) => { if (ev.key === "Enter") (ev.target as HTMLInputElement).blur(); }}
                      />
                      <button className="pt-btn pt-btn-sm pt-btn-primary" disabled={!!speaking} onClick={() => act(`/api/speaker-entries/${e.id}/start`)} title="Udziel głosu">
                        Udziel
                      </button>
                    </>
                  )}
                  {/* Radny może wycofać SWÓJ wniosek formalny z kolejki. */}
                  {e.isMe && (
                    <button
                      className="pt-btn pt-btn-sm pt-btn-outline-danger"
                      onClick={async () => { if (await ask({ title: "Wycofać swój wniosek formalny?", confirmLabel: "Wycofaj wniosek", danger: true })) act(`/api/speaker-entries/${e.id}`, "DELETE"); }}
                      title="Wycofaj swój wniosek"
                    >
                      <IconClose size={14} /> Wycofaj
                    </button>
                  )}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
