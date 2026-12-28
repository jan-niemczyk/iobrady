import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { fileResponse, MIME } from "@/lib/serverPdf";
import { draftModel, ensureProtocol, frozenFiles, resolveFile, snapshotOf, type ResolvedFile } from "@/lib/meetingProtocol";
import { meetingRef, protocolDocx, protocolMergedPdf, protocolPdf, protocolZip } from "@/lib/meetingProtocolRender";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET ?format=pdf|docx|merged|zip &version=N (zatwierdzona; brak - bieżący projekt) &recipient=1
 * (wersja dla odbiorcy: bez tytułów i treści załączników chronionych).
 */
export async function GET(req: Request, ctx: Ctx) {
  return guarded("protocol export", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const q = new URL(req.url).searchParams;
    const format = q.get("format") ?? "pdf";
    const recipient = q.get("recipient") === "1";
    const vn = q.get("version");
    let model, files: ResolvedFile[] = [];
    const needFiles = format === "merged" || format === "zip";
    if (vn) {
      const p = await ensureProtocol(id);
      const v = await prisma.protocolVersion.findUnique({ where: { protocolId_version: { protocolId: p.id, version: Number(vn) } } });
      if (!v) throw new HttpError(404, "Nie znaleziono wersji.");
      const s = snapshotOf(v);
      model = s.model;
      if (needFiles) files = await frozenFiles(s);
    } else {
      model = await draftModel(id);
      if (!model) throw new HttpError(404, "Nie znaleziono posiedzenia.");
      if (needFiles) {
        const p = await ensureProtocol(id);
        for (const a of p.attachments) {
          if (recipient && a.confidential) continue;
          const r = await resolveFile(id, a, model.data.organization);
          if (!("error" in r)) files.push(r);
        }
      }
    }
    const base = `Protokół ${meetingRef(model.data)}${vn ? ` - wersja ${vn}` : " - projekt"}`.replace(/[\\/:*?"<>|]/g, "-").slice(0, 150);
    const o = { recipient };
    if (format === "docx") return fileResponse(await protocolDocx(model, o), `${base}.docx`, MIME.docx);
    if (format === "merged") return fileResponse(await protocolMergedPdf(model, files, o), `${base} - komplet.pdf`, MIME.pdf);
    if (format === "zip") return fileResponse(await protocolZip(model, files, o), `${base}.zip`, "application/zip");
    if (format !== "pdf") return NextResponse.json({ error: "Nieznany format." }, { status: 400 });
    return fileResponse(await protocolPdf(model, o), `${base}.pdf`, MIME.pdf);
  });
}
