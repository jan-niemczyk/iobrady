import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { majorityThreshold, voteBases } from "@/lib/voteBases";
import { electionState, type AdvanceRule, type ElectionState } from "@/lib/electionRounds";

type Db = Prisma.TransactionClient | typeof prisma;

const voteSelect = {
  id: true, number: true, status: true, roundKind: true, seriesPos: true, createdAt: true, type: true,
  majorityKind: true, majorityBase: true, resultCastCount: true,
  resultEligibleCount: true, resultPresentCount: true, resultFullBodyCount: true, resultFullBodyPresent: true, exclusionsReduceBase: true,
  options: { orderBy: { order: "asc" as const }, select: { label: true, resultCount: true } },
} satisfies Prisma.VoteSelect;

/** Stan wyborów serii: wybrani, pozostałe miejsca, wynik tur i propozycja kolejnej tury. */
export async function seriesElection(db: Db, seriesId: string): Promise<ElectionState | null> {
  const s = await db.voteSeries.findUnique({
    where: { id: seriesId },
    include: { votes: { orderBy: [{ seriesPos: "asc" }, { createdAt: "asc" }], select: voteSelect } },
  });
  if (!s || s.kind !== "ELECTION") return null;
  return electionState(
    { seats: s.seats ?? 1, advanceRule: (["ALL", "DROP_LAST", "TOP"].includes(s.advanceRule) ? s.advanceRule : "ALL") as AdvanceRule, advanceTop: s.advanceTop, withdrawn: s.withdrawn },
    s.votes.filter((v) => v.type === "LIST").map((v) => ({
      voteId: v.id, number: v.number, status: v.status, roundKind: v.roundKind,
      threshold: v.status === "CLOSED" ? majorityThreshold(v.majorityKind, v.majorityBase, voteBases(v), v.resultCastCount ?? 0) : null,
      options: v.options.map((o) => ({ label: o.label, yes: o.resultCount ?? 0 })),
    })),
  );
}

/** Kolejna pozycja w serii. */
export async function nextSeriesPos(db: Db, seriesId: string): Promise<number> {
  const last = await db.vote.findFirst({ where: { seriesId }, orderBy: { seriesPos: "desc" }, select: { seriesPos: true } });
  return (last?.seriesPos ?? 0) + 1;
}
