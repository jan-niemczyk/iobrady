import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { PUBLICATION_LABEL, organName, requireOperator, requireRegistersEnabled } from "@/lib/registers";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  return guarded("resolution GET", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const r = await prisma.resolution.findUnique({
      where: { id },
      include: { draft: { select: { id: true, number: true, title: true } }, files: { orderBy: { createdAt: "asc" } }, numberLog: { orderBy: { createdAt: "asc" } } },
    });
    if (!r) throw new HttpError(404, "Nie znaleziono uchwały.");
    const [meeting, vote, organ] = await Promise.all([
      r.meetingId ? prisma.meeting.findUnique({ where: { id: r.meetingId }, select: { id: true, name: true, number: true } }) : null,
      r.voteId ? prisma.vote.findUnique({ where: { id: r.voteId }, select: { id: true, number: true, title: true, resultYes: true, resultNo: true, resultAbstain: true, resultPassed: true, agendaItem: { select: { number: true, unnumbered: true, title: true } } } }) : null,
      organName(prisma, r.orgUnitId),
    ]);
    return NextResponse.json({
      id: r.id, number: r.number, title: r.title, adoptedAt: r.adoptedAt.toISOString(), organ: organ.name,
      publication: r.publication, publicationLabel: PUBLICATION_LABEL[r.publication] ?? r.publication,
      publishedAt: r.publishedAt?.toISOString() ?? null, publicationRef: r.publicationRef,
      draft: r.draft, meeting,
      vote: vote ? { id: vote.id, number: vote.number, title: vote.title, yes: vote.resultYes, no: vote.resultNo, abstain: vote.resultAbstain, passed: vote.resultPassed, item: vote.agendaItem ? (vote.agendaItem.unnumbered ? vote.agendaItem.title : `pkt ${vote.agendaItem.number}`) : null } : null,
      files: r.files.map((f) => ({ id: f.id, role: f.role, fileName: f.fileName, sizeBytes: f.sizeBytes, createdAt: f.createdAt.toISOString() })),
      numberLog: r.numberLog.map((n) => ({ oldNumber: n.oldNumber, newNumber: n.newNumber, reason: n.reason, createdAt: n.createdAt.toISOString() })),
    });
  });
}

const schema = z.object({
  title: z.string().trim().min(1).max(1000).optional(),
  publication: z.enum(["UNPUBLISHED", "SUBMITTED", "PUBLISHED"]).optional(),
  publicationRef: z.string().trim().max(300).nullable().optional(),
  publishedAt: z.string().max(40).nullable().optional(),
  number: z.object({ value: z.string().trim().min(1).max(60), reason: z.string().trim().min(3, "Podaj uzasadnienie zmiany numeru.").max(500) }).optional(),
});

export async function PATCH(req: Request, ctx: Ctx) {
  return guarded("resolution PATCH", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const p = parsed.data;
    await prisma.$transaction(async (tx) => {
      const r = await tx.resolution.findUnique({ where: { id } });
      if (!r) throw new HttpError(404, "Nie znaleziono uchwały.");
      const log = (d: string) => audit({ action: "RESOLUTION_REGISTER", description: `Uchwała nr ${r.number}: ${d}`, userId: session.user.id, metadata: { resolutionId: id } }, tx);
      if (p.title !== undefined && p.title !== r.title) { await tx.resolution.update({ where: { id }, data: { title: p.title } }); await log("zmiana tytułu"); }
      if (p.publication) {
        if (p.publication === "PUBLISHED" && !(await tx.registerFile.count({ where: { resolutionId: id, role: { in: ["FINAL", "SIGNED"] } } })))
          throw new HttpError(409, "Przed oznaczeniem publikacji dołącz ostateczny dokument albo podpisany plik.");
        const publishedAt = p.publication === "PUBLISHED" ? (p.publishedAt ? new Date(p.publishedAt) : new Date()) : null;
        await tx.resolution.update({ where: { id }, data: { publication: p.publication, publishedAt, ...(p.publicationRef !== undefined && { publicationRef: p.publicationRef || null }) } });
        await log(`publikacja: ${PUBLICATION_LABEL[p.publication]}`);
      } else if (p.publicationRef !== undefined) await tx.resolution.update({ where: { id }, data: { publicationRef: p.publicationRef || null } });
      if (p.number && p.number.value !== r.number) {
        if (await tx.resolution.findFirst({ where: { period: r.period, number: p.number.value, id: { not: id } } })) throw new HttpError(409, "Ten numer jest już zajęty w rejestrze.");
        await tx.resolution.update({ where: { id }, data: { number: p.number.value } });
        await tx.registerNumberChange.create({ data: { resolutionId: id, oldNumber: r.number, newNumber: p.number.value, reason: p.number.reason, userId: session.user.id } });
        await log(`zmiana numeru na ${p.number.value} (${p.number.reason})`);
      }
    });
    return NextResponse.json({ ok: true });
  });
}
