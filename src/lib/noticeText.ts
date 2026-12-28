/**
 * Treść zawiadomień: ograniczone formatowanie i bezpieczne znaczniki danych. Wspólne dla edytora,
 * podglądu i generatora DOCX (ten sam model = podgląd odpowiada dokumentowi).
 *
 * Zapis (zwykły tekst, czytelny także bez edytora):
 *   - akapit = wiersz tekstu (pusty wiersz = odstęp między akapitami),
 *   - **pogrubienie**, _kursywa_,
 *   - „- " na początku wiersza = punkt listy, „1. " = lista numerowana,
 *   - wyrównanie akapitu: prefiks [do-srodka], [do-prawej], [wyjustuj].
 * Znaczniki {{nazwa}} są podstawiane jako tekst - nigdy nie są wykonywane jako kod.
 */

export type Align = "left" | "center" | "right" | "justify";
export interface Run { text: string; bold?: boolean; italic?: boolean }
export interface Block { type: "p" | "ul" | "ol"; align: Align; runs: Run[]; number?: number }

const ALIGN_PREFIX: [string, Align][] = [["[do-srodka]", "center"], ["[do-prawej]", "right"], ["[wyjustuj]", "justify"]];

function parseInline(line: string): Run[] {
  const runs: Run[] = [];
  // Tokeny **...** i _..._ (bez zagnieżdżania - ograniczony edytor).
  const re = /\*\*([^*]+)\*\*|_([^_]+)_/g;
  let last = 0;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    if (m.index > last) runs.push({ text: line.slice(last, m.index) });
    if (m[1] !== undefined) runs.push({ text: m[1], bold: true });
    else runs.push({ text: m[2], italic: true });
    last = m.index + m[0].length;
  }
  if (last < line.length) runs.push({ text: line.slice(last) });
  return runs.length ? runs : [{ text: "" }];
}

export function parseBlocks(src: string): Block[] {
  const out: Block[] = [];
  let olCounter = 0;
  for (const raw of (src ?? "").replace(/\r\n/g, "\n").split("\n")) {
    let line = raw;
    let align: Align = "left";
    for (const [p, a] of ALIGN_PREFIX) if (line.startsWith(p)) { align = a; line = line.slice(p.length).trimStart(); }
    const ul = /^[-\u2022]\s+(.*)$/.exec(line);
    const ol = /^(\d+)[.)]\s+(.*)$/.exec(line);
    if (ul) { out.push({ type: "ul", align, runs: parseInline(ul[1]) }); olCounter = 0; continue; }
    if (ol) { olCounter++; out.push({ type: "ol", align, runs: parseInline(ol[2]), number: Number(ol[1]) || olCounter }); continue; }
    olCounter = 0;
    out.push({ type: "p", align, runs: parseInline(line) });
  }
  return out;
}

export const PLACEHOLDERS: { key: string; label: string }[] = [
  { key: "organ", label: "Nazwa organu (jednostki lub grupy posiedzenia)" },
  { key: "nazwa_posiedzenia", label: "Nazwa posiedzenia" },
  { key: "numer_posiedzenia", label: "Numer posiedzenia (zapis wybrany w treści: rzymski lub arabski)" },
  { key: "numer_posiedzenia_rzymski", label: "Numer posiedzenia cyframi rzymskimi (np. XXI)" },
  { key: "numer_posiedzenia_arabski", label: "Numer posiedzenia cyframi arabskimi (np. 21)" },
  { key: "data_posiedzenia", label: "Data posiedzenia (np. 7 sierpnia 2026 r.)" },
  { key: "godzina", label: "Godzina rozpoczęcia" },
  { key: "miejsce", label: "Miejsce posiedzenia" },
  { key: "miejsce_odmienione", label: "Miejsce posiedzenia - forma odmieniona (np. Sali obrad)" },
  { key: "nazwa_posiedzenia_odmieniona", label: "Nazwa posiedzenia - forma odmieniona (np. XX Sesję Rady)" },
  { key: "adresat", label: "Adresat (w dokumencie spersonalizowanym)" },
  { key: "zwrot", label: "Zwrot grzecznościowy adresata" },
  { key: "data_pisma", label: "Data pisma" },
  { key: "miejscowosc", label: "Miejscowość" },
  { key: "data_kontynuacji", label: "Kontynuacja odroczonego posiedzenia - data" },
  { key: "godzina_kontynuacji", label: "Kontynuacja odroczonego posiedzenia - godzina" },
  { key: "miejsce_kontynuacji", label: "Kontynuacja odroczonego posiedzenia - miejsce" },
  { key: "numer_czesci", label: "Numer części posiedzenia (kontynuacji)" },
];
/** Znaczniki obsługiwane, ale niepokazywane w wyborze (zgodność ze starszymi szablonami, wartości pomocnicze). */
const HIDDEN_PLACEHOLDERS = ["podpisujacy", "numer_posiedzenia_surowy"];
const KNOWN = new Set([...PLACEHOLDERS.map((p) => p.key), ...HIDDEN_PLACEHOLDERS]);

