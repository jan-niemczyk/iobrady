import type { DraftStatus, Prisma } from "@prisma/client";
import { resumptionState } from "@/lib/resumption";
import { isEnabled } from "@/lib/features";
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/booth";
import { auth } from "@/lib/auth";

/**
 * Rejestr projektów uchwał i rejestr uchwał (rozdz. 12). Reguły:
 *  - moduł „resolutions” (src/lib/features.ts); wyłączenie blokuje zmiany, nie usuwa danych,
 *  - numer projektu nadawany przy rejestracji, numer uchwały przy utworzeniu wpisu,
 *  - osobny licznik dla rodzaju, organu i okresu (rok albo kadencja), szeregowany blokadą
 *    transakcyjną i zabezpieczony unikalnym indeksem; licznik tylko rośnie, więc usunięcie albo
 *    wycofanie pozycji nie zwalnia numeru,
 *  - ręczna zmiana numeru tylko przez operatora, z uzasadnieniem i historią.
 */

export type RegisterKind = "DRAFT" | "RESOLUTION";

export const DRAFT_STATUS_LABEL: Record<DraftStatus, string> = {
  REGISTERED: "zarejestrowany",
  REFERRED: "skierowany do komisji",
  PENDING: "oczekuje na rozpatrzenie",
  ADOPTED: "przyjęty",
  REJECTED: "odrzucony",
  WITHDRAWN: "wycofany",
};

export const PUBLICATION_LABEL: Record<string, string> = {
  UNPUBLISHED: "nieopublikowana",
  SUBMITTED: "przekazana do publikacji",
  PUBLISHED: "opublikowana",
};

export async function requireOperator() {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") throw new HttpError(401, "Unauthorized");
  return session;
}

export async function registersEnabled(): Promise<boolean> {
  return isEnabled("resolutions");
}

export async function requireRegistersEnabled() {
  if (!(await registersEnabled())) throw new HttpError(403, "Moduł projektów uchwał i uchwał jest wyłączony.");
}

type Db = Prisma.TransactionClient | typeof prisma;

interface Scope { period: string; year: number; term: string | null; counterKey: string; termId: string | null }

/** Systemy numeracji rejestru: od 1 co rok, od 1 w każdej kadencji albo ciągła bez zerowania. */
export const NUMBER_SCOPE_LABEL: Record<string, string> = { YEAR: "roczna", TERM: "kadencyjna", CONTINUOUS: "ciągła" };

/** Zakres numeracji: organ i rok, kadencja albo ciągła (wg ustawień danego rejestru). */
export async function scopeFor(db: Db, kind: RegisterKind, orgUnitId: string | null, date: Date): Promise<Scope> {
  const s = await db.settings.findUnique({ where: { id: "singleton" }, select: { draftNumberScope: true, resolutionNumberScope: true, currentTermLabel: true } });
  const mode = (kind === "DRAFT" ? s?.draftNumberScope : s?.resolutionNumberScope) ?? "YEAR";
  const year = Number(new Intl.DateTimeFormat("en", { timeZone: "Europe/Warsaw", year: "numeric" }).format(date));
  // Kadencja organu (Prompt 1A): utrwalana przy wpisie według daty; numeracja od 1 w kadencji
  // tylko dla serii włączonych w ustawieniach organu (inaczej dotychczasowy schemat).
  const termId = await termIdFor(db, orgUnitId, date);
  const organTerm = await termNumberingScope(db, kind, orgUnitId, date);
  if (organTerm) {
    const period = `${orgUnitId}|OT:${organTerm.id}`;
    return { period, year, term: organTerm.label, counterKey: `${kind}|${period}`, termId };
  }
  const term = s?.currentTermLabel?.trim() || null;
  if (mode === "TERM" && !term) throw new HttpError(400, "Numeracja w kadencji wymaga oznaczenia bieżącej kadencji w Ustawieniach.");
  const periodPart = mode === "TERM" ? `T:${term}` : mode === "CONTINUOUS" ? "C" : `Y:${year}`;
  const period = `${orgUnitId ?? "main"}|${periodPart}`;
  return { period, year, term, counterKey: `${kind}|${period}`, termId };
}

export { formatRegisterNumber } from "@/lib/registerNumber";
import { termIdFor, termNumberingScope } from "@/lib/terms";
import { formatRegisterNumber } from "@/lib/registerNumber";

/**
 * Kolejny numer z licznika. Wywoływać w transakcji: blokada transakcyjna szereguje równoczesne
 * nadawanie w tym samym zakresie; numer zajęty (np. nadany ręcznie) jest pomijany.
 */
