import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator, requireRegistersEnabled } from "@/lib/registers";
import { readUpload } from "@/lib/registerFiles";

/** POST (multipart: file, role=FINAL|SIGNED|ATTACHMENT) - ostateczny dokument, podpisany plik albo załącznik uchwały. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("resolution file POST", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const { id } = await ctx.params;
    const r = await prisma.resolution.findUnique({ where: { id }, select: { number: true } });
    if (!r) throw new HttpError(404, "Nie znaleziono uchwały.");
    const u = await readUpload(req);
    const role = String(u.form?.get("role") ?? "ATTACHMENT");
    if (!["FINAL", "SIGNED", "ATTACHMENT"].includes(role)) throw new HttpError(400, "Nieprawidłowy rodzaj pliku.");
    const f = await prisma.registerFile.create({ data: { resolutionId: id, role, fileName: u.fileName, storedName: u.storedName, mimeType: u.mimeType, sizeBytes: u.sizeBytes, uploadedById: session.user.id } });
    const label = role === "FINAL" ? "ostateczny dokument" : role === "SIGNED" ? "podpisany plik" : "załącznik";
    await audit({ action: "RESOLUTION_REGISTER", description: `Uchwała nr ${r.number}: dodano ${label} „${u.fileName}”`, userId: session.user.id, metadata: { resolutionId: id, fileId: f.id } });
    return NextResponse.json({ ok: true, id: f.id });
  });
}
