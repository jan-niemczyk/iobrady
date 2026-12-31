import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/booth";

/**
 * Kadencje organu (Prompt 1A, docs/MODULY.md). Opcjonalne ustawienie konkretnego organu, bez
 * modułu i bez przełącznika. Organ bez kadencji działa jak dotychczas.
 *  - Daty to dni kalendarzowe w strefie instalacji; koniec włącznie, pusty koniec = kadencja otwarta.
 *  - Okresy jednego organu nie mogą się nakładać; różne organy mają własne kadencje.
 *  - Wpis rejestru dostaje kadencję z daty właściwej dla wpisu (złożenie, rejestracja, podjęcie)
 *    i zachowuje ją: późniejsza edycja, odpowiedź ani korekta dat kadencji jej nie zmienia.
 *  - Kadencja nie wpływa na skład, prawo głosu, zastępstwa, obecność, kworum ani wyniki.
 */

type Db = Prisma.TransactionClient | typeof prisma;

export const INSTALL_TZ = "Europe/Warsaw";

/** Serie numerowane od 1 w każdej kadencji (OrgUnit.termNumbering). */
export const TERM_SERIES = ["INTERPELLATION", "QUESTION", "DRAFT", "RESOLUTION"] as const;
export type TermSeries = (typeof TERM_SERIES)[number];
export const TERM_SERIES_LABEL: Record<TermSeries, string> = {
  INTERPELLATION: "interpelacje", QUESTION: "zapytania", DRAFT: "projekty uchwał", RESOLUTION: "uchwały",
};

export interface TermRow { id: string; orgUnitId: string; label: string; startsOn: Date; endsOn: Date | null }

/** Dzień kalendarzowy (RRRR-MM-DD) chwili w strefie instalacji. */
export function localDay(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: INSTALL_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** Kolumna @db.Date jako RRRR-MM-DD (Prisma zwraca północ UTC). */
export const dayOf = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);

/** Data z formularza (RRRR-MM-DD) do kolumny @db.Date. */
export const toDateColumn = (day: string) => new Date(`${day}T00:00:00.000Z`);

export function termContains(t: Pick<TermRow, "startsOn" | "endsOn">, day: string): boolean {
  const s = dayOf(t.startsOn)!;
  const e = dayOf(t.endsOn);
  return s <= day && (e === null || day <= e);
}

/** Czy dwa okresy się nakładają (koniec włącznie, pusty koniec = bez końca). */
export function termsOverlap(a: { start: string; end: string | null }, b: { start: string; end: string | null }): boolean {
  return a.start <= (b.end ?? "9999-12-31") && b.start <= (a.end ?? "9999-12-31");
}

export async function termsOf(db: Db, orgUnitId: string | null | undefined): Promise<TermRow[]> {
  if (!orgUnitId) return [];
  return db.orgUnitTerm.findMany({ where: { orgUnitId }, orderBy: { startsOn: "asc" } });
}

/** Kadencja organu obejmująca chwilę `at` (null: organ bez kadencji albo przerwa między kadencjami). */
export async function termFor(db: Db, orgUnitId: string | null | undefined, at: Date): Promise<TermRow | null> {
  const day = localDay(at);
  return (await termsOf(db, orgUnitId)).find((t) => termContains(t, day)) ?? null;
}

/** Czy kadencja jest bieżąca (dziś w strefie instalacji). */
export async function isTermCurrent(db: Db, termId: string, now = new Date()): Promise<boolean> {
  const t = await db.orgUnitTerm.findUnique({ where: { id: termId } });
  return !!t && termContains(t, localDay(now));
}

/**
 * Zakres numeracji kadencyjnej serii w organie: gdy organ ma tę serię w `termNumbering`, numer
 * liczy się od 1 w kadencji obejmującej datę wpisu. Brak kadencji dla tej daty wstrzymuje tylko
 * nadanie numeru w tej serii (409 z informacją, co uzupełnić). null - dotychczasowy schemat.
 */
export async function termNumberingScope(db: Db, series: TermSeries, orgUnitId: string | null | undefined, at: Date): Promise<TermRow | null> {
  if (!orgUnitId) return null;
  const unit = await db.orgUnit.findUnique({ where: { id: orgUnitId }, select: { name: true, termNumbering: true } });
  if (!unit?.termNumbering.includes(series)) return null;
  const t = await termFor(db, orgUnitId, at);
  if (!t) {
    const day = localDay(at).split("-").reverse().join(".");
    throw new HttpError(409, `Brak kadencji organu „${unit.name}” obejmującej dzień ${day}. Numer w tej serii zostanie nadany po uzupełnieniu kadencji w ustawieniach organu; wpis pozostaje bez zmian.`);
  }
  return t;
}

/** Identyfikator kadencji do utrwalenia przy wpisie (null, gdy organ nie ma kadencji dla tej daty). */
export async function termIdFor(db: Db, orgUnitId: string | null | undefined, at: Date | null | undefined): Promise<string | null> {
  if (!at || !orgUnitId) return null;
  return (await termFor(db, orgUnitId, at))?.id ?? null;
}

/** Wpisy i uprawnienia korzystające z kadencji (blokada usunięcia). */
export async function termUsage(db: Db, termId: string) {
  const [inquiries, drafts, resolutions, grants] = await Promise.all([
    db.inquiryCase.count({ where: { termId } }),
    db.resolutionDraft.count({ where: { termId } }),
    db.resolution.count({ where: { termId } }),
    db.inquiryGrant.count({ where: { termId } }),
  ]);
  return { inquiries, drafts, resolutions, grants, total: inquiries + drafts + resolutions + grants };
}

/** Filtr kadencji list i eksportów: "" - wszystkie, "none" - bez przypisania, inaczej id kadencji. */
export function termWhere(organTerm: string | undefined): { termId?: string | null } {
  if (!organTerm) return {};
  return { termId: organTerm === "none" ? null : organTerm };
}

/** Kadencje wszystkich organów do filtrów (puste, gdy żaden organ ich nie używa - filtr ukryty). */
export async function termOptions(db: Db = prisma) {
  const rows = await db.orgUnitTerm.findMany({ orderBy: [{ orgUnitId: "asc" }, { startsOn: "asc" }], include: { orgUnit: { select: { name: true, shortName: true } } } });
  return rows.map((t) => ({ id: t.id, orgUnitId: t.orgUnitId, label: t.label, organ: t.orgUnit.shortName ?? t.orgUnit.name, startsOn: dayOf(t.startsOn), endsOn: dayOf(t.endsOn) }));
}
