import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { blueprintOf, settingsOf } from "@/lib/meetingCopy";

/** GET - szablony przebiegu posiedzeń. */
export async function GET() {
  return guarded("templates GET", async () => {
    await requireOperator();
    const list = await prisma.proceedingTemplate.findMany({ orderBy: { name: "asc" } });
    return NextResponse.json(list.map((t) => ({ id: t.id, name: t.name, description: t.description, meetingType: t.meetingType, items: Array.isArray(t.agenda) ? t.agenda.length : 0, updatedAt: t.updatedAt })));
  });
}

const schema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional().nullable(),
  /** Zapis posiedzenia jako szablonu: porządek, głosowania i ustawienia (bez materiałów i przebiegu). */
  fromMeetingId: z.string().max(40).optional(),
  itemIds: z.array(z.string().max(40)).max(500).optional(),
  withVotes: z.boolean().optional().default(true),
  withSettings: z.boolean().optional().default(true),
});

/** POST - nowy szablon (pusty albo z posiedzenia). */
export async function POST(req: Request) {
  return guarded("templates POST", async () => {
    const session = await requireOperator();
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const d = parsed.data;
    if (await prisma.proceedingTemplate.findUnique({ where: { name: d.name } })) throw new HttpError(409, "Szablon o tej nazwie już istnieje.");
    let extra: { agenda?: object; settings?: object; meetingType?: string | null; location?: string | null; orgUnitIds?: string[] } = {};
    if (d.fromMeetingId) {
      const m = await prisma.meeting.findUnique({ where: { id: d.fromMeetingId }, include: { orgUnits: { select: { orgUnitId: true } } } });
      if (!m) throw new HttpError(404, "Nie znaleziono posiedzenia.");
      const items = await blueprintOf(m.id, { itemIds: d.itemIds });
      extra = {
        agenda: items.map((i) => ({ ...i, resolutionDraftId: null, votes: d.withVotes ? i.votes : [] })) as object,
        settings: d.withSettings ? (settingsOf(m as unknown as Record<string, unknown>) as object) : {},
        meetingType: m.meetingType, location: m.location, orgUnitIds: m.orgUnits.map((u) => u.orgUnitId),
      };
    }
    const t = await prisma.$transaction(async (tx) => {
      const t = await tx.proceedingTemplate.create({ data: { name: d.name, description: d.description || null, createdById: session.user.id, ...extra } });
      await audit({ action: "MEETING_TEMPLATE_CHANGED", description: `Utworzono szablon posiedzenia „${t.name}”${d.fromMeetingId ? " z posiedzenia" : ""}`, meetingId: d.fromMeetingId, userId: session.user.id, metadata: { templateId: t.id } }, tx);
      return t;
    });
    return NextResponse.json({ ok: true, id: t.id });
  });
}
