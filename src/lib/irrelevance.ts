import type { Prisma, PrismaClient } from "@prisma/client";
import { audit } from "@/lib/audit";
import { HttpError } from "@/lib/booth";
import { resumptionState } from "@/lib/resumption";

type Db = PrismaClient | Prisma.TransactionClient;
export type Outcome = "ADOPTED" | "REJECTED";

/**
 * Bezprzedmiotowość (etap 6). Powiązanie: skuteczne rozstrzygnięcie źródła (przyjęcie albo odrzucenie)
 * czyni nieotwartą pozycję bezprzedmiotową. Źródłem może być tylko głosowanie z jednym rozstrzygnięciem
 * (za/przeciw/wstrzymuję się, nie ankieta). Brak kworum, anulowanie, przerwanie i pominięcie nie są
 * rozstrzygnięciem. Wynik źródła to wynik stosowany po reasumpcjach. Każda komisja ma własne głosowanie.
 */
export const unambiguousSource = (v: { type: string; pollMode: boolean }) => v.type === "STANDARD" && !v.pollMode;
const LINKABLE = ["READY", "DRAFT", "IRRELEVANT"];

/** Rozstrzygnięcie źródła (wynik stosowany łańcucha reasumpcji) albo null. */
export async function sourceOutcome(db: Db, voteId: string): Promise<Outcome | null> {
  const v = await db.vote.findUnique({ where: { id: voteId }, select: { type: true, pollMode: true } });
  if (!v || !unambiguousSource(v)) return null;
  const st = await resumptionState(db, voteId);
  if (!st.effectiveId || st.conflict) return null;
  const e = await db.vote.findUnique({ where: { id: st.effectiveId }, select: { status: true, resultPassed: true } });
  if (!e || e.status !== "CLOSED" || e.resultPassed == null) return null;
  return e.resultPassed ? "ADOPTED" : "REJECTED";
}

const sameScope = (a: { orgUnitIds: string[]; scopeJoint: boolean }, b: { orgUnitIds: string[]; scopeJoint: boolean }) =>
  a.scopeJoint === b.scopeJoint && [...a.orgUnitIds].sort().join(",") === [...b.orgUnitIds].sort().join(",");

