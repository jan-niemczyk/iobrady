import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { DRAFT_STATUS_LABEL, opinionView, requireOperator, requireRegistersEnabled } from "@/lib/registers";

type Ctx = { params: Promise<{ id: string }> };

/** GET - projekt z wersjami, skierowaniami, punktami posiedzeń, głosowaniami, opiniami i uchwałą. */
export async function GET(_req: Request, ctx: Ctx) {
  return guarded("draft GET", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const d = await prisma.resolutionDraft.findUnique({
      where: { id },
      include: {
        orgUnit: { select: { id: true, name: true } },
        versions: { orderBy: { version: "desc" }, select: { id: true, version: true, title: true, createdAt: true } },
        referrals: { include: { orgUnit: { select: { id: true, name: true } } }, orderBy: { referredAt: "asc" } },
        files: { orderBy: { createdAt: "asc" } },
        agendaItems: { include: { meeting: { select: { id: true, name: true, number: true, scheduledAt: true } } } },
        opinions: { orderBy: { createdAt: "asc" } },
        resolution: { select: { id: true, number: true, adoptedAt: true } },
        numberLog: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!d) throw new HttpError(404, "Nie znaleziono projektu.");
    const votes = await prisma.vote.findMany({
      where: { OR: [{ agendaItemId: { in: d.agendaItems.map((a) => a.id) } }, { draftVersion: { draftId: id } }] },
      orderBy: [{ closedAt: "asc" }, { createdAt: "asc" }],
      select: {
        id: true, number: true, title: true, status: true, closedAt: true, visibility: true, scopeLabel: true,
        resultYes: true, resultNo: true, resultAbstain: true, resultPassed: true,
        draftVersion: { select: { version: true } },
        meeting: { select: { id: true, name: true, number: true } },
        agendaItem: { select: { number: true, unnumbered: true, title: true } },
      },
    });
    const users = await prisma.user.findMany({ where: { id: { in: d.numberLog.map((n) => n.userId).filter((x): x is string => !!x) } }, select: { id: true, firstName: true, lastName: true } });
    return NextResponse.json({
      id: d.id, number: d.number, title: d.title, proposer: d.proposer, presenter: d.presenter,
      submittedAt: d.submittedAt.toISOString(), status: d.status, statusLabel: DRAFT_STATUS_LABEL[d.status],
      orgUnit: d.orgUnit, content: d.content, justification: d.justification, version: d.version, finalVoteId: d.finalVoteId,
      versions: d.versions.map((v) => ({ ...v, createdAt: v.createdAt.toISOString() })),
      referrals: d.referrals.map((r) => ({ id: r.orgUnit.id, name: r.orgUnit.name, referredAt: r.referredAt.toISOString() })),
      files: d.files.map((f) => ({ id: f.id, fileName: f.fileName, sizeBytes: f.sizeBytes, draftVersion: f.draftVersion, createdAt: f.createdAt.toISOString() })),
      agendaItems: d.agendaItems.map((a) => ({ id: a.id, label: a.unnumbered ? a.title : `pkt ${a.number}`, title: a.title, meeting: { ...a.meeting, scheduledAt: a.meeting.scheduledAt.toISOString() } }))
        .sort((x, y) => x.meeting.scheduledAt.localeCompare(y.meeting.scheduledAt)),
      votes: votes.map((v) => ({
        id: v.id, number: v.number, title: v.title, status: v.status, closedAt: v.closedAt?.toISOString() ?? null, scopeLabel: v.scopeLabel,
        yes: v.resultYes, no: v.resultNo, abstain: v.resultAbstain, passed: v.resultPassed, version: v.draftVersion?.version ?? null,
        meeting: v.meeting, item: v.agendaItem ? (v.agendaItem.unnumbered ? v.agendaItem.title : `pkt ${v.agendaItem.number}`) : null,
      })),
      opinions: await Promise.all(d.opinions.map((o) => opinionView(prisma, o))),
      resolution: d.resolution ? { ...d.resolution, adoptedAt: d.resolution.adoptedAt.toISOString() } : null,
      numberLog: d.numberLog.map((n) => {
        const u = users.find((x) => x.id === n.userId);
        return { oldNumber: n.oldNumber, newNumber: n.newNumber, reason: n.reason, user: u ? `${u.firstName} ${u.lastName}` : null, createdAt: n.createdAt.toISOString() };
      }),
    });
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
  number: z.object({ value: z.string().trim().min(1).max(60), reason: z.string().trim().min(3, "Podaj uzasadnienie zmiany numeru.").max(500) }).optional(),
});

export async function PATCH(req: Request, ctx: Ctx) {
  return guarded("draft PATCH", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const p = parsed.data;
    await prisma.$transaction(async (tx) => {
      const d = await tx.resolutionDraft.findUnique({ where: { id }, include: { referrals: true } });
      if (!d) throw new HttpError(404, "Nie znaleziono projektu.");
      const log = (description: string) => audit({ action: "RESOLUTION_REGISTER", description: `Projekt nr ${d.number}: ${description}`, userId: session.user.id, metadata: { draftId: id } }, tx);

      if (p.fields) {
        const f = p.fields;
        const textChanged = (f.title !== undefined && f.title !== d.title) || (f.content !== undefined && f.content !== d.content) || (f.justification !== undefined && f.justification !== d.justification);
        const version = textChanged ? d.version + 1 : d.version;
        await tx.resolutionDraft.update({
          where: { id },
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
          const v = await tx.vote.findUnique({ where: { id: p.finalVoteId }, select: { status: true, resultPassed: true, number: true } });
          if (!v || v.status !== "CLOSED" || v.resultPassed == null) throw new HttpError(409, "Głosowanie końcowe musi być zamknięte i rozstrzygnięte.");
          await tx.resolutionDraft.update({ where: { id }, data: { finalVoteId: p.finalVoteId, status: v.resultPassed ? "ADOPTED" : "REJECTED" } });
          await log(`głosowanie końcowe nr ${v.number}: ${v.resultPassed ? "przyjęty" : "odrzucony"}`);
        }
      }
      if (p.number && p.number.value !== d.number) {
        const taken = await tx.resolutionDraft.findFirst({ where: { period: d.period, number: p.number.value, id: { not: id } } });
        if (taken) throw new HttpError(409, "Ten numer jest już zajęty w rejestrze.");
        await tx.resolutionDraft.update({ where: { id }, data: { number: p.number.value } });
        await tx.registerNumberChange.create({ data: { draftId: id, oldNumber: d.number, newNumber: p.number.value, reason: p.number.reason, userId: session.user.id } });
        await log(`zmiana numeru na ${p.number.value} (${p.number.reason})`);
      }
    });
    return NextResponse.json({ ok: true });
  });
}
