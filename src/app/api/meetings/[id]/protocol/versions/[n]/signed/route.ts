import { NextResponse } from "next/server";
import crypto from "crypto";
import path from "path";
import { readFile } from "fs/promises";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { readUpload } from "@/lib/registerFiles";
import { ATTACHMENTS_DIR } from "@/lib/attachments";
import { fileResponse } from "@/lib/serverPdf";
import { ensureProtocol } from "@/lib/meetingProtocol";

type Ctx = { params: Promise<{ id: string; n: string }> };

async function versionOf(id: string, n: string) {
  const p = await ensureProtocol(id);
  const v = await prisma.protocolVersion.findUnique({ where: { protocolId_version: { protocolId: p.id, version: Number(n) } } });
  if (!v) throw new HttpError(404, "Nie znaleziono wersji.");
  return v;
}

/** POST - dołączenie podpisanego pliku do zatwierdzonej wersji (oryginał bez zmian). */
export async function POST(req: Request, ctx: Ctx) {
  return guarded("protocol signed POST", async () => {
    const session = await requireOperator();
    const { id, n } = await ctx.params;
    const v = await versionOf(id, n);
    const u = await readUpload(req);
    const buf = await readFile(path.join(ATTACHMENTS_DIR, u.storedName));
    await prisma.protocolVersion.update({ where: { id: v.id }, data: { signedFileName: u.fileName, signedStoredName: u.storedName, signedMimeType: u.mimeType, signedSizeBytes: u.sizeBytes, signedSha256: crypto.createHash("sha256").update(buf).digest("hex"), signedAt: new Date() } });
    await audit({ action: "PROTOCOL_UPDATED", description: `Protokół, wersja ${n}: dołączono podpisany plik`, meetingId: id, userId: session.user.id, metadata: { version: Number(n), fileName: u.fileName } });
    return NextResponse.json({ ok: true });
  });
}

/** GET - pobranie podpisanego pliku. */
export async function GET(_req: Request, ctx: Ctx) {
  return guarded("protocol signed GET", async () => {
    await requireOperator();
    const { id, n } = await ctx.params;
    const v = await versionOf(id, n);
    if (!v.signedStoredName) throw new HttpError(404, "Brak podpisanego pliku.");
    const buf = await readFile(path.join(ATTACHMENTS_DIR, path.basename(v.signedStoredName))).catch(() => null);
    if (!buf) throw new HttpError(404, "Plik jest niedostępny.");
    return fileResponse(buf, v.signedFileName ?? "protokol.pdf", v.signedMimeType ?? "application/pdf");
  });
}
void NextResponse;
