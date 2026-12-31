import { NextResponse } from "next/server";
import { baseOf, conflictResponse, isVersionConflict, versionWhere } from "@/lib/editVersion";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { DRAFT_STATUS_LABEL, renumber, requireOperator, requireRegistersEnabled } from "@/lib/registers";
import { loadDraftView } from "@/lib/registerDraft";
import { deleteAttachmentFile } from "@/lib/attachments";

type Ctx = { params: Promise<{ id: string }> };

/** GET - projekt z wersjami, skierowaniami, punktami posiedzeń, głosowaniami, opiniami i uchwałą. */
export async function GET(_req: Request, ctx: Ctx) {
  return guarded("draft GET", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    return NextResponse.json(await loadDraftView(id));
  });
}

const date = z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s)), "Nieprawidłowa data.");
const schema = z.object({
  fields: z.object({
    title: z.string().trim().min(1).max(1000).optional(),
    proposer: z.string().trim().min(1).max(300).optional(),
    presenter: z.string().trim().max(300).nullable().optional(),
    submittedAt: date.optional(),
    content: z.string().max(500_000).optional(),
    justification: z.string().max(500_000).optional(),
  }).optional(),
  referTo: z.array(z.string().max(64)).max(30).optional(),
  status: z.enum(["REGISTERED", "REFERRED", "PENDING", "WITHDRAWN"]).optional(),
  finalVoteId: z.string().max(64).nullable().optional(),
  number: z.object({ seq: z.number().int().min(1).max(1_000_000), reason: z.string().trim().max(500).optional().default("") }).optional(),
});

