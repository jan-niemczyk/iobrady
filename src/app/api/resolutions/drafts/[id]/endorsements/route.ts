import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator, requireRegistersEnabled } from "@/lib/registers";
import { ENDORSEMENT_KIND } from "@/lib/registerDraft";

type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  kind: z.enum(["ACCEPTANCE", "LEGAL", "FINANCIAL", "OTHER"]),
  person: z.string().trim().min(1, "Podaj, kto.").max(300),
  date: z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s)), "Nieprawidłowa data."),
  note: z.string().trim().max(2000).nullable().optional(),
});

/** POST - odnotowanie akceptacji, opinii prawnej, kontrasygnaty lub innej czynności (bez obiegu). */
export async function POST(req: Request, ctx: Ctx) {
  return guarded("endorsement POST", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const d = await prisma.resolutionDraft.findUnique({ where: { id }, select: { number: true } });
    if (!d) throw new HttpError(404, "Nie znaleziono projektu.");
    const e = await prisma.draftEndorsement.create({ data: { draftId: id, kind: parsed.data.kind, person: parsed.data.person, date: new Date(parsed.data.date), note: parsed.data.note || null, createdById: session.user.id } });
    await audit({ action: "RESOLUTION_REGISTER", description: `Projekt nr ${d.number}: odnotowano ${ENDORSEMENT_KIND[e.kind]} (${e.person})`, userId: session.user.id, metadata: { draftId: id, endorsementId: e.id } });
    return NextResponse.json({ ok: true, id: e.id });
  });
}

/** DELETE ?eid= - usunięcie odnotowania. */
export async function DELETE(req: Request, ctx: Ctx) {
  return guarded("endorsement DELETE", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const eid = new URL(req.url).searchParams.get("eid") ?? "";
    const e = await prisma.draftEndorsement.findFirst({ where: { id: eid, draftId: id }, include: { draft: { select: { number: true } } } });
    if (!e) throw new HttpError(404, "Nie znaleziono wpisu.");
    await prisma.draftEndorsement.delete({ where: { id: e.id } });
    await audit({ action: "RESOLUTION_REGISTER", description: `Projekt nr ${e.draft.number}: usunięto odnotowanie (${ENDORSEMENT_KIND[e.kind]}, ${e.person})`, userId: session.user.id, metadata: { draftId: id } });
    return NextResponse.json({ ok: true });
  });
}
