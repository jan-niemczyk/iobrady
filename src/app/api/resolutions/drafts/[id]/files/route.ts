import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator, requireRegistersEnabled } from "@/lib/registers";
import { readUpload } from "@/lib/registerFiles";
import { DRAFT_FILE_ROLE } from "@/lib/registerDraft";

/** POST (multipart: file, role=PRINT|AMENDMENT|SELF_AMENDMENT|OTHER, description) - skan druku, poprawki,
 *  autopoprawki albo innego materiału; przypisany do bieżącej wersji projektu. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("draft file POST", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const d = await prisma.resolutionDraft.findUnique({ where: { id }, select: { number: true, version: true } });
    if (!d) throw new HttpError(404, "Nie znaleziono projektu.");
    const u = await readUpload(req);
    const rawRole = String(u.form?.get("role") ?? "OTHER");
    const role = rawRole in DRAFT_FILE_ROLE ? rawRole : "OTHER";
    const description = String(u.form?.get("description") ?? "").trim().slice(0, 300) || null;
    const f = await prisma.registerFile.create({ data: { draftId: id, role, description, draftVersion: d.version, fileName: u.fileName, storedName: u.storedName, mimeType: u.mimeType, sizeBytes: u.sizeBytes, uploadedById: session.user.id } });
    await audit({ action: "RESOLUTION_REGISTER", description: `Projekt nr ${d.number}: dodano plik (${DRAFT_FILE_ROLE[role]}) „${u.fileName}”`, userId: session.user.id, metadata: { draftId: id, fileId: f.id } });
    return NextResponse.json({ ok: true, id: f.id });
  });
}
