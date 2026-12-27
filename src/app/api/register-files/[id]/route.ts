import { NextResponse } from "next/server";
import { readFile } from "fs/promises";
import path from "path";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { ATTACHMENTS_DIR, deleteAttachmentFile } from "@/lib/attachments";
import { requireOperator, requireRegistersEnabled } from "@/lib/registers";

const ascii = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").replace(/Ł/g, "L").replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "_");

/** GET - pobranie pliku rejestru (operator). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("register file GET", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const f = await prisma.registerFile.findUnique({ where: { id } });
    if (!f) throw new HttpError(404, "Nie znaleziono pliku.");
    const buf = await readFile(path.join(ATTACHMENTS_DIR, f.storedName));
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": f.mimeType,
        "Content-Disposition": `attachment; filename="${ascii(f.fileName)}"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
        "Cache-Control": "private, no-store",
      },
    });
  });
}

/** DELETE - usunięcie pliku (podpisanego pliku uchwały opublikowanej nie usuwa się). */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("register file DELETE", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const f = await prisma.registerFile.findUnique({ where: { id }, include: { resolution: { select: { publication: true, number: true } }, draft: { select: { number: true } } } });
    if (!f) throw new HttpError(404, "Nie znaleziono pliku.");
    if (f.resolution?.publication === "PUBLISHED" && f.role !== "ATTACHMENT") throw new HttpError(409, "Uchwała jest opublikowana - jej dokumentu nie można usunąć.");
    await prisma.registerFile.delete({ where: { id } });
    await deleteAttachmentFile(f.storedName).catch(() => {});
    await audit({ action: "RESOLUTION_REGISTER", description: `${f.draft ? `Projekt nr ${f.draft.number}` : `Uchwała nr ${f.resolution?.number}`}: usunięto plik „${f.fileName}”`, userId: session.user.id, metadata: { fileId: id } });
    return NextResponse.json({ ok: true });
  });
}
