import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { dayOf, termUsage, toDateColumn } from "@/lib/terms";
import { checkTerm, termSchema } from "@/lib/termAdmin";

/**
 * PATCH - korekta nazwy lub dat. Wpisy już przypisane nie są przenoszone (przypisanie utrwalone
 * przy wpisie); numery i adresy pozostają bez zmian.
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string; termId: string }> }) {
  return guarded("term PATCH", async () => {
    const session = await requireOperator();
    const { id, termId } = await ctx.params;
    const cur = await prisma.orgUnitTerm.findFirst({ where: { id: termId, orgUnitId: id } });
    if (!cur) throw new HttpError(404, "Nie znaleziono kadencji.");
    const parsed = termSchema.partial().safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const next = {
      label: parsed.data.label ?? cur.label,
      startsOn: parsed.data.startsOn ?? dayOf(cur.startsOn)!,
      endsOn: parsed.data.endsOn !== undefined ? parsed.data.endsOn : dayOf(cur.endsOn),
    };
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`terms:${id}`}))`;
      await checkTerm(id, next, termId);
      await tx.orgUnitTerm.update({ where: { id: termId }, data: { label: next.label, startsOn: toDateColumn(next.startsOn), endsOn: next.endsOn ? toDateColumn(next.endsOn) : null } });
      await audit({ action: "TERM_CHANGED", description: `Zmieniono kadencję „${next.label}” (${next.startsOn} - ${next.endsOn ?? "bez daty końca"})`, userId: session.user.id, metadata: { orgUnitId: id, termId, before: { label: cur.label, startsOn: dayOf(cur.startsOn), endsOn: dayOf(cur.endsOn) } } }, tx);
    });
    return NextResponse.json({ ok: true });
  });
}

/** DELETE - tylko kadencja bez wpisów i uprawnień. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string; termId: string }> }) {
  return guarded("term DELETE", async () => {
    const session = await requireOperator();
    const { id, termId } = await ctx.params;
    const cur = await prisma.orgUnitTerm.findFirst({ where: { id: termId, orgUnitId: id } });
    if (!cur) throw new HttpError(404, "Nie znaleziono kadencji.");
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`terms:${id}`}))`;
      const u = await termUsage(tx, termId);
      if (u.total > 0) throw new HttpError(409, `Kadencja jest używana: wpisy ${u.inquiries + u.drafts + u.resolutions}, uprawnienia ${u.grants}. Nie można jej usunąć.`);
      await tx.orgUnitTerm.delete({ where: { id: termId } });
      await audit({ action: "TERM_CHANGED", description: `Usunięto kadencję „${cur.label}”`, userId: session.user.id, metadata: { orgUnitId: id, termId } }, tx);
    });
    return NextResponse.json({ ok: true });
  });
}
