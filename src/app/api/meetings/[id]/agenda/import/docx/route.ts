import { NextResponse } from "next/server";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { docxAgendaText } from "@/lib/agendaDocx";

/** POST (multipart, pole file) - tekst porządku z DOCX do podglądu przed importem. Nic nie zapisuje. */
export async function POST(req: Request) {
  return guarded("agenda import docx", async () => {
    await requireOperator();
    const form = await req.formData().catch(() => null);
    const f = form?.get("file");
    if (!f || typeof f === "string") throw new HttpError(400, "Brak pliku.");
    if (f.size > 10 * 1024 * 1024) throw new HttpError(413, "Plik jest za duży (limit 10 MB).");
    const buf = Buffer.from(await f.arrayBuffer());
    if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw new HttpError(400, "Plik nie jest dokumentem DOCX.");
    try { return NextResponse.json({ text: await docxAgendaText(buf) }); }
    catch { throw new HttpError(400, "Nie udało się odczytać dokumentu."); }
  });
}