/** Zastępuje powiązania wychodzące z głosowania (dwie listy) po sprawdzeniu spójności. */
export async function setIrrelevanceLinks(db: Prisma.TransactionClient, sourceId: string, lists: { adopted: string[]; rejected: string[]; note?: string | null }, userId: string) {
  const src = await db.vote.findUnique({ where: { id: sourceId }, select: { id: true, meetingId: true, number: true, title: true, type: true, pollMode: true, orgUnitIds: true, scopeJoint: true } });
  if (!src) throw new HttpError(404, "Not found");
  const all = [...lists.adopted, ...lists.rejected];
  if (all.length && !unambiguousSource(src)) throw new HttpError(400, "To głosowanie nie ma jednego rozstrzygnięcia - nie może powodować bezprzedmiotowości.");
  if (all.includes(sourceId)) throw new HttpError(400, "Głosowanie nie może wskazywać samego siebie.");
  if (new Set(lists.adopted).size !== lists.adopted.length || new Set(lists.rejected).size !== lists.rejected.length) throw new HttpError(400, "Pozycja występuje na liście dwa razy.");
  const both = lists.adopted.filter((x) => lists.rejected.includes(x));
  if (both.length) throw new HttpError(409, "Sprzeczne powiązanie: ta sama pozycja na obu listach.");
  const targets = await db.vote.findMany({ where: { id: { in: all } }, select: { id: true, meetingId: true, status: true, orgUnitIds: true, scopeJoint: true, title: true } });
  if (targets.length !== new Set(all).size || targets.some((t) => t.meetingId !== src.meetingId)) throw new HttpError(400, "Pozycja nie należy do tego posiedzenia.");
  const existing = new Set((await db.voteIrrelevance.findMany({ where: { sourceVoteId: sourceId }, select: { targetVoteId: true } })).map((l) => l.targetVoteId));
  for (const t of targets) {
    if (!LINKABLE.includes(t.status) && !existing.has(t.id)) throw new HttpError(409, `„${t.title}”: wskazać można tylko przygotowaną pozycję.`);
    if (!sameScope(src, t)) throw new HttpError(409, `„${t.title}”: inny organ głosujący - każda komisja ma własne rozstrzygnięcie.`);
  }
  // Cykl: pozycja wskazana nie może (pośrednio) powodować bezprzedmiotowości źródła.
  const links = await db.voteIrrelevance.findMany({ where: { meetingId: src.meetingId, NOT: { sourceVoteId: sourceId } }, select: { sourceVoteId: true, targetVoteId: true } });
  const out = new Map<string, string[]>();
  for (const l of links) out.set(l.sourceVoteId, [...(out.get(l.sourceVoteId) ?? []), l.targetVoteId]);
  out.set(sourceId, all);
  const reaches = (from: string, goal: string) => {
    const seen = new Set<string>(); const stack = [from];
    while (stack.length) { const x = stack.pop()!; if (x === goal) return true; if (seen.has(x)) continue; seen.add(x); stack.push(...(out.get(x) ?? [])); }
    return false;
  };
  const cyc = targets.find((t) => reaches(t.id, sourceId));
  if (cyc) throw new HttpError(409, `Cykl powiązań: „${cyc.title}” prowadzi z powrotem do tego głosowania.`);

  await db.voteIrrelevance.deleteMany({ where: { sourceVoteId: sourceId } });
  const note = lists.note?.trim() || null;
  await db.voteIrrelevance.createMany({ data: [
    ...lists.adopted.map((t) => ({ meetingId: src.meetingId, sourceVoteId: sourceId, targetVoteId: t, onOutcome: "ADOPTED", note })),
    ...lists.rejected.map((t) => ({ meetingId: src.meetingId, sourceVoteId: sourceId, targetVoteId: t, onOutcome: "REJECTED", note })),
  ] });
  await audit({ action: "VOTE_IRRELEVANCE_CHANGED", description: `Powiązania bezprzedmiotowości: ${src.number != null ? `nr ${src.number}` : src.title} (przyjęcie: ${lists.adopted.length}, odrzucenie: ${lists.rejected.length})`, meetingId: src.meetingId, userId, metadata: { voteId: sourceId, adopted: lists.adopted, rejected: lists.rejected } }, db);
}

export interface IrrelevanceCause { sourceVoteId: string; sourceNumber: number | null; sourceTitle: string; outcome: Outcome }
export interface IrrelevanceView {
  /** Aktywne przyczyny dla pozycji (rozstrzygnięcie źródła zgodne z powiązaniem). */
  causes: Map<string, IrrelevanceCause[]>;
  /** Pozycje już otwarte/zakończone, których dotyczy aktywna przyczyna - konflikt bez zmiany historii. */
  conflicts: Set<string>;
  /** Powiązania wychodzące (do edycji). */
  links: Map<string, { adopted: string[]; rejected: string[]; note: string | null }>;
}

export async function irrelevanceView(db: Db, meetingId: string): Promise<IrrelevanceView> {
  const links = await db.voteIrrelevance.findMany({ where: { meetingId }, include: { source: { select: { id: true, number: true, title: true } }, target: { select: { id: true, status: true } } }, orderBy: { createdAt: "asc" } });
  const outcome = new Map<string, Outcome | null>();
  for (const l of links) if (!outcome.has(l.sourceVoteId)) outcome.set(l.sourceVoteId, await sourceOutcome(db, l.sourceVoteId));
  const causes = new Map<string, IrrelevanceCause[]>();
  const conflicts = new Set<string>();
  const out = new Map<string, { adopted: string[]; rejected: string[]; note: string | null }>();
  for (const l of links) {
    const o = out.get(l.sourceVoteId) ?? { adopted: [], rejected: [], note: l.note };
    (l.onOutcome === "ADOPTED" ? o.adopted : o.rejected).push(l.targetVoteId);
    out.set(l.sourceVoteId, o);
    if (outcome.get(l.sourceVoteId) !== l.onOutcome) continue;
    causes.set(l.targetVoteId, [...(causes.get(l.targetVoteId) ?? []), { sourceVoteId: l.sourceVoteId, sourceNumber: l.source.number, sourceTitle: l.source.title, outcome: l.onOutcome as Outcome }]);
    if (!LINKABLE.includes(l.target.status)) conflicts.add(l.targetVoteId);
  }
  return { causes, conflicts, links: out };
}

