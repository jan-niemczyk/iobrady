import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { organName, requireOperator, requireRegistersEnabled, scopeFor, takeNumber } from "@/lib/registers";

/** Numer posiedzenia do numeru uchwały: sam numer (np. "XII" z "XII/2026"), bez roku. */
function sessionNumber(raw: string | null): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  return s.split(/[/\s]/)[0] || null;
}

/**
 * POST - wpis w rejestrze uchwał z przyjętego projektu: numer nadawany teraz, tytuł, organ,
 * data, posiedzenie i głosowanie przejmowane z projektu i głosowania końcowego. Ponowienie
 * (także równoczesne) zwraca istniejący wpis - bez duplikatu i bez zużycia kolejnego numeru.
 * Utworzenie wpisu nie oznacza publikacji.
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("resolution from draft", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const out = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`resolution-from:${id}`}))`;
      const existing = await tx.resolution.findUnique({ where: { draftId: id } });
      if (existing) return { res: existing, created: false };
      const d = await tx.resolutionDraft.findUnique({ where: { id } });
      if (!d) throw new HttpError(404, "Nie znaleziono projektu.");
      if (d.status !== "ADOPTED" || !d.finalVoteId) throw new HttpError(409, "Uchwałę tworzy się z projektu przyjętego w głosowaniu końcowym.");
      const vote = await tx.vote.findUnique({ where: { id: d.finalVoteId }, select: { id: true, closedAt: true, meeting: { select: { id: true, number: true } } } });
      if (!vote?.closedAt) throw new HttpError(409, "Głosowanie końcowe nie jest zamknięte.");
      const scope = await scopeFor(tx, "RESOLUTION", d.orgUnitId, vote.closedAt);
      const organ = await organName(tx, d.orgUnitId);
      const { seq, number } = await takeNumber(tx, "RESOLUTION", scope, { organ: organ.short ?? organ.name, posiedzenie: sessionNumber(vote.meeting.number) });
      const res = await tx.resolution.create({
        data: {
          draftId: id, orgUnitId: d.orgUnitId, number, seq, period: scope.period, year: scope.year, term: scope.term,
          title: d.title, adoptedAt: vote.closedAt, meetingId: vote.meeting.id, voteId: vote.id, createdById: session.user.id,
        },
      });
      await audit({ action: "RESOLUTION_REGISTER", description: `Utworzono uchwałę nr ${number} z projektu nr ${d.number}`, userId: session.user.id, metadata: { resolutionId: res.id, draftId: id } }, tx);
      return { res, created: true };
    });
    return NextResponse.json({ ok: true, id: out.res.id, number: out.res.number, created: out.created });
  });
}
