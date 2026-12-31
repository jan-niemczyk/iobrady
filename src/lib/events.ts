/**
 * Lekki event bus dla SSE.
 *
 * Operator wykonuje akcję → API route woła `publishToMeeting(meetingId, event)`.
 * Uczestnicy są zasubskrybowani na `/api/meetings/[id]/stream` (SSE), gdzie
 * trzymamy aktywne ReadableStreams; bus broadcastuje do nich event.
 *
 * Stan przechowywany jest w pamięci procesu - dla pojedynczego deploya wystarcza.
 * Dla wielu instancji aplikacji należy podpiąć Redis Pub/Sub w `publishToMeeting`.
 */

import { invalidateDisplayCache } from "@/lib/displayCache";

type Listener = (data: BroadcastEvent) => void;

export type BroadcastEvent =
  | { type: "meeting.updated" }
  | { type: "agenda.changed" }
  | { type: "attendance.updated" }
  | { type: "vote.opened"; voteId: string }
  | { type: "vote.closed"; voteId: string }
  | { type: "vote.cancelled"; voteId: string }
  | { type: "vote.result_published"; voteId: string }
  | { type: "vote.cast"; voteId: string; userId?: string } // przyjęty głos: obsługa (łączone) i sama osoba (userId, nie jest wysyłane)
  | { type: "vote.autoclose"; voteId: string } // odliczanie automatycznego zamknięcia (operator, prowadzący)
  | { type: "vote.booth"; voteId: string } // tryb kotarkowy: zmiana udostępnienia karty
  | { type: "message.published"; messageId: string }
  | { type: "message.changed" }
  | { type: "display.changed" }
  | { type: "speakerlist.updated" };

// Trzymamy listenery per meeting w globalu, żeby przeżyć HMR w dev.
const g = globalThis as unknown as { __esog_bus?: Map<string, Set<Listener>> };
if (!g.__esog_bus) g.__esog_bus = new Map();
const bus = g.__esog_bus;

export function subscribeMeeting(meetingId: string, listener: Listener): () => void {
  let set = bus.get(meetingId);
  if (!set) {
    set = new Set();
    bus.set(meetingId, set);
  }
  set.add(listener);
  return () => {
    set!.delete(listener);
    if (set!.size === 0) bus.delete(meetingId);
  };
}

export function publishToMeeting(meetingId: string, event: BroadcastEvent): void {
  invalidateDisplayCache(meetingId);
  const set = bus.get(meetingId);
  if (!set) return;
  for (const fn of set) {
    try { fn(event); } catch { /* ignore */ }
  }
}

// Napływające głosy: jedno zdarzenie od razu, kolejne z tego samego okna łączone w jedno na jego
// końcu. Każdy panel po zdarzeniu pobiera stan, więc przy 300 osobach głos po głosie dawałby
// dziesiątki tysięcy odświeżeń; tak liczniki zmieniają się najpóźniej po CAST_WINDOW_MS.
const CAST_WINDOW_MS = 500;
const gc = globalThis as unknown as { __esog_cast?: Map<string, { timer: ReturnType<typeof setTimeout>; pending: BroadcastEvent | null }> };
if (!gc.__esog_cast) gc.__esog_cast = new Map();
const castWindows = gc.__esog_cast;

export function publishCastToMeeting(meetingId: string, event: BroadcastEvent): void {
  const key = `${meetingId}:${event.type}:${"voteId" in event ? event.voteId : ""}`;
  const open = castWindows.get(key);
  if (open) { open.pending = event; return; }
  publishToMeeting(meetingId, event);
  const tick = () => {
    const w = castWindows.get(key);
    if (w?.pending) { const e = w.pending; w.pending = null; publishToMeeting(meetingId, e); w.timer = setTimeout(tick, CAST_WINDOW_MS); }
    else castWindows.delete(key);
  };
  castWindows.set(key, { timer: setTimeout(tick, CAST_WINDOW_MS), pending: null });
}

// ─── Rejestr obecności online (kto ma aktywne połączenie SSE) ─────────────────
// Klucz: meetingId -> (userId -> ostatni heartbeat ms). Uczestnika uznajemy za
// online, jeśli jego ostatni heartbeat jest młodszy niż PRESENCE_TTL.
const gp = globalThis as unknown as { __esog_presence?: Map<string, Map<string, number>> };
if (!gp.__esog_presence) gp.__esog_presence = new Map();
const presence = gp.__esog_presence;
const PRESENCE_TTL = 12_000; // 12 s bez heartbeatu = offline

// Ostatnie połączenie osoby (bez czyszczenia) - czas rozłączenia dla automatycznego zastępstwa.
const gl = globalThis as unknown as { __esog_last_seen?: Map<string, number> };
if (!gl.__esog_last_seen) gl.__esog_last_seen = new Map();
const lastSeen = gl.__esog_last_seen;

/** Ostatni sygnał połączenia (ms) albo null, gdy od startu serwera osoby nie było. */
export function lastSeenAt(userId: string): number | null {
  return lastSeen.get(userId) ?? null;
}

export function markOnline(meetingId: string, userId: string): void {
  lastSeen.set(userId, Date.now());
  let m = presence.get(meetingId);
  if (!m) { m = new Map(); presence.set(meetingId, m); }
  m.set(userId, Date.now());
}

export function markOffline(meetingId: string, userId: string): void {
  const m = presence.get(meetingId);
  if (m) m.delete(userId);
}

export function getOnlineUserIds(meetingId: string): string[] {
  const m = presence.get(meetingId);
  if (!m) return [];
  const now = Date.now();
  const ids: string[] = [];
  for (const [userId, ts] of m) {
    if (now - ts < PRESENCE_TTL) ids.push(userId);
    else m.delete(userId);
  }
  return ids;
}

// ─── Globalny rejestr online (od zalogowania, niezależny od posiedzenia) ──────
const gg = globalThis as unknown as { __esog_presence_global?: Map<string, number> };
if (!gg.__esog_presence_global) gg.__esog_presence_global = new Map();
const globalPresence = gg.__esog_presence_global;

export function markOnlineGlobal(userId: string): void {
  lastSeen.set(userId, Date.now());
  globalPresence.set(userId, Date.now());
}

export function getOnlineGlobalIds(): string[] {
  const now = Date.now();
  const ids: string[] = [];
  for (const [userId, ts] of globalPresence) {
    if (now - ts < PRESENCE_TTL) ids.push(userId);
    else globalPresence.delete(userId);
  }
  return ids;
}
