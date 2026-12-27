import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator, requireRegistersEnabled } from "@/lib/registers";

const schema = z.object({
  orgUnitId: z.string().max(64),
  decision: z.enum(["POSITIVE", "NEGATIVE", "OTHER"]),
  yes: z.number().int().min(0).max(10000).nullable().optional(),
  no: z.number().int().min(0).max(10000).nullable().optional(),
  abstain: z.number().int().min(0).max(10000).nullable().optional(),
  content: z.string().trim().max(20_000).nullable().optional(),
  opinionDate: z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s))),
  targetAgendaItemId: z.string().max(64).nullable().optional(),
});

/** POST - opinia wpisana ręcznie (np. komisja głosowała poza aplikacją). */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("draft opinion POST", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Uzupełnij organ, rozstrzygnięcie i datę opinii.");
    const p = parsed.data;
    const d = await prisma.resolutionDraft.findUnique({ where: { id }, select: { number: true } });
    if (!d) throw new HttpError(404, "Nie znaleziono projektu.");
    if (p.targetAgendaItemId) {
      const t = await prisma.agendaItem.findUnique({ where: { id: p.targetAgendaItemId }, select: { resolutionDraftId: true } });
      if (t?.resolutionDraftId !== id) throw new HttpError(400, "Punkt docelowy nie dotyczy tego projektu.");
    }
    const o = await prisma.committeeOpinion.create({
      data: { draftId: id, orgUnitId: p.orgUnitId, decision: p.decision, yes: p.yes ?? null, no: p.no ?? null, abstain: p.abstain ?? null, content: p.content || null, opinionDate: new Date(p.opinionDate), targetAgendaItemId: p.targetAgendaItemId ?? null, createdById: session.user.id },
    });
    await audit({ action: "RESOLUTION_REGISTER", description: `Projekt nr ${d.number}: wpisano opinię komisji`, userId: session.user.id, metadata: { opinionId: o.id } });
    return NextResponse.json({ ok: true, id: o.id });
  });
}
