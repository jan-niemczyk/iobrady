import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { applyBlueprint, applySettings, blueprintOf, cleanBlueprint, cleanSettings, copySources, type BlueprintItem, type MeetingSettings } from "@/lib/meetingCopy";

type Ctx = { params: Promise<{ id: string }> };

/** GET - źródła kopii: szablony i posiedzenia (bez bieżącego). */
export async function GET(_req: Request, ctx: Ctx) {
  return guarded("copy GET", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const s = await copySources();
    return NextResponse.json({ ...s, meetings: s.meetings.filter((m) => m.id !== id) });
  });
}

const schema = z.object({
  templateId: z.string().max(40).optional(),
  meetingId: z.string().max(40).optional(),
  itemIds: z.array(z.string().max(40)).max(500).optional(),
  parts: z.object({ content: z.boolean(), materials: z.boolean(), settings: z.boolean(), votes: z.boolean() }),
  /** Pozycja wstawienia (0 = na początek); brak = na koniec. */
  insertAt: z.number().int().min(0).optional(),
});

/** POST - dopisanie porządku, materiałów, ustawień lub głosowań z szablonu albo innego posiedzenia. */
export async function POST(req: Request, ctx: Ctx) {
  return guarded("copy POST", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const d = parsed.data;
    if (!!d.templateId === !!d.meetingId) throw new HttpError(400, "Wskaż szablon albo posiedzenie.");
    if (d.meetingId === id) throw new HttpError(400, "Wskaż inne posiedzenie.");
    const target = await prisma.meeting.findUnique({ where: { id }, select: { id: true, status: true } });
    if (!target) throw new HttpError(404, "Nie znaleziono posiedzenia.");
    if (target.status === "CLOSED") throw new HttpError(409, "Posiedzenie jest zamknięte.");

    let items: BlueprintItem[] = [], settings: MeetingSettings = {}, label = "";
    if (d.templateId) {
      const t = await prisma.proceedingTemplate.findUnique({ where: { id: d.templateId } });
      if (!t) throw new HttpError(404, "Nie znaleziono szablonu.");
      items = cleanBlueprint(t.agenda); settings = cleanSettings(t.settings); label = `szablonu „${t.name}”`;
      if (d.itemIds) items = items.filter((_, i) => d.itemIds!.includes(String(i)));
    } else {
      const m = await prisma.meeting.findUnique({ where: { id: d.meetingId! } });
      if (!m) throw new HttpError(404, "Nie znaleziono posiedzenia.");
      items = await blueprintOf(m.id, { itemIds: d.itemIds, withMaterials: d.parts.materials });
      settings = cleanSettings(m);
      label = `posiedzenia ${m.number}`;
    }
    const r = await prisma.$transaction(async (tx) => {
      const r = await applyBlueprint(tx, id, items, d.parts, { userId: session.user.id, insertAt: d.insertAt });
      if (d.parts.settings) await applySettings(tx, id, settings);
      const what = [r.items && `${r.items} pkt`, r.votes && `${r.votes} głos.`, r.materials && `${r.materials} mat.`, d.parts.settings && "ustawienia"].filter(Boolean).join(", ");
      await audit({ action: "MEETING_COPIED", description: `Przeniesiono z ${label}: ${what || "nic"}`, meetingId: id, userId: session.user.id, metadata: { templateId: d.templateId ?? null, sourceMeetingId: d.meetingId ?? null, parts: d.parts, ...r } }, tx);
      return r;
    }, { timeout: 60000 });
    publishToMeeting(id, { type: "agenda.changed" });
    publishToMeeting(id, { type: "meeting.updated" });
    return NextResponse.json({ ok: true, ...r });
  });
}
