import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator, requireRegistersEnabled } from "@/lib/registers";

const schema = z.object({
  /** Zastąpienie wynikiem innego głosowania (ręczne wskazanie, bez reasumpcji). */
  voteId: z.string().max(64).optional(),
  targetAgendaItemId: z.string().max(64).nullable().optional(),
  content: z.string().trim().max(20_000).nullable().optional(),
  /** Wycofanie opinii (zostaje w historii). */
  withdraw: z.boolean().optional(),
});

/**
 * PATCH - zmiana opinii: powstaje nowy wpis, a dotychczasowy zostaje w historii jako zastąpiony.
 * Wycofanie oznacza wpis jako zastąpiony bez następcy.
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("opinion PATCH", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const p = parsed.data;
    const out = await prisma.$transaction(async (tx) => {
      const o = await tx.committeeOpinion.findUnique({ where: { id }, include: { draft: { select: { number: true } } } });
      if (!o) throw new HttpError(404, "Nie znaleziono opinii.");
      if (o.supersededById || o.supersededAt) throw new HttpError(409, "Opinia została już zastąpiona albo wycofana.");
      if (p.withdraw) {
        await tx.committeeOpinion.update({ where: { id }, data: { supersededAt: new Date() } });
        await audit({ action: "RESOLUTION_REGISTER", description: `Projekt nr ${o.draft.number}: wycofano opinię komisji`, userId: session.user.id, metadata: { opinionId: id } }, tx);
        return null;
      }
      let opinionDate = o.opinionDate;
      if (p.voteId && p.voteId !== o.voteId) {
        const v = await tx.vote.findUnique({ where: { id: p.voteId }, select: { status: true, closedAt: true } });
        if (!v || v.status !== "CLOSED" || !v.closedAt) throw new HttpError(409, "Wskaż zamknięte głosowanie.");
        opinionDate = v.closedAt;
      }
      const next = await tx.committeeOpinion.create({
        data: {
          draftId: o.draftId, orgUnitId: o.orgUnitId, voteId: p.voteId ?? o.voteId,
          decision: p.voteId ? null : o.decision, yes: p.voteId ? null : o.yes, no: p.voteId ? null : o.no, abstain: p.voteId ? null : o.abstain,
          content: p.content !== undefined ? p.content || null : o.content,
          targetAgendaItemId: p.targetAgendaItemId !== undefined ? p.targetAgendaItemId : o.targetAgendaItemId,
          opinionDate, createdById: session.user.id,
        },
      });
      await tx.committeeOpinion.update({ where: { id }, data: { supersededById: next.id, supersededAt: new Date() } });
      await audit({ action: "RESOLUTION_REGISTER", description: `Projekt nr ${o.draft.number}: zmieniono opinię komisji`, userId: session.user.id, metadata: { opinionId: next.id, previous: id } }, tx);
      return next.id;
    });
    return NextResponse.json({ ok: true, id: out });
  });
}
