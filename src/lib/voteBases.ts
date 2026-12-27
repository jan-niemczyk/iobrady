import type { MajorityBase, MajorityKind } from "@prisma/client";
import { evaluateMajority } from "@/lib/majority";

/**
 * Podstawy obliczeń jednego głosowania z migawki otwarcia.
 *
 * - eligible: uprawnieni do oddania głosu (bez wyłączonych z tego głosowania),
 * - fullBody / present: pełny skład i obecni, od których liczy się większość pełnego składu,
 *   większość obecnych i kworum.
 *
 * Wyłączenie z głosowania nie pomniejsza pełnego składu ani liczby obecnych, chyba że głosowanie
 * ma ustawione exclusionsReduceBase. Głosowania sprzed zapisu pełnego składu (resultFullBodyCount
 * = null) liczą się jak dotąd, od liczby uprawnionych.
 */
export interface VoteBaseSource {
  resultEligibleCount: number | null;
  resultPresentCount: number | null;
  resultFullBodyCount?: number | null;
  resultFullBodyPresent?: number | null;
  exclusionsReduceBase?: boolean | null;
}

export interface VoteBases {
  eligible: number;
  fullBody: number;
  present: number;
}

export function voteBases(v: VoteBaseSource): VoteBases {
  const eligible = v.resultEligibleCount ?? 0;
  const presentEligible = v.resultPresentCount ?? 0;
  if (v.exclusionsReduceBase || v.resultFullBodyCount == null) {
    return { eligible, fullBody: eligible, present: presentEligible };
  }
  return { eligible, fullBody: v.resultFullBodyCount, present: v.resultFullBodyPresent ?? presentEligible };
}

/** Próg liczby głosów za dla większości innej niż zwykła; null przy zwykłej. */
export function majorityThreshold(kind: MajorityKind, base: MajorityBase, bases: VoteBases, cast: number): number | null {
  if (kind === "SIMPLE") return null;
  const n = base === "OF_FULL_BODY" ? bases.fullBody : base === "OF_PRESENT" ? bases.present : cast;
  if (n <= 0) return null;
  return evaluateMajority(kind, base, { yes: 0, no: 0, abstain: cast, presentCount: bases.present, eligibleCount: bases.fullBody }).threshold;
}