/** Podstawia znaczniki; zwraca tekst i listę nierozwiązanych (nieznanych albo bez wartości). */
export function fillPlaceholders(text: string, values: Record<string, string | null | undefined>): { text: string; unresolved: string[] } {
  const unresolved: string[] = [];
  const out = (text ?? "").replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (whole, k: string) => {
    const key = k.toLowerCase();
    const v = values[key];
    if (!KNOWN.has(key) || v === undefined || v === null || v === "") { unresolved.push(key); return whole; }
    return v;
  });
  return { text: out, unresolved };
}

export interface NoticeContent {
  unitName: string;
  unitDetails: string;
  useLogo: boolean;
  place: string;
  letterDate: string;
  caseRef: string;
  /** Przełączniki widoczności nazwy organu i wierszy pod nią (nagłówek obok logo). */
  showUnitName: boolean;
  showUnitDetails: boolean;
  title: string;
  intro: string;
  agendaLabel: string;
  agendaPosition: "after-intro" | "none";
  outro: string;
  signature: string;
  signer: string;
  footer: string;
  footerPageNumbers: boolean;
  letterhead: string;
  /** Papier firmowy: obraz całej strony A4 (PNG/JPG/SVG) w tle każdej strony; "" - bez. */
  letterheadImage: string;
  /** Marginesy treści (mm) - przy papierze firmowym tak, by treść nie nachodziła na jego nagłówek i stopkę. */
  marginTopMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
  marginRightMm: number;
  /** Zapis {{numer_posiedzenia}}: jak w posiedzeniu, cyframi rzymskimi albo arabskimi. */
  meetingNumberFormat: "asis" | "roman" | "arabic";
}

const DEFAULT_UNIT_DETAILS = "{{nazwa_posiedzenia}}\n{{data_posiedzenia}}, godz. {{godzina}}";

export const EMPTY_CONTENT: NoticeContent = {
  unitName: "{{organ}}", unitDetails: DEFAULT_UNIT_DETAILS, showUnitName: true, showUnitDetails: true, useLogo: false, place: "", letterDate: "", caseRef: "",
  title: "", intro: "", agendaLabel: "Porządek obrad:", agendaPosition: "after-intro",
  outro: "", signature: "", signer: "", footer: "", footerPageNumbers: true, letterhead: "",
  letterheadImage: "", marginTopMm: 20, marginBottomMm: 20, marginLeftMm: 25, marginRightMm: 20, meetingNumberFormat: "asis",
};

const mm = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(80, Math.max(5, Math.round(v))) : d);

/** Liczba z numeru posiedzenia („XXI/2026”, „21”, „XXI sesja”) - pierwszy człon rzymski albo arabski. */
export function meetingNumberValue(raw: string): number | null {
  const first = (raw ?? "").trim().split(/[\s/.-]+/)[0] ?? "";
  if (/^\d{1,4}$/.test(first)) return Number(first);
  const r = first.toUpperCase();
  if (!/^[MDCLXVI]+$/.test(r)) return null;
  const val: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < r.length; i++) {
    const v = val[r[i]], n = val[r[i + 1]] ?? 0;
    total += v < n ? -v : v;
  }
  return total > 0 && toRoman(total) === r ? total : null;
}

export function toRoman(n: number): string {
  const map: [number, string][] = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
  let out = "";
  for (const [v, s] of map) while (n >= v) { out += s; n -= v; }
  return out;
}

