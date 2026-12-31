import { prisma } from "@/lib/db";

/**
 * Karta uczestnika w głosowaniu ważonym (rozdz. 24): własna waga z migawki otwarcia i własny
 * podział głosów (tylko jawne - w tajnym treść głosu nie jest zapisywana).
 */
export async function myWeightCard(
  vote: { id: string; type: string; visibility: string; weighted: boolean; splitVoting: boolean },
  userId: string,
  ballot?: { splitYes: number | null; splitNo: number | null; splitAbstain: number | null; choice: string | null } | null,
) {
  if (!vote.weighted || vote.type !== "STANDARD") return { weighted: false, splitVoting: false, myWeight: null, mySplit: null };
  const row = await prisma.voteRoster.findFirst({ where: { voteId: vote.id, userId, hasVotingRight: true }, select: { weight: true } });
  const split = ballot && ballot.choice == null && (ballot.splitYes != null || ballot.splitNo != null || ballot.splitAbstain != null)
    ? { yes: ballot.splitYes ?? 0, no: ballot.splitNo ?? 0, abstain: ballot.splitAbstain ?? 0 }
    : null;
  return { weighted: true, splitVoting: vote.splitVoting, myWeight: row?.weight ?? 1, mySplit: vote.visibility === "OPEN" ? split : null };
}