export async function PATCH(req: Request, ctx: Ctx) {
  return guarded("draft PATCH", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const body = await req.json().catch(() => ({}));
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const p = parsed.data;
    const base = baseOf(body);
    try {
    await prisma.$transaction(async (tx) => {
      const d = await tx.resolutionDraft.findUnique({ where: { id }, include: { referrals: true } });
      if (!d) throw new HttpError(404, "Nie znaleziono projektu.");
      const log = (description: string) => audit({ action: "RESOLUTION_REGISTER", description: `Projekt nr ${d.number}: ${description}`, userId: session.user.id, metadata: { draftId: id } }, tx);

      if (p.fields) {
        const f = p.fields;
        const textChanged = (f.title !== undefined && f.title !== d.title) || (f.content !== undefined && f.content !== d.content) || (f.justification !== undefined && f.justification !== d.justification);
        const version = textChanged ? d.version + 1 : d.version;
        await tx.resolutionDraft.update({
          where: { id, ...versionWhere(base) },
          data: {
            ...(f.title !== undefined && { title: f.title }), ...(f.proposer !== undefined && { proposer: f.proposer }),
            ...(f.presenter !== undefined && { presenter: f.presenter || null }), ...(f.submittedAt !== undefined && { submittedAt: new Date(f.submittedAt) }),
            ...(f.content !== undefined && { content: f.content }), ...(f.justification !== undefined && { justification: f.justification }),
            version,
          },
        });
        // Nowa wersja treści: głosowania zachowują wskazanie wersji, którą rozpatrywały.
        if (textChanged) {
          await tx.resolutionDraftVersion.create({ data: { draftId: id, version, title: f.title ?? d.title, content: f.content ?? d.content, justification: f.justification ?? d.justification, createdById: session.user.id } });
          await log(`nowa wersja treści (${version})`);
        } else await log("zmiana danych");
      }
      if (p.referTo) {
        const want = [...new Set(p.referTo)];
        await tx.resolutionReferral.deleteMany({ where: { draftId: id, orgUnitId: { notIn: want } } });
        for (const orgUnitId of want) await tx.resolutionReferral.upsert({ where: { draftId_orgUnitId: { draftId: id, orgUnitId } }, create: { draftId: id, orgUnitId }, update: {} });
        if (d.status === "REGISTERED" && want.length) await tx.resolutionDraft.update({ where: { id }, data: { status: "REFERRED" } });
        await log(`skierowanie do komisji (${want.length})`);
      }
      if (p.status) {
        if (d.status === "ADOPTED" || d.status === "REJECTED") throw new HttpError(409, "Projekt jest rozstrzygnięty - stan wynika z głosowania końcowego.");
        await tx.resolutionDraft.update({ where: { id }, data: { status: p.status, withdrawnAt: p.status === "WITHDRAWN" ? new Date() : null } });
        await log(`stan: ${DRAFT_STATUS_LABEL[p.status]}`);
      }
      if (p.finalVoteId !== undefined) {
        if (p.finalVoteId === null) {
          const res = await tx.resolution.findUnique({ where: { draftId: id } });
          if (res) throw new HttpError(409, "Do projektu utworzono uchwałę - głosowania końcowego nie można odłączyć.");
          await tx.resolutionDraft.update({ where: { id }, data: { finalVoteId: null, status: "PENDING" } });
          await log("odłączono głosowanie końcowe");
        } else {
          const v = await tx.vote.findUnique({ where: { id: p.finalVoteId }, select: { status: true, resultPassed: true, number: true, meeting: { select: { isRehearsal: true } } } });
          if (v?.meeting.isRehearsal) throw new HttpError(409, "Próba posiedzenia nie zmienia rejestrów projektów i uchwał.");
          if (!v || v.status !== "CLOSED" || v.resultPassed == null) throw new HttpError(409, "Głosowanie końcowe musi być zamknięte i rozstrzygnięte.");
          await tx.resolutionDraft.update({ where: { id }, data: { finalVoteId: p.finalVoteId, status: v.resultPassed ? "ADOPTED" : "REJECTED" } });
          await log(`głosowanie końcowe nr ${v.number}: ${v.resultPassed ? "przyjęty" : "odrzucony"}`);
        }
      }
      if (p.number && p.number.seq !== d.seq) {
        const number = await renumber(tx, "DRAFT", d, p.number.seq);
        await tx.resolutionDraft.update({ where: { id }, data: { seq: p.number.seq, number } });
        await tx.registerNumberChange.create({ data: { draftId: id, oldNumber: d.number, newNumber: number, reason: p.number.reason, userId: session.user.id } });
        await log(`zmiana numeru na ${number}${p.number.reason ? ` (${p.number.reason})` : ""}`);
      }
    });
    } catch (e) { if (isVersionConflict(e)) return conflictResponse(); throw e; }
    return NextResponse.json({ ok: true });
  });
}

/**
 * DELETE - trwałe usunięcie projektu z rejestrem zmian, plikami, odnotowaniami i opiniami.
 * Niedostępne, gdy do projektu utworzono uchwałę. Punkty porządku i głosowania pozostają (bez powiązania).
 * Numer zwalnia się w rejestrze; licznik nie cofa się samoczynnie.
 */
export async function DELETE(_req: Request, ctx: Ctx) {
  return guarded("draft DELETE", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const files = await prisma.$transaction(async (tx) => {
      const d = await tx.resolutionDraft.findUnique({ where: { id }, include: { resolution: { select: { number: true } }, files: { select: { storedName: true } } } });
      if (!d) throw new HttpError(404, "Nie znaleziono projektu.");
      if (d.resolution) throw new HttpError(409, `Do projektu utworzono uchwałę nr ${d.resolution.number} - projektu nie można usunąć.`);
      await tx.resolutionDraft.delete({ where: { id } });
      await audit({ action: "RESOLUTION_REGISTER", description: `Usunięto trwale projekt nr ${d.number} „${d.title.slice(0, 200)}”`, userId: session.user.id, metadata: { draftId: id, number: d.number } }, tx);
      return d.files;
    });
    for (const f of files) await deleteAttachmentFile(f.storedName).catch(() => {});
    return NextResponse.json({ ok: true });
  });
}
