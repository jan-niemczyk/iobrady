import { HttpError } from "@/lib/booth";
import { ALLOWED_ATTACHMENT_MIME, MAX_ATTACHMENT_SIZE, saveAttachmentFile, sniffAttachment } from "@/lib/attachments";

/** Odczyt i walidacja przesłanego pliku (typ rozpoznany po zawartości, limit rozmiaru). */
export async function readUpload(req: Request) {
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) throw new HttpError(400, "Brak pliku");
  if (file.size > MAX_ATTACHMENT_SIZE) throw new HttpError(400, "Plik za duży (max 20 MB)");
  const buffer = Buffer.from(await file.arrayBuffer());
  const mime = sniffAttachment(buffer);
  if (!mime || !ALLOWED_ATTACHMENT_MIME[mime] || (file.type && file.type !== mime))
    throw new HttpError(400, "Zawartość pliku nie odpowiada jego typowi. Dozwolone: PDF, DOCX, XLSX, PNG, JPG, WEBP.");
  const { storedName } = await saveAttachmentFile(buffer, mime);
  const fileName = (file.name || "plik").replace(/[\\/\0]/g, "_").slice(0, 200);
  return { form, fileName, storedName, mimeType: mime, sizeBytes: buffer.length };
}
