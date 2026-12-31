import type { Prisma } from "@prisma/client";
import { HttpError } from "@/lib/booth";

/**
 * Bloki głosowań (etap 6) na modelu VoteSeries (kind = SERIES). Kolejność w `Vote.seriesPos`.
 * Przeprowadzone pozycje zostają na swoich miejscach (bez przenumerowania historii). Głosowania
 * komisji z jednej partii (batchId) stoją obok siebie w jednym bloku.
 */
export const BLOCK_STATES = ["PREPARED", "ACTIVE", "PAUSED", "FINISHED"] as const;
const movable = (s: string) => s === "READY" || s === "DRAFT" || s === "IRRELEVANT";

type Tx = Prisma.TransactionClient;
type SeriesRow = { id: string; kind: string; state: string; reorderUnlocked: boolean; meetingId: string };

export async function blockVotes(tx: Tx, seriesId: string) {
  return tx.vote.findMany({ where: { seriesId }, orderBy: [{ seriesPos: "asc" }, { createdAt: "asc" }], select: { id: true, status: true, batchId: true, seriesPos: true } });
}

/** Grupuje głosowania partii komisji obok pierwszego z nich (spójność grup). */
export function keepBatchesTogether(ids: string[], batchOf: Map<string, string | null>): string[] {
  const out: string[] = [];
  const done = new Set<string>();
  for (const id of ids) {
    if (done.has(id)) continue;
    const b = batchOf.get(id);
    const group = b ? ids.filter((x) => batchOf.get(x) === b) : [id];
    for (const g of group) { out.push(g); done.add(g); }
  }
  return out;
}

/**
 * Zapisuje pełny skład i kolejność bloku. Przeprowadzone zostają na swoich indeksach. W trakcie
 * prowadzenia (ACTIVE/PAUSED) zmiana kolejności przygotowanych wymaga świadomego włączenia.
 */
export async function writeBlockOrder(tx: Tx, s: SeriesRow, ids: string[], opts: { checkLock?: boolean } = {}) {
  if (new Set(ids).size !== ids.length) throw new HttpError(400, "Głosowanie występuje w serii dwa razy.");
  const current = await blockVotes(tx, s.id);
  const oldIds = current.map((v) => v.id);
  const fixed = current.filter((v) => !movable(v.status)).map((v) => v.id);
  if (fixed.some((x) => ids.indexOf(x) !== oldIds.indexOf(x)))
    throw new HttpError(409, "Przeprowadzone głosowania zostają w serii w dotychczasowej kolejności.");
  const added = ids.filter((x) => !oldIds.includes(x));
  const addedRows = added.length ? await tx.vote.findMany({ where: { id: { in: added } }, select: { id: true, meetingId: true, status: true, seriesId: true, batchId: true } }) : [];
  if (addedRows.length !== added.length || addedRows.some((v) => v.meetingId !== s.meetingId)) throw new HttpError(400, "Nie znaleziono głosowania w tym posiedzeniu.");
  if (addedRows.some((v) => v.seriesId && v.seriesId !== s.id)) throw new HttpError(409, "Głosowanie należy już do innej serii.");
  if (addedRows.some((v) => !movable(v.status))) throw new HttpError(409, "Do serii dodaje się przygotowane głosowania.");
  // Spójność partii komisji: wszystkie przygotowane głosowania partii w tym samym bloku, obok siebie.
  const batchOf = new Map<string, string | null>([...current, ...addedRows].map((v) => [v.id, v.batchId]));
  const batches = [...new Set([...batchOf.values()].filter((b): b is string => !!b))];
  if (batches.length) {
    const siblings = await tx.vote.findMany({ where: { batchId: { in: batches }, status: { in: ["READY", "DRAFT"] } }, select: { id: true, batchId: true } });
    const included = new Set(ids);
    const missing = siblings.filter((x) => !included.has(x.id) && [...included].some((i) => batchOf.get(i) === x.batchId));
    if (missing.length) throw new HttpError(409, "Głosowania komisji otwierane razem muszą być w jednym bloku.");
  }
  const ordered = keepBatchesTogether(ids, batchOf);
  if (ordered.join() !== ids.join() && fixed.some((x) => ordered.indexOf(x) !== oldIds.indexOf(x)))
    throw new HttpError(409, "Głosowania komisji otwierane razem muszą stać obok siebie.");
  const movedReady = current.filter((v) => movable(v.status) && ordered.includes(v.id));
  const orderChanged = movedReady.map((v) => v.id).join() !== ordered.filter((x) => movedReady.some((v) => v.id === x)).join();
  if (opts.checkLock !== false && orderChanged && (s.state === "ACTIVE" || s.state === "PAUSED") && !s.reorderUnlocked)
    throw new HttpError(409, "Blok jest prowadzony - włącz zmianę kolejności, aby przestawić pozycje.");
  const removed = current.filter((v) => !ordered.includes(v.id));
  if (removed.some((v) => !movable(v.status))) throw new HttpError(409, "Przeprowadzonego głosowania nie usuwa się z serii.");
  if (removed.length) await tx.vote.updateMany({ where: { id: { in: removed.map((v) => v.id) } }, data: { seriesId: null, seriesPos: null } });
  for (const [i, vid] of ordered.entries()) await tx.vote.update({ where: { id: vid }, data: { seriesId: s.id, seriesPos: i + 1 } });
  return ordered;
}

/** Przeniesienie pozycji (z partią komisji) na wskazane miejsce tego samego albo innego bloku. */
export async function moveInBlocks(tx: Tx, from: SeriesRow, voteId: string, to: SeriesRow | null, index: number) {
  const cur = await blockVotes(tx, from.id);
  const v = cur.find((x) => x.id === voteId);
  if (!v) throw new HttpError(404, "Pozycja nie należy do tego bloku.");
  if (!movable(v.status)) throw new HttpError(409, "Przeprowadzonego głosowania nie przenosi się.");
  const group = v.batchId ? cur.filter((x) => x.batchId === v.batchId && movable(x.status)).map((x) => x.id) : [voteId];
  const rest = cur.map((x) => x.id).filter((x) => !group.includes(x));
  if (!to || to.id === from.id) {
    if (!to) return writeBlockOrder(tx, from, rest);
    const at = Math.max(0, Math.min(index, rest.length));
    return writeBlockOrder(tx, from, [...rest.slice(0, at), ...group, ...rest.slice(at)]);
  }
  if (to.kind !== "SERIES") throw new HttpError(400, "Przenosić można tylko do bloku głosowań.");
  if (to.meetingId !== from.meetingId) throw new HttpError(400, "Blok z innego posiedzenia.");
  await writeBlockOrder(tx, from, rest);
  const target = (await blockVotes(tx, to.id)).map((x) => x.id);
  const at = Math.max(0, Math.min(index, target.length));
  return writeBlockOrder(tx, to, [...target.slice(0, at), ...group, ...target.slice(at)]);
}
