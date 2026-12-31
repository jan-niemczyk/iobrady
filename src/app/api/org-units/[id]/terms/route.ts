import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { dayOf, localDay, termContains, termUsage, toDateColumn } from "@/lib/terms";
import { checkTerm, termSchema } from "@/lib/termAdmin";

/** GET - kadencje organu z oznaczeniem bieżącej i liczbą powiązanych wpisów. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("terms GET", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const today = localDay(new Date());
    const terms = await prisma.orgUnitTerm.findMany({ where: { orgUnitId: id }, orderBy: { startsOn: "asc" } });
    const unit = await prisma.orgUnit.findUnique({ where: { id }, select: { termNumbering: true } });
    if (!unit) throw new HttpError(404, "Nie znaleziono grupy.");
    return NextResponse.json({
      termNumbering: unit.termNumbering,
      terms: await Promise.all(terms.map(async (t) => ({
        id: t.id, label: t.label, startsOn: dayOf(t.startsOn), endsOn: dayOf(t.endsOn),
        current: termContains(t, today), upcoming: dayOf(t.startsOn)! > today,
        usage: await termUsage(prisma, t.id),
      }))),
    });
  });
}

/** POST - nowa kadencja (także kolejna, przygotowana z wyprzedzeniem). Nie zmienia numeracji ani praw. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("terms POST", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = termSchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const d = parsed.data;
    const unit = await prisma.orgUnit.findUnique({ where: { id }, select: { name: true } });
    if (!unit) throw new HttpError(404, "Nie znaleziono grupy.");
    const t = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`terms:${id}`}))`;
      await checkTerm(id, d);
      const t = await tx.orgUnitTerm.create({ data: { orgUnitId: id, label: d.label, startsOn: toDateColumn(d.startsOn), endsOn: d.endsOn ? toDateColumn(d.endsOn) : null, createdById: session.user.id } });
      await audit({ action: "TERM_CHANGED", description: `Dodano kadencję „${d.label}” organu „${unit.name}” (${d.startsOn} - ${d.endsOn ?? "bez daty końca"})`, userId: session.user.id, metadata: { orgUnitId: id, termId: t.id } }, tx);
      return t;
    });
    return NextResponse.json({ ok: true, id: t.id });
  });
}
