import { NextResponse } from "next/server";
import { assertNotRehearsal } from "@/lib/rehearsal";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator, requireRegistersEnabled } from "@/lib/registers";

/**
 * GET - podpowiedzi dla „Dołącz wynik jako opinię komisji": organ (zakres głosowania albo grupa
 * posiedzenia), projekt punktu i punkty posiedzeń, w których projekt jest rozpatrywany.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote opinion GET", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const v = await prisma.vote.findUnique({
      where: { id },
      select: { id: true, status: true, orgUnitIds: true, meetingId: true, agendaItem: { select: { resolutionDraftId: true } }, meeting: { select: { orgUnits: { select: { orgUnitId: true } } } } },
    });
    if (!v) throw new HttpError(404, "Nie znaleziono głosowania.");
    const unitIds = v.orgUnitIds.length ? v.orgUnitIds : v.meeting.orgUnits.map((o) => o.orgUnitId);
    const units = await prisma.orgUnit.findMany({ where: { id: { in: unitIds } }, select: { id: true, name: true }, orderBy: { name: "asc" } });
    const drafts = await prisma.resolutionDraft.findMany({
      where: { status: { notIn: ["WITHDRAWN"] } }, orderBy: [{ year: "desc" }, { seq: "desc" }], take: 300,
      select: { id: true, number: true, title: true, agendaItems: { where: { meetingId: { not: v.meetingId } }, select: { id: true, number: true, title: true, unnumbered: true, meeting: { select: { name: true, scheduledAt: true } } } } },
    });
    const existing = await prisma.committeeOpinion.findMany({ where: { voteId: id, supersededById: null }, select: { id: true, draftId: true, targetAgendaItemId: true } });
    return NextResponse.json({
      closed: v.status === "CLOSED", units, suggestedDraftId: v.agendaItem?.resolutionDraftId ?? null, existing,
      drafts: drafts.map((d) => ({
        id: d.id, number: d.number, title: d.title,
        items: d.agendaItems.sort((a, b) => a.meeting.scheduledAt.getTime() - b.meeting.scheduledAt.getTime())
          .map((a) => ({ id: a.id, label: `${a.meeting.name}, ${a.unnumbered ? a.title : `pkt ${a.number}`}` })),
      })),
    });
  });
}

const schema = z.object({
  draftId: z.string().max(64),
  orgUnitId: z.string().max(64),
  targetAgendaItemId: z.string().max(64).nullable().optional(),
  content: z.string().trim().max(20_000).nullable().optional(),
});

/** POST - dołącz wynik (zamkniętego) głosowania komisji jako opinię o projekcie. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote opinion POST", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Wskaż projekt i organ opiniujący.");
    const p = parsed.data;
    const v = await prisma.vote.findUnique({ where: { id }, select: { status: true, closedAt: true, number: true, meetingId: true } });
    if (!v || v.status !== "CLOSED" || !v.closedAt) throw new HttpError(409, "Opinią może być wyłącznie wynik zamkniętego głosowania.");
    await assertNotRehearsal(v.meetingId);
    const d = await prisma.resolutionDraft.findUnique({ where: { id: p.draftId }, select: { number: true } });
    if (!d) throw new HttpError(404, "Nie znaleziono projektu.");
    if (p.targetAgendaItemId) {
      const t = await prisma.agendaItem.findUnique({ where: { id: p.targetAgendaItemId }, select: { resolutionDraftId: true, meetingId: true } });
      if (!t || t.resolutionDraftId !== p.draftId) throw new HttpError(400, "Punkt docelowy nie dotyczy wskazanego projektu.");
      if (t.meetingId === v.meetingId) throw new HttpError(400, "Punkt docelowy musi należeć do innego posiedzenia niż głosowanie komisji.");
    }
    const dup = await prisma.committeeOpinion.findFirst({ where: { voteId: id, draftId: p.draftId, orgUnitId: p.orgUnitId, supersededById: null } });
    if (dup) throw new HttpError(409, "Ten wynik jest już dołączony jako opinia tej komisji do projektu.");
    const o = await prisma.committeeOpinion.create({
      data: { draftId: p.draftId, orgUnitId: p.orgUnitId, voteId: id, targetAgendaItemId: p.targetAgendaItemId ?? null, content: p.content || null, opinionDate: v.closedAt, createdById: session.user.id },
    });
    await audit({ action: "RESOLUTION_REGISTER", description: `Projekt nr ${d.number}: opinia komisji z głosowania nr ${v.number}`, userId: session.user.id, meetingId: v.meetingId, metadata: { opinionId: o.id, voteId: id } });
    return NextResponse.json({ ok: true, id: o.id });
  });
}
