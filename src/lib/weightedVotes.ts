import { z } from "zod";

/**
 * Wagi głosów (rozdz. 24, moduł „Głosy ważone”) i głosowanie odmienne z każdej akcji
 * (art. 411³ KSH, opcja „Głosowanie odmienne z każdej akcji”). Bez zależności serwerowych.
 *
 *  - Waga należy do członkostwa w organie (OrgUnitMember.voteWeight) i do miejsca na posiedzeniu
 *    (MeetingParticipant.voteWeight); zastępca i upoważniony głosują wagą miejsca.
 *  - Głosowanie ważone włącza się świadomie dla danego głosowania; dotyczy wyłącznie głosowania
 *    za/przeciw/wstrzymuję się (jawnego i tajnego).
 *  - Podstawa kworum i podstawa większości ustawiane osobno: suma wag albo liczba osób.
 *  - Przy otwarciu wagi trafiają do migawki składu (VoteRoster.weight), przy zamknięciu sumy do
 *    Vote.resultWeights - późniejsza zmiana wag nie zmienia wyniku historycznego.
 */

export const MAX_WEIGHT = 1_000_000_000;

export const weightSchema = z.number().int().min(1).max(MAX_WEIGHT);

/** Pola konfiguracji głosowania ważonego w formularzach tworzenia i edycji. */
export const weightConfigSchema = {
  weighted: z.boolean().optional(),
  quorumByWeight: z.boolean().optional(),
  majorityByWeight: z.boolean().optional(),
  splitVoting: z.boolean().optional(),
};

export interface WeightConfig {
  weighted: boolean;
  quorumByWeight: boolean;
  majorityByWeight: boolean;
  splitVoting: boolean;
}

/**
 * Konfiguracja po zmianie (typ głosowania i pola wag): ważone tylko dla za/przeciw/wstrzymuję się,
 * podział głosów tylko w ważonym i z większością liczoną od wag (wynik osób nie ma sensu przy podziale).
 */
export function resolveWeightConfig(type: string, cur: Partial<WeightConfig>, next: Partial<WeightConfig>): { ok: true; data: WeightConfig } | { ok: false; error: string } {
  const merged: WeightConfig = {
    weighted: next.weighted ?? cur.weighted ?? false,
    quorumByWeight: next.quorumByWeight ?? cur.quorumByWeight ?? true,
    majorityByWeight: next.majorityByWeight ?? cur.majorityByWeight ?? true,
    splitVoting: next.splitVoting ?? cur.splitVoting ?? false,
  };
  if (merged.weighted && type !== "STANDARD") {
    if (next.weighted) return { ok: false, error: "Głosowanie ważone jest dostępne dla głosowania za, przeciw, wstrzymuję się." };
    merged.weighted = false;
  }
  if (!merged.weighted) merged.splitVoting = false;
  if (merged.splitVoting && !merged.majorityByWeight) {
    if (next.majorityByWeight === false) return { ok: false, error: "Przy głosowaniu odmiennym z każdej akcji większość liczy się od sumy wag." };
    merged.majorityByWeight = true;
  }
  return { ok: true, data: merged };
}

export interface WeightedBallot {
  choice: string | null;
  weight: number | null;
  splitYes: number | null;
  splitNo: number | null;
  splitAbstain: number | null;
}

/** Czy karta jest podzielona między odpowiedzi (art. 411³ KSH). */
export const isSplitBallot = (b: Pick<WeightedBallot, "choice" | "splitYes" | "splitNo" | "splitAbstain">) =>
  b.choice == null && (b.splitYes != null || b.splitNo != null || b.splitAbstain != null);

/** Wagi oddane przez jedną kartę: cała waga na wybraną odpowiedź albo podział. */
export function ballotWeights(b: WeightedBallot): { yes: number; no: number; abstain: number } {
  if (isSplitBallot(b)) return { yes: b.splitYes ?? 0, no: b.splitNo ?? 0, abstain: b.splitAbstain ?? 0 };
  const w = b.weight ?? 1;
  return { yes: b.choice === "YES" ? w : 0, no: b.choice === "NO" ? w : 0, abstain: b.choice === "ABSTAIN" ? w : 0 };
}

/** Sumy wag oddanych głosów i liczba kart podzielonych. */
export function weightedTotals(ballots: WeightedBallot[]) {
  let yes = 0, no = 0, abstain = 0, split = 0;
  for (const b of ballots) {
    const w = ballotWeights(b);
    yes += w.yes; no += w.no; abstain += w.abstain;
    if (isSplitBallot(b)) split++;
  }
  return { yes, no, abstain, cast: yes + no + abstain, split };
}

/**
 * Wynik ważony zapisany przy zamknięciu (Vote.resultWeights) i podstawy z chwili otwarcia
 * (openParams.weights). Liczby to sumy wag.
 */
export interface ResultWeights {
  yes: number;
  no: number;
  abstain: number;
  cast: number;
  /** Karty podzielone między odpowiedzi (liczba osób). */
  split: number;
  eligible: number;
  present: number;
  fullBody: number;
  fullBodyPresent: number;
  quorumByWeight: boolean;
  majorityByWeight: boolean;
  /** Próg liczby głosów (wag albo osób, zgodnie z podstawą większości); null przy zwykłej. */
  threshold: number | null;
}

export interface OpenWeights {
  eligible: number;
  present: number;
  fullBody: number;
  fullBodyPresent: number;
}

export function readResultWeights(v: unknown): ResultWeights | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Partial<ResultWeights>;
  return typeof r.yes === "number" && typeof r.cast === "number" ? (r as ResultWeights) : null;
}

export function readOpenWeights(openParams: unknown): OpenWeights | null {
  const w = (openParams as { weights?: Partial<OpenWeights> } | null)?.weights;
  return w && typeof w.fullBody === "number" ? (w as OpenWeights) : null;
}

/** Liczba wag z separatorem tysięcy (zwykła spacja - także w wydrukach). */
export function fmtWeight(n: number | null | undefined): string {
  if (n == null) return "-";
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** Walidacja podziału wagi przez uczestnika: części całkowite, łącznie od 1 do wagi. */
export function splitError(weight: number, s: { yes: number; no: number; abstain: number }): string | null {
  const parts = [s.yes, s.no, s.abstain];
  if (parts.some((x) => !Number.isInteger(x) || x < 0)) return "Podaj liczby całkowite nie mniejsze niż 0.";
  const sum = parts.reduce((a, b) => a + b, 0);
  if (sum < 1) return "Oddaj co najmniej jeden głos.";
  if (sum > weight) return `Łącznie można oddać najwyżej ${fmtWeight(weight)} głosów.`;
  return null;
}
