import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { applyBlueprint, blueprintOf } from "@/lib/meetingCopy";

const schema = z.object({
  ids: z.array(z.string().max(64)).min(1).max(500),
  targets: z.array(z.string().max(64)).min(1).max(30),
  parts: z.object({ content: z.boolean(), materials: z.boolean(), settings: z.boolean(), votes: z.boolean() }),
});

/** POST - kopia wybranych punktów (z wybranymi elementami) na koniec porządku jednego lub kilku posiedzeń. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("agenda copy-to", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const d = parsed.data;
    const src = await prisma.meeting.findUnique({ where: { id }, select: { number: true } });
    if (!src) throw new HttpError(404, "Nie znaleziono posiedzenia.");
    const targets = await prisma.meeting.findMany({ where: { id: { in: d.targets.filter((t) => t !== id) }, isRehearsal: false }, select: { id: true, number: true, status: true } });
    if (!targets.length) throw new HttpError(400, "Wskaż posiedzenie docelowe.");
    const closed = targets.find((t) => t.status === "CLOSED" || t.status === "ARCHIVED" || t.status === "CANCELLED");
    if (closed) throw new HttpError(409, `Posiedzenie ${closed.number} jest zamknięte.`);
    const items = await blueprintOf(id, { itemIds: d.ids, withMaterials: d.parts.materials });
    const parts = { ...d.parts, content: true, settings: false };
    const res: { meetingId: string; number: string; items: number; votes: number; materials: number }[] = [];
    for (const t of targets) {
      const r = await prisma.$transaction(async (tx) => {
        const r = await applyBlueprint(tx, t.id, items, parts, { userId: session.user.id });
        await audit({ action: "MEETING_COPIED", description: `Skopiowano ${r.items} pkt z posiedzenia ${src.number}${r.votes ? `, ${r.votes} głos.` : ""}${r.materials ? `, ${r.materials} mat.` : ""}`, meetingId: t.id, userId: session.user.id, metadata: { sourceMeetingId: id, parts, ...r } }, tx);
        return r;
      }, { timeout: 60000 });
      res.push({ meetingId: t.id, number: t.number, ...r });
      publishToMeeting(t.id, { type: "agenda.changed" });
    }
    await audit({ action: "AGENDA_CHANGED", description: `Skopiowano ${items.length} pkt do posiedzeń: ${targets.map((t) => t.number).join(", ")}`, meetingId: id, userId: session.user.id, metadata: { kind: "copy-to", ids: d.ids, targets: targets.map((t) => t.id) } });
    return NextResponse.json({ ok: true, results: res });
  });
}
