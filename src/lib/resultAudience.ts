/**
 * Kto może zobaczyć automatyczną ocenę wniosku („przyjęto” / „odrzucono”).
 *
 * Ocenę (Vote.resultPassed, VoteOption.resultPassed pozycji pakietu) system udostępnia wyłącznie
 * w panelu operatora i na ekranie przewodniczącego właściwego posiedzenia. Pozostali odbiorcy
 * (widok radnego, miniwyświetlacz, ekran sali, OBS, widok publiczny, API publiczne, pliki
 * i automatyczna treść protokołu - także pobierane przez operatora) dostają tylko liczby i
 * dopuszczalne dane imienne. Wynik wewnętrzny zostaje w bazie (zależności, korekty, rejestry).
 *
 * Poza zakresem (zasady widoczności bez zmian): wynik sprawdzenia kworum (głosowanie QUORUM -
 * to stan obecności, nie ocena wniosku) i wyniki wyborów (lista kandydatów).
 */
export type ResultAudience = "OPERATOR" | "CHAIR" | "OTHER";

export const seesDecision = (a: ResultAudience) => a === "OPERATOR" || a === "CHAIR";

/** Czy pole oceny tego typu głosowania podlega ograniczeniu (wniosek lub pakiet). */
export const isMotionDecision = (type: string) => type === "STANDARD" || type === "PACKAGE";

/** Ocena głosowania dla odbiorcy: null, gdy odbiorca nie może jej zobaczyć. */
export function decisionFor(v: { type: string; resultPassed: boolean | null }, a: ResultAudience): boolean | null {
  if (!isMotionDecision(v.type) || seesDecision(a)) return v.resultPassed ?? null;
  return null;
}

/** Ocena pozycji (pakiet) albo kandydatury (wybory) dla odbiorcy. */
export function optionDecisionFor(voteType: string, o: { resultPassed: boolean | null }, a: ResultAudience): boolean | null {
  if (voteType === "PACKAGE" && !seesDecision(a)) return null;
  return o.resultPassed ?? null;
}
