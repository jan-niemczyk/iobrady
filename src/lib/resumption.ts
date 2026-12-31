import type { Prisma, PrismaClient } from "@prisma/client";
import { audit } from "@/lib/audit";

type Db = PrismaClient | Prisma.TransactionClient;

interface Node { id: string; number: number | null; status: string; resultPassed: boolean | null; sourceVoteId: string | null; sourceKind: string | null; closedAt: Date | null }

/** Skuteczne rozstrzygnięcie: zamknięte głosowanie z rozstrzygnięciem (przy kworum). */
export const isDecisive = (v: { status: string; resultPassed: boolean | null }) => v.status === "CLOSED" && v.resultPassed != null;

export interface ResumptionState {
  rootId: string;
  /** Wszystkie głosowania łańcucha reasumpcji (źródło i reasumpcje, także nieskuteczne). */
  ids: string[];
  /** Głosowanie, którego wynik stosuje się do dalszych zależności (null - brak rozstrzygnięcia). */
  effectiveId: string | null;
  /** Niejednoznaczność: kilka skutecznych reasumpcji tego samego głosowania. */
  conflict: { sourceNumber: number | null; numbers: (number | null)[] } | null;
}

/**
 * Łańcuch reasumpcji od pierwotnego głosowania. Skuteczna jest najpóźniejsza w drzewie reasumpcja
 * z rozstrzygnięciem; przygotowana, usunięta, przerwana, anulowana albo bez kworum nie zastępuje
 * wcześniejszego wyniku. Dwie skuteczne gałęzie tego samego głosowania to konflikt (bez zmiany wyniku).
 */
export async function resumptionState(db: Db, voteId: string): Promise<ResumptionState> {
  const sel = { id: true, number: true, status: true, resultPassed: true, sourceVoteId: true, sourceKind: true, closedAt: true } as const;
  let cur = await db.vote.findUnique({ where: { id: voteId }, select: sel }) as Node | null;
  if (!cur) return { rootId: voteId, ids: [], effectiveId: null, conflict: null };
  const seen = new Set<string>([cur.id]);
  while (cur.sourceKind === "RESUMPTION" && cur.sourceVoteId && !seen.has(cur.sourceVoteId)) {
    const up = await db.vote.findUnique({ where: { id: cur.sourceVoteId }, select: sel }) as Node | null;
    if (!up) break;
    seen.add(up.id); cur = up;
  }
  const root = cur;
  // Drzewo reasumpcji (wszerz).
  const nodes = new Map<string, Node>([[root.id, root]]);
  const children = new Map<string, Node[]>();
  let frontier = [root.id];
  while (frontier.length) {
    const kids = await db.vote.findMany({ where: { sourceVoteId: { in: frontier }, sourceKind: "RESUMPTION" }, select: sel, orderBy: { createdAt: "asc" } }) as Node[];
    frontier = [];
    for (const k of kids) {
      if (nodes.has(k.id)) continue;
      nodes.set(k.id, k); frontier.push(k.id);
      children.set(k.sourceVoteId!, [...(children.get(k.sourceVoteId!) ?? []), k]);
    }
  }
  let conflict: ResumptionState["conflict"] = null;
  const eff = (n: Node): Node | null => {
    const found = (children.get(n.id) ?? []).map(eff).filter((x): x is Node => !!x);
    if (found.length > 1) {
      conflict ??= { sourceNumber: n.number, numbers: found.map((f) => f.number) };
      return isDecisive(n) ? n : null;
    }
    if (found.length === 1) return found[0];
    return isDecisive(n) ? n : null;
  };
  const e = eff(root);
  return { rootId: root.id, ids: [...nodes.keys()], effectiveId: e?.id ?? (isDecisive(root) ? root.id : null), conflict };
}

/**
 * Odświeża zależności po zmianie wyniku w łańcuchu reasumpcji (zamknięcie, korekta większości, usunięcie):
 * głosowanie końcowe projektu uchwały wskazuje skuteczne rozstrzygnięcie. Projekt z utworzoną uchwałą
 * nie zmienia się samoczynnie - rozbieżność trafia do dziennika.
 */
export async function refreshResumptionDependents(db: Db, voteId: string, userId: string | null) {
  const st = await resumptionState(db, voteId);
  if (st.ids.length < 2 && !st.ids.includes(voteId)) return st;
  if (st.conflict || !st.effectiveId) return st;
  const eff = await db.vote.findUnique({ where: { id: st.effectiveId }, select: { id: true, number: true, resultPassed: true, meetingId: true } });
  if (!eff || eff.resultPassed == null) return st;
  const drafts = await db.resolutionDraft.findMany({ where: { finalVoteId: { in: st.ids } }, select: { id: true, number: true, finalVoteId: true, status: true } });
  for (const d of drafts) {
    const status = eff.resultPassed ? "ADOPTED" : "REJECTED";
    if (d.finalVoteId === eff.id && d.status === status) continue;
    const res = await db.resolution.findUnique({ where: { draftId: d.id }, select: { id: true } });
    if (res) {
      if (d.status !== status) await audit({
        action: "RESUMPTION_CONFLICT",
        description: `Projekt ${d.number}: reasumpcja nr ${eff.number ?? "?"} zmienia rozstrzygnięcie, a uchwała jest już utworzona`,
        meetingId: eff.meetingId, userId: userId ?? undefined, metadata: { draftId: d.id, voteId: eff.id },
      }, db as Prisma.TransactionClient);
      continue;
    }
    await db.resolutionDraft.update({ where: { id: d.id }, data: { finalVoteId: eff.id, status } });
    await audit({
      action: "DRAFT_FINAL_VOTE_RESUMED",
      description: `Projekt ${d.number}: głosowanie końcowe nr ${eff.number ?? "?"} (reasumpcja)`,
      meetingId: eff.meetingId, userId: userId ?? undefined, metadata: { draftId: d.id, voteId: eff.id, previousVoteId: d.finalVoteId },
    }, db as Prisma.TransactionClient);
  }
  return st;
}
