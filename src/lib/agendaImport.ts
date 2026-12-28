/**
 * Import porządku obrad z wklejonego tekstu (rozdz. 6). Wspólny dla podglądu w przeglądarce i zapisu.
 * Linia = punkt. Podpunkt: wcięcie (tab, 2+ spacje), myślnik lub punktor, oznaczenie literą ("a)", "3a.")
 * albo numer wielopoziomowy ("3.1."). Ręczne numery na początku linii są usuwane - numery nadaje aplikacja.
 */
export type ImportedItem = { title: string; isSubItem: boolean };

const BULLET = /^[-*\u2022\u2013\u203a>]\s+/;
const MAIN_NO = /^(?:pkt\.?\s*)?(?:\d{1,3}|[IVXLC]{1,6})[.)]\s+/i;
const SUB_NO = /^(?:\d{1,3}[.]?\d{0,3}[a-z]|[a-z]|\d{1,3}\.\d{1,3})[.)]\s+/i;

export function parseAgendaText(text: string): ImportedItem[] {
  return text.split(/\r?\n/).map((raw) => {
    if (!raw.trim()) return null;
    let isSubItem = /^(\t| {2,})/.test(raw);
    let t = raw.trim();
    if (BULLET.test(t)) { t = t.replace(BULLET, ""); isSubItem = true; }
    if (SUB_NO.test(t) && !MAIN_NO.test(t)) { t = t.replace(SUB_NO, ""); isSubItem = true; }
    else t = t.replace(MAIN_NO, "");
    t = t.replace(/\s+/g, " ").trim();
    return t ? { title: t.slice(0, 5000), isSubItem } : null;
  }).filter((x): x is ImportedItem => !!x);
}