/**
 * Przelicza skutki w posiedzeniu (po zamknięciu, korekcie, anulowaniu, reasumpcji, zmianie powiązań).
 * Nieotwarta pozycja z aktywną przyczyną staje się bezprzedmiotowa, bez przyczyn - wraca do przygotowanych.
 * Świadoma decyzja operatora (irrelevantManual) ma pierwszeństwo. Otwartych i zakończonych nie zmienia.
 */
export async function recomputeIrrelevance(db: Db, meetingId: string, userId: string | null) {
  const view = await irrelevanceView(db, meetingId);
  const candidates = await db.vote.findMany({
    where: { meetingId, status: { in: ["READY", "DRAFT", "IRRELEVANT"] }, OR: [{ id: { in: [...view.causes.keys()] } }, { status: "IRRELEVANT" }, { irrelevantManual: { not: null } }] },
    select: { id: true, status: true, number: true, title: true, irrelevantManual: true },
  });
  const changed: string[] = [];
  for (const v of candidates) {
    const want = v.irrelevantManual === "IRRELEVANT" ? true : v.irrelevantManual === "RESTORED" ? false : (view.causes.get(v.id)?.length ?? 0) > 0;
    const is = v.status === "IRRELEVANT";
    if (want === is) continue;
    // Zmiana tylko pod warunkiem, że status nie zmienił się w międzyczasie (np. równoległe otwarcie).
    const upd = await db.vote.updateMany({ where: { id: v.id, status: v.status }, data: { status: want ? "IRRELEVANT" : "READY" } });
    if (!upd.count) continue;
    changed.push(v.id);
    await audit({
      action: want ? "VOTE_IRRELEVANT" : "VOTE_RESTORED",
      description: `${want ? "Bezprzedmiotowe" : "Przywrócono"}: ${v.title}${want ? ` (przyczyna: ${(view.causes.get(v.id) ?? []).map((c) => `nr ${c.sourceNumber ?? "-"}`).join(", ") || "decyzja operatora"})` : ""}`,
      meetingId, userId: userId ?? undefined, metadata: { voteId: v.id, causes: (view.causes.get(v.id) ?? []).map((c) => c.sourceVoteId) },
    }, db as Prisma.TransactionClient);
  }
  return changed;
}

/** Ręczne oznaczenie albo przywrócenie (bez uzasadnienia); decyzja zostaje przy kolejnych przeliczeniach. */
export async function setManualIrrelevance(db: Prisma.TransactionClient, voteId: string, irrelevant: boolean, userId: string) {
  const v = await db.vote.findUnique({ where: { id: voteId }, select: { status: true, meetingId: true } });
  if (!v) throw new HttpError(404, "Not found");
  if (!LINKABLE.includes(v.status)) throw new HttpError(409, "Bezprzedmiotowość dotyczy nieotwartych pozycji.");
  // Przywrócenie bez aktywnych przyczyn usuwa tylko ręczne oznaczenie (kolejne przyczyny zadziałają).
  const active = (await irrelevanceView(db, v.meetingId)).causes.get(voteId)?.length ?? 0;
  await db.vote.update({ where: { id: voteId }, data: { irrelevantManual: irrelevant ? "IRRELEVANT" : active ? "RESTORED" : null } });
  return recomputeIrrelevance(db, v.meetingId, userId);
}