export function normalizeContent(raw: unknown): NoticeContent {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const s = (k: keyof NoticeContent, max = 20000) => (typeof o[k] === "string" ? (o[k] as string).slice(0, max) : (EMPTY_CONTENT[k] as string));
  return {
    unitName: s("unitName", 300), unitDetails: s("unitDetails", 2000), useLogo: o.useLogo === true,
    showUnitName: o.showUnitName !== false, showUnitDetails: o.showUnitDetails !== false,
    place: s("place", 120), letterDate: s("letterDate", 20), caseRef: s("caseRef", 120), title: s("title", 300),
    intro: s("intro"), agendaLabel: s("agendaLabel", 300), agendaPosition: o.agendaPosition === "none" ? "none" : "after-intro",
    outro: s("outro"), signature: s("signature", 2000), signer: s("signer", 300), footer: s("footer", 2000),
    footerPageNumbers: o.footerPageNumbers !== false, letterhead: s("letterhead", 2000),
    letterheadImage: typeof o.letterheadImage === "string" && /^\/api\/uploads\/[A-Za-z0-9._-]{1,200}$/.test(o.letterheadImage) ? o.letterheadImage : "",
    marginTopMm: mm(o.marginTopMm, EMPTY_CONTENT.marginTopMm), marginBottomMm: mm(o.marginBottomMm, EMPTY_CONTENT.marginBottomMm),
    marginLeftMm: mm(o.marginLeftMm, EMPTY_CONTENT.marginLeftMm), marginRightMm: mm(o.marginRightMm, EMPTY_CONTENT.marginRightMm),
    meetingNumberFormat: o.meetingNumberFormat === "roman" || o.meetingNumberFormat === "arabic" ? o.meetingNumberFormat : "asis",
  };
}

export interface NoticeAgendaItem { key: string; number: string; title: string; level: 0 | 1; unnumbered?: boolean }

export function normalizeAgenda(raw: unknown): NoticeAgendaItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 500).map((x, i) => {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    return {
      key: typeof o.key === "string" ? o.key.slice(0, 64) : `k${i}`,
      number: typeof o.number === "string" ? o.number.slice(0, 20) : "",
      title: typeof o.title === "string" ? o.title.slice(0, 2000) : "",
      level: o.level === 1 ? 1 : 0,
      unnumbered: o.unnumbered === true,
    };
  });
}

/** Numeracja automatyczna: punkty 1, 2, 3...; podpunkty 1.1, 1.2 (pozycje bez numeru zostają bez). */
export function renumber(items: NoticeAgendaItem[]): NoticeAgendaItem[] {
  let main = 0, sub = 0;
  return items.map((it) => {
    if (it.unnumbered) return { ...it, number: "" };
    if (it.level === 0) { main++; sub = 0; return { ...it, number: `${main}` }; }
    sub++; return { ...it, number: main ? `${main}.${sub}` : `${sub}` };
  });
}

export interface NoticeRecipient {
  key: string;
  source: "user" | "guest" | "contact" | "manual";
  name: string;
  functionTitle: string;
  institution: string;
  address: string;
  salutation: string;
  /** Adres e-mail do wysyłki (opcjonalny - adresat bez e-maila dostaje dokument inną drogą). */
  email?: string;
}

export function normalizeRecipients(raw: unknown): NoticeRecipient[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: NoticeRecipient[] = [];
  for (const x of raw.slice(0, 1000)) {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const str = (k: string, max: number) => (typeof o[k] === "string" ? (o[k] as string).slice(0, max) : "");
    const source = (["user", "guest", "contact", "manual"] as const).find((s) => s === o.source) ?? "manual";
    const r: NoticeRecipient = { key: str("key", 80) || `manual:${out.length}`, source, name: str("name", 200), functionTitle: str("functionTitle", 200), institution: str("institution", 300), address: str("address", 1000), salutation: str("salutation", 120) };
    const email = str("email", 254).trim().toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) r.email = email;
    if (!r.name.trim()) continue;
    // Usuwanie duplikatów: ten sam klucz źródła albo identyczna nazwa i instytucja (adresat ręczny).
    const dup = r.key;
    const dup2 = `${r.name.trim().toLocaleLowerCase("pl")}|${r.institution.trim().toLocaleLowerCase("pl")}`;
    if (seen.has(dup) || seen.has(dup2)) continue;
    seen.add(dup); seen.add(dup2);
    out.push(r);
  }
  return out;
}

const MONTHS = ["stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca", "lipca", "sierpnia", "września", "października", "listopada", "grudnia"];
/** „7 sierpnia 2026 r." (data pisma i posiedzenia w zawiadomieniu). */
export function plDate(d: Date): string {
  const parts = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "numeric", month: "numeric", year: "numeric" }).formatToParts(d);
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return `${g("day")} ${MONTHS[g("month") - 1]} ${g("year")} r.`;
}
export function plTime(d: Date): string {
  return d.toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Warsaw" });
}
