import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { blueprintOf, cleanBlueprint, cleanSettings, settingsOf } from "@/lib/meetingCopy";

type Ctx = { params: Promise<{ id: string }> };

/** GET - szablon z porządkiem i ustawieniami. */
export async function GET(_req: Request, ctx: Ctx) {
  return guarded("template GET", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const t = await prisma.proceedingTemplate.findUnique({ where: { id } });
    if (!t) throw new HttpError(404, "Nie znaleziono szablonu.");
    return NextResponse.json({ ...t, agenda: cleanBlueprint(t.agenda), settings: cleanSettings(t.settings) });
  });
}

const item = z.object({
  title: z.string().trim().min(1).max(1000),
  description: z.string().max(20000).nullable().optional(),
  presenter: z.string().trim().max(300).nullable().optional(),
  proposer: z.string().trim().max(300).nullable().optional(),
  committee: z.string().trim().max(300).nullable().optional(),
  isSubItem: z.boolean().optional(),
  unnumbered: z.boolean().optional(),
  speechLimitSec: z.number().int().min(0).max(36000).nullable().optional(),
  /** Indeks punktu w poprzedniej wersji porządku szablonu - zachowuje jego głosowania i ustawienia. */
  from: z.number().int().min(0).nullable().optional(),
});
const schema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  meetingType: z.string().trim().max(200).nullable().optional(),
  location: z.string().trim().max(300).nullable().optional(),
  orgUnitIds: z.array(z.string().max(40)).max(50).optional(),
  noticeTemplateId: z.string().max(40).nullable().optional(),
  agenda: z.array(item).max(500).optional(),
  /** Zastąpienie porządku, głosowań i ustawień bieżącym stanem posiedzenia. */
  fromMeetingId: z.string().max(40).optional(),
});

/** PATCH - dane szablonu, porządek albo odświeżenie z posiedzenia. */
export async function PATCH(req: Request, ctx: Ctx) {
  return guarded("template PATCH", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const t = await prisma.proceedingTemplate.findUnique({ where: { id } });
    if (!t) throw new HttpError(404, "Nie znaleziono szablonu.");
    const d = parsed.data;
    if (d.name && d.name !== t.name && (await prisma.proceedingTemplate.findUnique({ where: { name: d.name } }))) throw new HttpError(409, "Szablon o tej nazwie już istnieje.");
    const data: Record<string, unknown> = {};
    for (const k of ["name", "description", "meetingType", "location", "orgUnitIds", "noticeTemplateId"] as const) if (d[k] !== undefined) data[k] = d[k] === "" ? null : d[k];
    if (d.agenda) {
      const prev = cleanBlueprint(t.agenda);
      data.agenda = d.agenda.map((x) => {
        const old = x.from != null ? prev[x.from] : undefined;
        return {
          ...(old ?? { hiddenFromDisplay: false, jointWith: null, resolutionDraftId: null, votes: [] }),
          title: x.title, description: x.description ?? old?.description ?? null, presenter: x.presenter ?? null, proposer: x.proposer ?? null,
          committee: x.committee ?? null, isSubItem: !!x.isSubItem, unnumbered: !!x.unnumbered, speechLimitSec: x.speechLimitSec || null, jointWith: null,
        };
      });
    }
    if (d.fromMeetingId) {
      const m = await prisma.meeting.findUnique({ where: { id: d.fromMeetingId } });
      if (!m) throw new HttpError(404, "Nie znaleziono posiedzenia.");
      data.agenda = (await blueprintOf(m.id)).map((i) => ({ ...i, resolutionDraftId: null }));
      data.settings = settingsOf(m as unknown as Record<string, unknown>);
    }
    await prisma.$transaction(async (tx) => {
      await tx.proceedingTemplate.update({ where: { id }, data: data as object });
      await audit({ action: "MEETING_TEMPLATE_CHANGED", description: `Zmieniono szablon posiedzenia „${d.name ?? t.name}”${d.fromMeetingId ? " (porządek z posiedzenia)" : ""}`, userId: session.user.id, metadata: { templateId: id, fields: Object.keys(data) } }, tx);
    });
    return NextResponse.json({ ok: true });
  });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  return guarded("template DELETE", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const t = await prisma.proceedingTemplate.findUnique({ where: { id } });
    if (!t) throw new HttpError(404, "Nie znaleziono szablonu.");
    await prisma.$transaction(async (tx) => {
      await tx.proceedingTemplate.delete({ where: { id } });
      await audit({ action: "MEETING_TEMPLATE_CHANGED", description: `Usunięto szablon posiedzenia „${t.name}”`, userId: session.user.id, metadata: { templateId: id } }, tx);
    });
    return NextResponse.json({ ok: true });
  });
}
