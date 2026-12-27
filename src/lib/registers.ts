import type { DraftStatus, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/booth";
import { auth } from "@/lib/auth";

/**
 * Rejestr projektów uchwał i rejestr uchwał (rozdz. 12). Reguły:
 *  - moduł opcjonalny (Settings.resolutionsEnabled); wyłączenie blokuje zmiany, nie usuwa danych,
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
  const s = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { resolutionsEnabled: true } });
  return s?.resolutionsEnabled === true;
}

export async function requireRegistersEnabled() {
  if (!(await registersEnabled())) throw new HttpError(403, "Moduł projektów uchwał i uchwał jest wyłączony.");
}

type Db = Prisma.TransactionClient | typeof prisma;

interface Scope { period: string; year: number; term: string | null; counterKey: string }

/** Zakres numeracji: organ i rok albo kadencja (wg ustawień danego rejestru). */
export async function scopeFor(db: Db, kind: RegisterKind, orgUnitId: string | null, date: Date): Promise<Scope> {
  const s = await db.settings.findUnique({ where: { id: "singleton" }, select: { draftNumberScope: true, resolutionNumberScope: true, currentTermLabel: true } });
  const mode = (kind === "DRAFT" ? s?.draftNumberScope : s?.resolutionNumberScope) ?? "YEAR";
  const year = Number(new Intl.DateTimeFormat("en", { timeZone: "Europe/Warsaw", year: "numeric" }).format(date));
  const term = s?.currentTermLabel?.trim() || null;
  if (mode === "TERM" && !term) throw new HttpError(400, "Numeracja w kadencji wymaga oznaczenia bieżącej kadencji w Ustawieniach.");
  const periodPart = mode === "TERM" ? `T:${term}` : `Y:${year}`;
  const period = `${orgUnitId ?? "main"}|${periodPart}`;
  return { period, year, term, counterKey: `${kind}|${period}` };
}

export function formatRegisterNumber(pattern: string, t: { nr: number; rok: number; kadencja: string | null; organ: string | null; posiedzenie?: string | null }): string {
  const out = pattern
    .replace(/\{nr\}/g, String(t.nr))
    .replace(/\{rok\}/g, String(t.rok))
    .replace(/\{kadencja\}/g, t.kadencja ?? "")
    .replace(/\{organ\}/g, t.organ ?? "")
    .replace(/\{posiedzenie\}/g, t.posiedzenie ?? "");
  // Puste człony (np. brak numeru posiedzenia) nie zostawiają podwójnych separatorów.
  return out.replace(/\/{2,}/g, "/").replace(/^[/\s.-]+|[/\s.-]+$/g, "").trim() || String(t.nr);
}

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

/** Opinia komisji z liczbami i rozstrzygnięciem - z głosowania źródłowego (aktualny wynik) albo wpisu ręcznego. */
export async function opinionView(db: Db, o: {
  id: string; orgUnitId: string; voteId: string | null; decision: string | null; yes: number | null; no: number | null; abstain: number | null;
  content: string | null; opinionDate: Date; targetAgendaItemId: string | null; supersededById: string | null; supersededAt: Date | null; createdAt: Date;
}) {
  const unit = await db.orgUnit.findUnique({ where: { id: o.orgUnitId }, select: { name: true } });
  const vote = o.voteId ? await db.vote.findUnique({
    where: { id: o.voteId },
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
