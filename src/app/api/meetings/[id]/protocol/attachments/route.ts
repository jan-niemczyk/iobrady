import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { readUpload } from "@/lib/registerFiles";
import { GENERATED_LABEL, ensureProtocol, materialRef } from "@/lib/meetingProtocol";
import crypto from "crypto";
import path from "path";
import { readFile } from "fs/promises";
import { ATTACHMENTS_DIR } from "@/lib/attachments";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST - dodanie załącznika na koniec spisu: dokument z iOBRADY (JSON {kind:"GENERATED", source, sourceId}),
 * istniejący materiał (JSON {kind:"MATERIAL", ref}) albo własny plik (multipart, pole file).
 */
export async function POST(req: Request, ctx: Ctx) {
  return guarded("protocol attachment POST", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const p = await ensureProtocol(id);
    const order = (p.attachments.at(-1)?.order ?? 0) + 1;
    let data: Record<string, unknown>;
    if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
      const u = await readUpload(req);
      const buf = await readFile(path.join(ATTACHMENTS_DIR, u.storedName));
      data = { kind: "FILE", fileName: u.fileName, storedName: u.storedName, mimeType: u.mimeType, sizeBytes: u.sizeBytes, sha256: crypto.createHash("sha256").update(buf).digest("hex"), title: String(u.form?.get("title") ?? "").trim() || u.fileName.replace(/\.[a-z0-9]{2,5}$/i, "") };
    } else {
      const b = (await req.json().catch(() => ({}))) as { kind?: string; source?: string; sourceId?: string; ref?: string };
      if (b.kind === "GENERATED") {
        if (!b.source || !GENERATED_LABEL[b.source]) throw new HttpError(400, "Nieznany dokument.");
        let title = GENERATED_LABEL[b.source];
        if (b.source === "OPINION" || b.source === "RESOLUTION") {
          if (!b.sourceId) throw new HttpError(400, "Wskaż dokument.");
          if (b.source === "OPINION") {
            const o = await prisma.committeeOpinion.findUnique({ where: { id: b.sourceId }, include: { orgUnit: { select: { name: true } }, draft: { select: { number: true } } } });
            if (!o) throw new HttpError(404, "Nie znaleziono opinii.");
            title = `Opinia ${o.orgUnit.name} do projektu uchwały nr ${o.draft.number}`;
            data = { kind: "GENERATED", source: b.source, sourceId: b.sourceId, title, agendaItemIds: o.targetAgendaItemId ? [o.targetAgendaItemId] : [] };
          } else {
            const r = await prisma.resolution.findUnique({ where: { id: b.sourceId }, select: { number: true, title: true, draft: { select: { agendaItems: { where: { meetingId: id }, select: { id: true } } } } } });
            if (!r) throw new HttpError(404, "Nie znaleziono uchwały.");
            data = { kind: "GENERATED", source: b.source, sourceId: b.sourceId, title: `Uchwała nr ${r.number} ${r.title}`, agendaItemIds: r.draft?.agendaItems.map((a) => a.id) ?? [] };
          }
        } else {
          if (p.attachments.some((a) => a.kind === "GENERATED" && a.source === b.source)) throw new HttpError(409, "Ten dokument jest już w spisie.");
          data = { kind: "GENERATED", source: b.source, title };
        }
      } else if (b.kind === "MATERIAL" && b.ref) {
        const m = await materialRef(b.ref);
        const item = m.source === "ATTACHMENT" ? await prisma.attachment.findUnique({ where: { id: m.sourceId }, select: { agendaItemId: true } }) : null;
        data = { kind: "MATERIAL", ...m, agendaItemIds: item?.agendaItemId ? [item.agendaItemId] : [] };
      } else throw new HttpError(400, "Nieprawidłowe dane.");
    }
    const a = await prisma.protocolAttachment.create({ data: { protocolId: p.id, order, createdById: session.user.id, ...(data as { kind: string; title: string }) } });
    await audit({ action: "PROTOCOL_UPDATED", description: `Protokół: dodano załącznik „${a.title}”`, meetingId: id, userId: session.user.id, metadata: { attachmentId: a.id } });
    return NextResponse.json({ ok: true, id: a.id });
  });
}
