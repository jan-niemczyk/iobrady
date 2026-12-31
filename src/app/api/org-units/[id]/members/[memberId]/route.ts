import { isEnabled } from "@/lib/features";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { weightSchema } from "@/lib/weightedVotes";
import { validationError } from "@/lib/http";
import { audit } from "@/lib/audit";

const dateish = z.string().max(40).optional().nullable().refine((v) => !v || !isNaN(new Date(v).getTime()), "Nieprawidłowa data.");
const schema = z.object({
  functionName: z.string().trim().max(120).optional().nullable(),
  defaultVotingRight: z.boolean().optional(),
  validFrom: dateish,
  validTo: dateish,
  /** Zastępca miejsca członka tej grupy (userId członka; null - bez zastępstwa). */
  deputyForUserId: z.string().max(64).nullable().optional(),
  /** Reprezentowany podmiot miejsca (opcjonalny). */
  representedEntity: z.string().trim().max(200).nullable().optional(),
  /** Rozdz. 24: waga głosu członka (moduł „Głosy ważone”). */
  voteWeight: weightSchema.optional(),
});

async function load(id: string, memberId: string) {
  const m = await prisma.orgUnitMember.findUnique({ where: { id: memberId }, include: { orgUnit: { select: { name: true } }, user: { select: { firstName: true, lastName: true } } } });
  return m && m.orgUnitId === id ? m : null;
}

/** Zmiana funkcji, domyślnego prawa głosu albo okresu członkostwa (zakończenie = data „do"). */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string; memberId: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });
  const { id, memberId } = await ctx.params;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return validationError(parsed.error);
  const m = await load(id, memberId);
  if (!m) return new NextResponse("Nie znaleziono członkostwa", { status: 404 });
  const d = parsed.data;
  const validFrom = d.validFrom === undefined ? m.validFrom : d.validFrom ? new Date(d.validFrom) : null;
  const validTo = d.validTo === undefined ? m.validTo : d.validTo ? new Date(d.validTo) : null;
  if (validFrom && validTo && validTo < validFrom) return new NextResponse("Data końca członkostwa jest wcześniejsza niż początku.", { status: 400 });
  if (d.voteWeight !== undefined && d.voteWeight !== m.voteWeight && !(await isEnabled("weightedVotes"))) return NextResponse.json({ error: "Funkcja „Głosy ważone” jest wyłączona." }, { status: 403 });
  if (d.deputyForUserId && !(await isEnabled("deputies"))) return NextResponse.json({ error: "Funkcja „Zastępstwa i upoważnienia” jest wyłączona." }, { status: 403 });
  if (d.deputyForUserId && !(await prisma.orgUnit.findUnique({ where: { id }, select: { allowDeputies: true } }))?.allowDeputies)
    return NextResponse.json({ error: "Ten organ nie dopuszcza stałych zastępców." }, { status: 409 });
  if (d.deputyForUserId) {
    if (d.deputyForUserId === m.userId) return NextResponse.json({ error: "Osoba nie może zastępować samej siebie." }, { status: 400 });
    const [target, other, mine] = await Promise.all([
      prisma.orgUnitMember.findFirst({ where: { orgUnitId: id, userId: d.deputyForUserId }, select: { deputyForUserId: true } }),
      prisma.orgUnitMember.findFirst({ where: { orgUnitId: id, deputyForUserId: d.deputyForUserId, NOT: { id: memberId } }, select: { id: true } }),
      prisma.orgUnitMember.findFirst({ where: { orgUnitId: id, deputyForUserId: m.userId }, select: { id: true } }),
    ]);
    if (!target) return NextResponse.json({ error: "Zastępować można członka tej grupy." }, { status: 400 });
    if (target.deputyForUserId) return NextResponse.json({ error: "Wskazana osoba sama jest zastępcą." }, { status: 409 });
    if (other) return NextResponse.json({ error: "To miejsce ma już zastępcę." }, { status: 409 });
    if (mine) return NextResponse.json({ error: "Ta osoba ma własnego zastępcę." }, { status: 409 });
  }
  await prisma.$transaction(async (tx) => {
    await tx.orgUnitMember.update({
      where: { id: memberId },
      data: {
        ...(d.functionName !== undefined ? { functionName: d.functionName || null } : {}),
        ...(d.defaultVotingRight !== undefined ? { defaultVotingRight: d.defaultVotingRight } : {}),
        ...(d.deputyForUserId !== undefined ? { deputyForUserId: d.deputyForUserId } : {}),
        ...(d.representedEntity !== undefined ? { representedEntity: d.representedEntity || null } : {}),
        ...(d.voteWeight !== undefined ? { voteWeight: d.voteWeight } : {}),
        validFrom, validTo,
      },
    });
    await audit({ action: "ORG_UNIT_CHANGED", description: `Zmieniono członkostwo: ${m.user.lastName} ${m.user.firstName} w „${m.orgUnit.name}”`, userId: session.user.id, metadata: { orgUnitId: id, memberId, changes: d } }, tx);
  });
  return NextResponse.json({ ok: true });
}

/**
 * Usunięcie wpisu członkostwa (np. pomyłka). Zakończenie członkostwa z zachowaniem historii to
 * PATCH z datą „do". Zapisane posiedzenia i wyniki nie są zmieniane.
 */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string; memberId: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });
  const { id, memberId } = await ctx.params;
  const m = await load(id, memberId);
  if (!m) return new NextResponse("Nie znaleziono członkostwa", { status: 404 });
  await prisma.$transaction(async (tx) => {
    await tx.orgUnitMember.delete({ where: { id: memberId } });
    await audit({ action: "ORG_UNIT_CHANGED", description: `Usunięto wpis członkostwa: ${m.user.lastName} ${m.user.firstName} w „${m.orgUnit.name}”`, userId: session.user.id, metadata: { orgUnitId: id, memberId } }, tx);
  });
  return NextResponse.json({ ok: true });
}
