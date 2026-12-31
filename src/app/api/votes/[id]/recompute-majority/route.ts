import { auth } from "@/lib/auth";
import { recomputeIrrelevance } from "@/lib/irrelevance";
import { refreshResumptionDependents } from "@/lib/resumption";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { audit } from "@/lib/audit";
import { NextResponse } from "next/server";
import { evaluateMajority } from "@/lib/majority";
import { voteBases } from "@/lib/voteBases";
import { z } from "zod";
import { readResultWeights } from "@/lib/weightedVotes";
import type { Prisma } from "@prisma/client";

const schema = z.object({
  majorityKind: z.enum(["SIMPLE", "ABSOLUTE", "QUALIFIED_TWO_THIRDS", "QUALIFIED_THREE_FIFTHS"]),
  majorityBase: z.enum(["OF_VOTERS", "OF_PRESENT", "OF_FULL_BODY"]).optional(),
});

/**
 * Ponowne przeliczenie wyniku głosowania po korekcie błędnie zadeklarowanej większości.
 * Zmienia majorityKind/Base i na nowo wyznacza resultPassed z zachowanych liczników.
 * Zgodne z pierwotną specyfikacją (możliwość korekty deklarowanej większości).
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR")
    return new NextResponse("Unauthorized", { status: 401 });

  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(body);
  if (!parsed.success) return new NextResponse("Bad request", { status: 400 });

  const vote = await prisma.vote.findUnique({ where: { id } });
  if (!vote) return new NextResponse("Not found", { status: 404 });
  if (vote.status !== "CLOSED")
    return new NextResponse("Można przeliczyć tylko zamknięte głosowanie", { status: 400 });
  if (vote.type !== "STANDARD")
    return new NextResponse("Przeliczenie dotyczy głosowań standardowych", { status: 400 });

  const majorityKind = parsed.data.majorityKind;
  const majorityBase = parsed.data.majorityBase ?? vote.majorityBase;

  const bases = voteBases(vote);
  const yes = vote.resultYes ?? 0;
  const no = vote.resultNo ?? 0;
  const abstain = vote.resultAbstain ?? 0;

  // Rozdz. 24: głosowanie ważone z większością od wag - przeliczenie z zachowanych sum wag.
  const rw = vote.weighted ? readResultWeights(vote.resultWeights) : null;
  const byWeight = !!rw && rw.majorityByWeight;
  const m = byWeight
    ? evaluateMajority(majorityKind, majorityBase, { yes: rw.yes, no: rw.no, abstain: rw.abstain, presentCount: rw.fullBodyPresent, eligibleCount: rw.fullBody })
    : evaluateMajority(majorityKind, majorityBase, { yes, no, abstain, presentCount: bases.present, eligibleCount: bases.fullBody });
  const rwNext = rw ? { ...rw, threshold: majorityKind === "SIMPLE" ? null : byWeight ? m.threshold : evaluateMajority(majorityKind, majorityBase, { yes, no, abstain, presentCount: bases.present, eligibleCount: bases.fullBody }).threshold } : null;

  // Kworum oceniane osobno: bez kworum korekta większości zmienia tylko wynik arytmetyczny.
  const passed = vote.resultQuorumMet === false ? null : m.passed;
  // Historia korekt: poprzednie i nowe parametry oraz wynik (głosowanie nie jest nadpisywane bez śladu).
  const actor = await prisma.user.findUnique({ where: { id: session.user.id }, select: { firstName: true, lastName: true } });
  await prisma.$transaction(async (tx) => {
    await tx.vote.update({
      where: { id },
      data: { majorityKind, majorityBase, resultArithmetic: m.passed, resultPassed: passed, ...(rwNext ? { resultWeights: rwNext as unknown as Prisma.InputJsonValue } : {}) },
    });
    await tx.voteCorrection.create({ data: {
      voteId: id, kind: "MAJORITY", userId: session.user.id, userName: actor ? `${actor.firstName} ${actor.lastName}`.trim() : null,
      before: { majorityKind: vote.majorityKind, majorityBase: vote.majorityBase, resultPassed: vote.resultPassed, resultArithmetic: vote.resultArithmetic },
      after: { majorityKind, majorityBase, resultPassed: passed, resultArithmetic: m.passed, base: { ...bases } },
    } });
  });
  await refreshResumptionDependents(prisma, id, session.user.id);
  await recomputeIrrelevance(prisma, vote.meetingId, session.user.id);

  await audit({
    action: "VOTE_MAJORITY_RECOMPUTED",
    description: `Przeliczono większość głosowania (${majorityKind})`,
    meetingId: vote.meetingId, userId: session.user.id,
    metadata: { voteId: id, majorityKind, majorityBase, passed, arithmetic: m.passed, previous: { majorityKind: vote.majorityKind, majorityBase: vote.majorityBase, passed: vote.resultPassed } },
  });

  publishToMeeting(vote.meetingId, { type: "meeting.updated" });
  return NextResponse.json({ ok: true, passed });
}
