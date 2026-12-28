import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { guarded } from "@/lib/routeGuard";
import { requireOperator } from "@/lib/registers";
import { comparePl } from "@/lib/sortPl";

/**
 * GET - podpowiedzi dla referenta, wnioskodawcy i komisji opiniującej: osoby z systemu, kontakty,
 * grupy organizacyjne i wartości wpisane wcześniej w porządkach. Wpis ręczny pozostaje możliwy.
 */
export async function GET() {
  return guarded("agenda dictionary", async () => {
    await requireOperator();
    const [users, contacts, units, used] = await Promise.all([
      prisma.user.findMany({ where: { active: true }, select: { firstName: true, lastName: true } }),
      prisma.contact.findMany({ where: { active: true }, select: { name: true, functionTitle: true } }),
      prisma.orgUnit.findMany({ where: { active: true }, select: { name: true } }),
      prisma.agendaItem.findMany({ where: { OR: [{ presenter: { not: null } }, { proposer: { not: null } }, { committee: { not: null } }] }, select: { presenter: true, proposer: true, committee: true }, orderBy: { id: "desc" }, take: 3000 }),
    ]);
    const uniq = (a: (string | null | undefined)[]) => [...new Set(a.map((x) => x?.trim()).filter((x): x is string => !!x))].sort(comparePl).slice(0, 800);
    return NextResponse.json({
      people: uniq([...users.map((u) => `${u.firstName} ${u.lastName}`), ...contacts.map((c) => c.functionTitle || c.name), ...contacts.map((c) => c.name), ...used.map((u) => u.presenter), ...used.map((u) => u.proposer)]),
      units: uniq([...units.map((u) => u.name), ...used.map((u) => u.committee)]),
    });
  });
}
