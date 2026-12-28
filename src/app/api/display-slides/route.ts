import { NextResponse } from "next/server";
import { writeFile, mkdir } from "fs/promises";
import path from "path";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { sniffImage } from "@/lib/imageSniff";

const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");
const LIMIT = 10_000_000;

/** Plansze obrazkowe (rozdz. 18.1). Wgranie nie wyświetla planszy. */
export async function GET() {
  return guarded("slides list", async () => {
    await requireOperator();
    return NextResponse.json({ slides: await prisma.displaySlide.findMany({ orderBy: { name: "asc" } }) });
  });
}

/** POST multipart: pola "file" (JPG, PNG, WEBP) i "name". */
export async function POST(req: Request) {
  return guarded("slides upload", async () => {
    const session = await requireOperator();
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    const name = String(form?.get("name") ?? "").trim().slice(0, 200);
    if (!(file instanceof File)) throw new HttpError(400, "Nie wybrano pliku.");
    if (!name) throw new HttpError(400, "Podaj nazwę planszy.");
    if (file.size > LIMIT) throw new HttpError(413, "Obraz jest za duży (maks. 10 MB).");
    const buf = Buffer.from(await file.arrayBuffer());
    const ext = sniffImage(buf, false);
    if (!ext) throw new HttpError(415, "Dozwolone obrazy: JPG, PNG, WEBP.");
    await mkdir(UPLOAD_DIR, { recursive: true });
    const filename = `slide-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    await writeFile(path.join(UPLOAD_DIR, filename), buf);
    const slide = await prisma.displaySlide.create({ data: { name, imageUrl: `/api/uploads/${filename}` } });
    await audit({ action: "SCREEN_CHANGED", description: `Wgrano planszę „${name}”`, userId: session.user.id, metadata: { slideId: slide.id } });
    return NextResponse.json({ ok: true, slide });
  });
}
