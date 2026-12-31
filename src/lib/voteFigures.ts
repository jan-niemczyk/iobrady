import { voteBases, type VoteBaseSource } from "@/lib/voteBases";

/**
 * Jedno źródło liczb głosowania dla paneli i dokumentów (rozdz. 25): pełny skład, obecni, miejsca
 * reprezentowane, uprawnieni po wyłączeniach, oddane karty, ważne głosy, wstrzymania, brak głosu,
 * głosy nieważne („Obecny” w tajnym), kworum i wynik arytmetyczny - każde osobno.
 */
export interface VoteFiguresSource extends VoteBaseSource {
  type: string;
  visibility: string;
  status: string;
  resultCastCount: number | null;
  resultYes: number | null;
  resultNo: number | null;
  resultAbstain: number | null;
  resultInvalid: number | null;
  resultQuorumMet: boolean | null;
  resultArithmetic?: boolean | null;
  resultPassed: boolean | null;
  openParams?: unknown;
}

export interface VoteFigures {
  fullBody: number;
  present: number;
  represented: number;
  eligible: number;
  excluded: number;
  cards: number;
  valid: number | null;
  abstain: number | null;
  notVoted: number;
  invalid: number | null;
  quorumRequired: number | null;
  quorumMet: boolean | null;
  arithmetic: boolean | null;
  decision: boolean | null;
}

export function voteFigures(v: VoteFiguresSource): VoteFigures {
  const b = voteBases(v);
  const op = (v.openParams ?? {}) as { represented?: number; quorumRequired?: number; excluded?: number; fullBody?: number };
  const standard = v.type === "STANDARD";
  const invalid = standard && v.visibility === "SECRET" ? (v.resultInvalid ?? 0) : null;
  const valid = standard ? (v.resultYes ?? 0) + (v.resultNo ?? 0) + (v.resultAbstain ?? 0) : null;
  // Oddane karty: ważne głosy i „Obecny” w tajnym zwykłym; pozostałe typy - liczba głosujących.
  const cards = standard ? (valid ?? 0) + (invalid ?? 0) : (v.resultCastCount ?? 0);
  const presentEligible = v.resultPresentCount ?? 0;
  return {
    fullBody: b.fullBody,
    present: b.present,
    represented: op.represented ?? 0,
    eligible: b.eligible,
    excluded: op.excluded ?? Math.max(0, (v.resultFullBodyCount ?? b.eligible) - b.eligible),
    cards,
    valid,
    abstain: standard ? (v.resultAbstain ?? 0) : null,
    notVoted: v.type === "QUORUM" ? Math.max(0, b.eligible - cards) : Math.max(0, presentEligible - cards),
    invalid,
    quorumRequired: op.quorumRequired ?? null,
    quorumMet: v.resultQuorumMet,
    arithmetic: v.resultArithmetic ?? null,
    decision: v.resultPassed,
  };
}
