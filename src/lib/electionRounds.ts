/**
 * Pomocnik wyborów w turach (rozdz. 15). Czyste obliczenia, bez bazy - wspólne dla API i panelu.
 *
 * W każdej zamkniętej turze kandydaci z liczbą głosów co najmniej równą progowi (albo, przy
 * większości zwykłej, z jakimkolwiek poparciem) obsadzają pozostałe miejsca w kolejności liczby
 * głosów. Równa liczba głosów na granicy miejsc daje dogrywkę między kandydatami z remisem.
 * Wynik to wyłącznie propozycja: kolejną turę przygotowuje i otwiera prowadzący.
 */

export type AdvanceRule = "ALL" | "DROP_LAST" | "TOP";

export interface RoundInput {
  voteId: string;
  number: number | null;
  status: string;
  roundKind: string | null;
  /** Próg liczby głosów; null - bez progu (najwięcej głosów). */
  threshold: number | null;
  options: { label: string; yes: number }[];
}

export interface RoundOutcome {
  voteId: string;
  number: number | null;
  runoff: boolean;
  threshold: number | null;
  elected: string[];
  /** Remis na granicy miejsc: kandydaci do dogrywki i liczba miejsc między nimi. */
  tie: { candidates: string[]; seats: number } | null;
}

export interface Proposal {
  /** ROUND - kolejna tura; RUNOFF - dogrywka; DONE - miejsca obsadzone; WAIT - tura w toku lub przygotowana; NONE - brak kandydatów. */
  kind: "ROUND" | "RUNOFF" | "DONE" | "WAIT" | "NONE";
  candidates: string[];
  eliminated: string[];
  maxSelections: number;
  note: string | null;
}

export interface ElectionState {
  seats: number;
  elected: string[];
  remainingSeats: number;
  rounds: RoundOutcome[];
  proposal: Proposal;
}

const byYes = (a: { yes: number; label: string }, b: { yes: number; label: string }) => b.yes - a.yes || a.label.localeCompare(b.label, "pl");

export function electionState(cfg: { seats: number; advanceRule: AdvanceRule; advanceTop: number | null; withdrawn: string[] }, rounds: RoundInput[]): ElectionState {
  const seats = Math.max(1, cfg.seats);
  const elected: string[] = [];
  const outcomes: RoundOutcome[] = [];
  const withdrawn = new Set(cfg.withdrawn);
  let lastClosed: { input: RoundInput; outcome: RoundOutcome } | null = null;
  let pendingRound = false;

  for (const r of rounds) {
    if (r.status === "CANCELLED") continue;
    if (r.status !== "CLOSED") { pendingRound = true; continue; }
    const remaining = seats - elected.length;
    const sorted = r.options.filter((o) => !elected.includes(o.label)).sort(byYes);
    const qualified = sorted.filter((o) => (r.threshold == null ? o.yes > 0 : o.yes >= r.threshold));
    const out: RoundOutcome = { voteId: r.voteId, number: r.number, runoff: r.roundKind === "RUNOFF", threshold: r.threshold, elected: [], tie: null };
    if (remaining > 0) {
      if (qualified.length <= remaining) {
        out.elected = qualified.map((o) => o.label);
      } else if (qualified[remaining].yes < qualified[remaining - 1].yes) {
        // Pierwszy poza miejscami ma mniej głosów - granica jest jednoznaczna.
        out.elected = qualified.slice(0, remaining).map((o) => o.label);
      } else {
        const boundary = qualified[remaining - 1].yes;
        const above = qualified.filter((o) => o.yes > boundary);
        const tied = qualified.filter((o) => o.yes === boundary);
        out.elected = above.map((o) => o.label);
        out.tie = { candidates: tied.map((o) => o.label), seats: remaining - above.length };
      }
    }
    elected.push(...out.elected);
    outcomes.push(out);
    lastClosed = { input: r, outcome: out };
    pendingRound = false;
  }

  const remainingSeats = Math.max(0, seats - elected.length);
  const proposal = ((): Proposal => {
    const empty = { candidates: [], eliminated: [], maxSelections: 0 };
    if (remainingSeats === 0) return { kind: "DONE", ...empty, note: null };
    if (pendingRound || !lastClosed) return { kind: "WAIT", ...empty, note: null };
    const { input, outcome } = lastClosed;
    if (outcome.tie) {
      const c = outcome.tie.candidates.filter((l) => !withdrawn.has(l));
      if (c.length === 0) return { kind: "NONE", ...empty, note: "Wszystkie kandydatury z remisu wycofano." };
      if (c.length <= outcome.tie.seats) return { kind: "ROUND", candidates: c, eliminated: [], maxSelections: c.length, note: "Po wycofaniu kandydatur remis ustał." };
      return { kind: "RUNOFF", candidates: c, eliminated: [], maxSelections: outcome.tie.seats, note: null };
    }
    const pool = input.options.filter((o) => !elected.includes(o.label) && !withdrawn.has(o.label)).sort(byYes);
    if (pool.length === 0) return { kind: "NONE", ...empty, note: null };
    let keep = pool;
    let note: string | null = null;
    if (cfg.advanceRule === "DROP_LAST" && pool.length > 1) {
      const min = pool[pool.length - 1].yes;
      const rest = pool.filter((o) => o.yes > min);
      if (rest.length >= remainingSeats && rest.length > 0) keep = rest;
      else note = "Remis na ostatnim miejscu - bez eliminacji.";
    } else if (cfg.advanceRule === "TOP") {
      const k = Math.max(remainingSeats, cfg.advanceTop ?? remainingSeats * 2);
      if (pool.length > k) {
        const boundary = pool[k - 1].yes;
        keep = pool.filter((o) => o.yes >= boundary);
        if (keep.length > k) note = "Remis na granicy - przechodzą wszyscy z równą liczbą głosów.";
      }
    }
    const eliminated = pool.filter((o) => !keep.includes(o)).map((o) => o.label);
    return { kind: "ROUND", candidates: keep.map((o) => o.label), eliminated, maxSelections: Math.min(remainingSeats, keep.length), note };
  })();

  return { seats, elected, remainingSeats, rounds: outcomes, proposal };
}