export async function takeNumber(
  tx: Prisma.TransactionClient, kind: RegisterKind, scope: Scope,
  tokens: { organ: string | null; posiedzenie?: string | null },
): Promise<{ seq: number; number: string }> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`register:${scope.counterKey}`}))`;
  const s = await tx.settings.findUnique({ where: { id: "singleton" }, select: { draftNumberPattern: true, resolutionNumberPattern: true } });
  const pattern = (kind === "DRAFT" ? s?.draftNumberPattern : s?.resolutionNumberPattern) ?? "{nr}/{rok}";
  const counter = await tx.registerCounter.findUnique({ where: { key: scope.counterKey } });
  const table = kind === "DRAFT" ? tx.resolutionDraft : tx.resolution;
  const maxSeq = (await (table as typeof tx.resolutionDraft).aggregate({ where: { period: scope.period }, _max: { seq: true } }))._max.seq ?? 0;
  let seq = Math.max(counter?.next ?? 1, maxSeq + 1);
  for (let guard = 0; guard < 1000; guard++, seq++) {
    const number = formatRegisterNumber(pattern, { nr: seq, rok: scope.year, kadencja: scope.term, organ: tokens.organ, posiedzenie: tokens.posiedzenie });
    const taken = await (table as typeof tx.resolutionDraft).findFirst({ where: { period: scope.period, OR: [{ number }, { seq }] }, select: { id: true } });
    if (taken) continue;
    await tx.registerCounter.upsert({ where: { key: scope.counterKey }, create: { key: scope.counterKey, next: seq + 1 }, update: { next: seq + 1 } });
    return { seq, number };
  }
  throw new HttpError(409, "Nie udało się nadać numeru.");
}

export async function organName(db: Db, orgUnitId: string | null): Promise<{ name: string; short: string | null }> {
  if (orgUnitId) {
    const u = await db.orgUnit.findUnique({ where: { id: orgUnitId }, select: { name: true, shortName: true } });
    if (u) return { name: u.name, short: u.shortName };
  }
  const s = await db.settings.findUnique({ where: { id: "singleton" }, select: { organizationName: true } });
  return { name: s?.organizationName ?? "", short: null };
}

/** Numer posiedzenia do numeru uchwały: sam numer (np. "XII" z "XII/2026"), bez roku. */
export function sessionNumber(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  return s.split(/[/\s]/)[0] || null;
}

/**
 * Zmiana numeru porządkowego: numer składany ze schematu (te same rok, kadencja, organ, posiedzenie),
 * numer porządkowy musi być wolny w zakresie numeracji. Zwraca nowy numer.
 */
export async function renumber(
  tx: Prisma.TransactionClient, kind: RegisterKind,
  rec: { id: string; seq: number; period: string; year: number; term: string | null; orgUnitId: string | null; meetingId?: string | null },
  seq: number,
): Promise<string> {
  const key = `${kind}|${rec.period}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`register:${key}`}))`;
  const s = await tx.settings.findUnique({ where: { id: "singleton" }, select: { draftNumberPattern: true, resolutionNumberPattern: true } });
  const pattern = (kind === "DRAFT" ? s?.draftNumberPattern : s?.resolutionNumberPattern) ?? "{nr}/{rok}";
  const organ = await organName(tx, rec.orgUnitId);
  const meeting = rec.meetingId ? await tx.meeting.findUnique({ where: { id: rec.meetingId }, select: { number: true } }) : null;
  const number = formatRegisterNumber(pattern, { nr: seq, rok: rec.year, kadencja: rec.term, organ: organ.short ?? organ.name, posiedzenie: sessionNumber(meeting?.number) });
  const table = (kind === "DRAFT" ? tx.resolutionDraft : tx.resolution) as typeof tx.resolutionDraft;
  const taken = await table.findFirst({ where: { period: rec.period, id: { not: rec.id }, OR: [{ seq }, { number }] }, select: { number: true } });
  if (taken) throw new HttpError(409, `Numer ${number} jest już zajęty w rejestrze.`);
  return number;
}

/** Opinia komisji z liczbami i rozstrzygnięciem - z głosowania źródłowego (aktualny wynik) albo wpisu ręcznego. */
export async function opinionView(db: Db, o: {
  id: string; orgUnitId: string; voteId: string | null; decision: string | null; yes: number | null; no: number | null; abstain: number | null;
  content: string | null; opinionDate: Date; targetAgendaItemId: string | null; supersededById: string | null; supersededAt: Date | null; createdAt: Date;
}) {
  const unit = await db.orgUnit.findUnique({ where: { id: o.orgUnitId }, select: { name: true } });
  // Wynik stosowany: skuteczna reasumpcja głosowania źródłowego zastępuje jego rozstrzygnięcie.
  const effId = o.voteId ? ((await resumptionState(db, o.voteId)).effectiveId ?? o.voteId) : null;
  const vote = effId ? await db.vote.findUnique({
    where: { id: effId },
    select: { id: true, number: true, title: true, status: true, closedAt: true, resultYes: true, resultNo: true, resultAbstain: true, resultPassed: true, visibility: true, meeting: { select: { id: true, name: true, number: true, scheduledAt: true } } },
  }) : null;
  const target = o.targetAgendaItemId ? await db.agendaItem.findUnique({ where: { id: o.targetAgendaItemId }, select: { id: true, number: true, title: true, unnumbered: true, meeting: { select: { id: true, name: true, number: true } } } }) : null;
  const decision = vote ? (vote.resultPassed == null ? null : vote.resultPassed ? "POSITIVE" : "NEGATIVE") : o.decision;
  return {
    id: o.id,
    organ: unit?.name ?? "",
    orgUnitId: o.orgUnitId,
    date: (vote?.closedAt ?? o.opinionDate).toISOString(),
    decision,
    yes: vote ? vote.resultYes : o.yes,
    no: vote ? vote.resultNo : o.no,
    abstain: vote ? vote.resultAbstain : o.abstain,
    content: o.content,
    vote: vote ? { id: vote.id, number: vote.number, title: vote.title, meetingId: vote.meeting.id, meetingName: vote.meeting.name, meetingNumber: vote.meeting.number, status: vote.status } : null,
    target: target ? { id: target.id, label: target.unnumbered ? target.title : `pkt ${target.number}`, title: target.title, meetingId: target.meeting.id, meetingName: target.meeting.name } : null,
    superseded: !!o.supersededById || !!o.supersededAt,
    withdrawn: !o.supersededById && !!o.supersededAt,
    supersededAt: o.supersededAt?.toISOString() ?? null,
    createdAt: o.createdAt.toISOString(),
  };
}

export const DECISION_LABEL: Record<string, string> = { POSITIVE: "pozytywna", NEGATIVE: "negatywna", OTHER: "inna" };
