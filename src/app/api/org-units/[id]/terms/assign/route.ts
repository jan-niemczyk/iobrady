import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { localDay, termContains, termsOf } from "@/lib/terms";

/**
 * POST - przypisanie starszych wpisów organu bez kadencji według ich dat (decyzja operatora).
 * `apply: false` zwraca tylko liczby. Nie zmienia numerów ani wpisów już przypisanych.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("terms assign", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const apply = z.object({ apply: z.boolean().default(false) }).parse(await req.json().catch(() => ({}))).apply;
    const terms = await termsOf(prisma, id);
    if (!terms.length) throw new HttpError(409, "Organ nie ma kadencji.");
    const pick = (at: Date | null) => (at ? terms.find((t) => termContains(t, localDay(at)))?.id ?? null : null);
    const [inq, drafts, res] = await Promise.all([
      prisma.inquiryCase.findMany({ where: { orgUnitId: id, termId: null }, select: { id: true, receivedAt: true, submittedAt: true } }),
      prisma.resolutionDraft.findMany({ where: { orgUnitId: id, termId: null }, select: { id: true, submittedAt: true } }),
      prisma.resolution.findMany({ where: { orgUnitId: id, termId: null }, select: { id: true, adoptedAt: true } }),
    ]);
    const plan = {
      inquiries: inq.map((c) => ({ id: c.id, termId: pick(c.receivedAt ?? c.submittedAt) })).filter((x) => x.termId),
      drafts: drafts.map((c) => ({ id: c.id, termId: pick(c.submittedAt) })).filter((x) => x.termId),
      resolutions: res.map((c) => ({ id: c.id, termId: pick(c.adoptedAt) })).filter((x) => x.termId),
    };
    const counts = {
      inquiries: plan.inquiries.length, drafts: plan.drafts.length, resolutions: plan.resolutions.length,
      remaining: inq.length + drafts.length + res.length - plan.inquiries.length - plan.drafts.length - plan.resolutions.length,
    };
    if (apply && counts.inquiries + counts.drafts + counts.resolutions > 0) {
      await prisma.$transaction(async (tx) => {
        for (const x of plan.inquiries) await tx.inquiryCase.updateMany({ where: { id: x.id, termId: null }, data: { termId: x.termId } });
        for (const x of plan.drafts) await tx.resolutionDraft.updateMany({ where: { id: x.id, termId: null }, data: { termId: x.termId } });
        for (const x of plan.resolutions) await tx.resolution.updateMany({ where: { id: x.id, termId: null }, data: { termId: x.termId } });
        await audit({ action: "TERM_CHANGED", description: `Przypisano kadencje wpisom według dat: interpelacje i zapytania ${counts.inquiries}, projekty ${counts.drafts}, uchwały ${counts.resolutions}`, userId: session.user.id, metadata: { orgUnitId: id, counts } }, tx);
      });
    }
    return NextResponse.json({ ok: true, applied: apply, ...counts });
  });
}
