import { NextResponse } from "next/server";
import { baseOf, conflictResponse, isVersionConflict, versionWhere } from "@/lib/editVersion";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { attachmentCandidates, ensureProtocol, metaOf, textsOf, validateDraft } from "@/lib/meetingProtocol";
import { buildProtocolData } from "@/lib/protocolData";
import { closingDefault, discussionDefault, introDefault } from "@/lib/meetingProtocolRender";

type Ctx = { params: Promise<{ id: string }> };

/** GET - projekt protokołu do edytora: redakcja, spis załączników, wersje, kandydaci, problemy. */
export async function GET(_req: Request, ctx: Ctx) {
  return guarded("protocol GET", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const data = await buildProtocolData(id);
    if (!data) throw new HttpError(404, "Nie znaleziono posiedzenia.");
    const p = await ensureProtocol(id);
    const atts = metaOf(p.attachments);
    const meeting = await prisma.meeting.findUnique({ where: { id }, select: { scheduledAt: true } });
    const approvalVotes = await prisma.vote.findMany({
      where: { status: "CLOSED", meeting: { scheduledAt: { gte: meeting!.scheduledAt } } },
      orderBy: [{ meeting: { scheduledAt: "asc" } }, { number: "asc" }], take: 300,
      select: { id: true, number: true, title: true, resultPassed: true, meeting: { select: { number: true, name: true } } },
    });
    const users = await prisma.user.findMany({ where: { id: { in: p.versions.map((v) => v.approvedById).filter((x): x is string => !!x) } }, select: { id: true, firstName: true, lastName: true } });
    return NextResponse.json({
      updatedAt: p.updatedAt,
      texts: textsOf(p),
      defaults: { intro: introDefault(data, atts), closing: closingDefault(data) },
      points: data.points.map((pt) => ({
        id: pt.id, label: pt.unnumbered || !pt.number.trim() ? pt.title : `Pkt ${pt.number}`, title: pt.title, isSubItem: pt.isSubItem,
        discussion: discussionDefault(pt).join("\n\n"),
        lead: !pt.joint || pt.joint.isLead,
        votes: pt.entries.filter((e) => e.kind === "vote").map((e) => e.kind === "vote" ? `Głosowanie nr ${e.vote.number ?? "-"}: ${e.vote.title}${e.vote.passed == null ? "" : e.vote.passed ? " - przyjęto" : " - odrzucono"}` : ""),
      })),
      hasAdhoc: data.blocks.some((b) => b.kind === "adhoc"),
      attachments: p.attachments.map((a, i) => ({ ...atts[i], sizeBytes: a.sizeBytes })),
      candidates: await attachmentCandidates(id),
      problems: await validateDraft(id),
      versions: p.versions.map((v) => {
        const u = users.find((x) => x.id === v.approvedById);
        return { version: v.version, approvedAt: v.approvedAt.toISOString(), approvedBy: u ? `${u.firstName} ${u.lastName}` : null, approvalVoteId: v.approvalVoteId, signed: v.signedFileName ? { fileName: v.signedFileName, at: v.signedAt?.toISOString() ?? null } : null };
      }),
      approvalVotes: approvalVotes.map((v) => ({ id: v.id, label: `${v.meeting.number ? `${v.meeting.number}: ` : ""}nr ${v.number ?? "-"} ${v.title}${v.resultPassed == null ? "" : v.resultPassed ? " (przyjęto)" : " (odrzucono)"}` })),
    });
  });
}

const sec = z.object({ discussion: z.string().max(50000).optional(), findings: z.string().max(50000).optional() });
const schema = z.object({
  intro: z.string().max(50000).nullable().optional(),
  closing: z.string().max(20000).nullable().optional(),
  recorder: z.string().trim().max(200).nullable().optional(),
  chair: z.string().trim().max(200).nullable().optional(),
  sections: z.record(z.string().max(40), sec).optional(),
});

/** PATCH - redakcja projektu (część wstępna, opisy przy punktach, zakończenie, podpisujący). */
export async function PATCH(req: Request, ctx: Ctx) {
  return guarded("protocol PATCH", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const body = await req.json().catch(() => ({}));
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const base = baseOf(body);
    const p = await ensureProtocol(id);
    const d = parsed.data;
    const sections = d.sections ? { ...textsOf(p).sections, ...d.sections } : undefined;
    let saved;
    try {
    saved = await prisma.meetingProtocol.update({
      where: { id: p.id, ...versionWhere(base) },
      data: {
        ...(d.intro !== undefined ? { intro: d.intro || null } : {}),
        ...(d.closing !== undefined ? { closing: d.closing || null } : {}),
        ...(d.recorder !== undefined ? { recorder: d.recorder || null } : {}),
        ...(d.chair !== undefined ? { chair: d.chair || null } : {}),
        ...(sections ? { sections: sections as object } : {}),
      },
    });
    } catch (e) { if (isVersionConflict(e)) return conflictResponse(); throw e; }
    // Autozapis edytora: jeden wpis w dzienniku na 10 minut redakcji.
    const recent = await prisma.auditLog.findFirst({ where: { meetingId: id, action: "PROTOCOL_UPDATED", description: "Protokół: zmieniono redakcję", createdAt: { gte: new Date(Date.now() - 600_000) } }, select: { id: true } });
    if (!recent) await audit({ action: "PROTOCOL_UPDATED", description: "Protokół: zmieniono redakcję", meetingId: id, userId: session.user.id });
    return NextResponse.json({ ok: true, updatedAt: saved.updatedAt });
  });
}

export const dynamic = "force-dynamic";
