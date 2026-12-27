import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator, requireRegistersEnabled } from "@/lib/registers";
import { readUpload } from "@/lib/registerFiles";

/** POST (multipart: file) - załącznik projektu, przypisany do bieżącej wersji treści. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("draft file POST", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const d = await prisma.resolutionDraft.findUnique({ where: { id }, select: { number: true, version: true } });
    if (!d) throw new HttpError(404, "Nie znaleziono projektu.");
    const u = await readUpload(req);
    const f = await prisma.registerFile.create({ data: { draftId: id, role: "ATTACHMENT", draftVersion: d.version, fileName: u.fileName, storedName: u.storedName, mimeType: u.mimeType, sizeBytes: u.sizeBytes, uploadedById: session.user.id } });
    await audit({ action: "RESOLUTION_REGISTER", description: `Projekt nr ${d.number}: dodano załącznik „${u.fileName}”`, userId: session.user.id, metadata: { draftId: id, fileId: f.id } });
    return NextResponse.json({ ok: true, id: f.id });
  });
}
