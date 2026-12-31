import path from "path";
import { prisma } from "@/lib/db";
import { PRINT_FAMILY, PRINT_STYLES, printFontFile, printFontOf, type PrintFont, type PrintStyle } from "@/lib/printFonts";

/**
 * Generowanie PDF po stronie serwera (pdfmake, czcionka wydruków z ustawień, pliki w public/fonts).
 * Wszystkie wydruki PDF powstają tutaj: jeden kod, ten sam wynik, uprawnienia sprawdzane przy pobraniu.
 */
type DocDefinition = Record<string, unknown>;

let fontCache: { at: number; font: PrintFont } | null = null;
/** Czcionka wydruków z ustawień (pamiętana 10 s; zmiana w ustawieniach czyści pamięć). */
export async function currentPrintFont(): Promise<PrintFont> {
  if (fontCache && Date.now() - fontCache.at < 10_000) return fontCache.font;
  const s = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { printFont: true } }).catch(() => null);
  fontCache = { at: Date.now(), font: printFontOf(s?.printFont) };
  return fontCache.font;
}
export function invalidatePrintFont() { fontCache = null; }

export async function renderPdf(doc: DocDefinition): Promise<Buffer> {
  // pdfmake ładowany dynamicznie (pakiet zewnętrzny serwera - next.config serverExternalPackages).
  const mod = await import("pdfmake");
  const PdfPrinter = (mod as unknown as { default: new (fonts: unknown) => { createPdfKitDocument: (d: unknown) => NodeJS.ReadableStream & { end: () => void } } }).default;
  const dir = path.join(process.cwd(), "public", "fonts");
  const font = await currentPrintFont();
  const files = Object.fromEntries((Object.keys(PRINT_STYLES) as PrintStyle[]).map((k) => [k, path.join(dir, printFontFile(font, k))]));
  const printer = new PdfPrinter({ [PRINT_FAMILY]: files });
  const pdf = printer.createPdfKitDocument({ defaultStyle: { font: PRINT_FAMILY, fontSize: 10 }, ...doc });
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    pdf.on("data", (c: Buffer) => chunks.push(c));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
    pdf.end();
  });
}

/** Nagłówek Content-Disposition z nazwą z polskimi znakami (RFC 6266: filename* + zapasowa ASCII). */
export function contentDisposition(fileName: string, inline = false): string {
  const ascii = fileName.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").replace(/Ł/g, "L").replace(/[^A-Za-z0-9._ ()-]/g, "_").slice(0, 200) || "plik";
  const enc = encodeURIComponent(fileName).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${enc}`;
}

/** Odpowiedź z plikiem do pobrania (nazwa z polskimi znakami wg RFC 6266). */
export function fileResponse(buf: Buffer, fileName: string, contentType: string): Response {
  return new Response(new Uint8Array(buf), {
    headers: { "Content-Type": contentType, "Content-Disposition": contentDisposition(fileName), "Cache-Control": "private, no-store" },
  });
}

/** Nazwa pliku bez znaków niedozwolonych w systemach plików (np. „/” z numeru posiedzenia). */
export const safeFileName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 150) || "dokument";

/** PDF wyrenderowany na serwerze jako plik do pobrania. */
export async function pdfResponse(doc: DocDefinition, fileName: string): Promise<Response> {
  return fileResponse(await renderPdf(doc), `${safeFileName(fileName)}.pdf`, MIME.pdf);
}

export const MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip",
};
