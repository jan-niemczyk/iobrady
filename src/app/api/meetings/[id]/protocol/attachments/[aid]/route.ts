import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { deleteAttachmentFile } from "@/lib/attachments";
import { ensureProtocol } from "@/lib/meetingProtocol";

type Ctx = { params: Promise<{ id: string; aid: string }> };

const schema = z.object({
  title: z.string().trim().min(1, "Podaj tytuł.").max(500).optional(),
  confidential: z.boolean().optional(),
  agendaItemIds: z.array(z.string().max(40)).max(200).optional(),
  move: z.enum(["up", "down"]).optional(),
});

/** PATCH - tytuł, punkty, ochrona albo przeniesienie (numery wynikają z kolejności). */
export async function PATCH(req: Request, ctx: Ctx) {
  return guarded("protocol attachment PATCH", async () => {
    const session = await requireOperator();
    const { id, aid } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const p = await ensureProtocol(id);
    const idx = p.attachments.findIndex((a) => a.id === aid);
    if (idx < 0) throw new HttpError(404, "Nie znaleziono załącznika.");
    const { move, ...rest } = parsed.data;
    if (rest.agendaItemIds) {
      const valid = new Set((await prisma.agendaItem.findMany({ where: { meetingId: id }, select: { id: true } })).map((x) => x.id));
      rest.agendaItemIds = rest.agendaItemIds.filter((x) => valid.has(x));
    }
    await prisma.$transaction(async (tx) => {
      if (Object.keys(rest).length) await tx.protocolAttachment.update({ where: { id: aid }, data: rest });
      if (move) {
        const j = move === "up" ? idx - 1 : idx + 1;
        if (j < 0 || j >= p.attachments.length) return;
        const list = [...p.attachments];
        [list[idx], list[j]] = [list[j], list[idx]];
        for (const [i, a] of list.entries()) await tx.protocolAttachment.update({ where: { id: a.id }, data: { order: i + 1 } });
      }
    });
    if (move) await audit({ action: "PROTOCOL_UPDATED", description: `Protokół: przeniesiono załącznik „${p.attachments[idx].title}”`, meetingId: id, userId: session.user.id, metadata: { attachmentId: aid, move } });
    return NextResponse.json({ ok: true });
  });
}

/** DELETE - usunięcie ze spisu; odwołania do niego w treści zostają oznaczone do poprawy. */
export async function DELETE(_req: Request, ctx: Ctx) {
  return guarded("protocol attachment DELETE", async () => {
    const session = await requireOperator();
    const { id, aid } = await ctx.params;
    const p = await ensureProtocol(id);
    const a = p.attachments.find((x) => x.id === aid);
    if (!a) throw new HttpError(404, "Nie znaleziono załącznika.");
    await prisma.$transaction(async (tx) => {
      await tx.protocolAttachment.delete({ where: { id: aid } });
      for (const [i, x] of p.attachments.filter((x) => x.id !== aid).entries()) await tx.protocolAttachment.update({ where: { id: x.id }, data: { order: i + 1 } });
    });
    // Plik dodany wyłącznie do protokołu; zatwierdzone wersje mają własne kopie.
    if (a.kind === "FILE" && a.storedName) await deleteAttachmentFile(a.storedName);
    await audit({ action: "PROTOCOL_UPDATED", description: `Protokół: usunięto załącznik „${a.title}”`, meetingId: id, userId: session.user.id, metadata: { attachmentId: aid } });
    return NextResponse.json({ ok: true });
  });
}
