/**
 * Czcionka wszystkich wydruków PDF (ustawienie Settings.printFont). Szablony PDF używają
 * logicznej nazwy rodziny PRINT_FAMILY; pliki tej rodziny wybiera ustawienie:
 * serwer (lib/serverPdf) czyta je z bazy, generatory w przeglądarce pobierają je z
 * /api/print-font/<odmiana>. Pliki TTF w public/fonts (licencje obok plików).
 */
export const PRINT_FONTS = [
  { value: "Lato", label: "Lato" },
  { value: "Arimo", label: "Arimo" },
  { value: "Archivo", label: "Archivo" },
  { value: "Inter", label: "Inter" },
  { value: "Roboto", label: "Roboto" },
  { value: "FreeSans", label: "FreeSans (GNU FreeFont)" },
] as const;

export type PrintFont = (typeof PRINT_FONTS)[number]["value"];
export const PRINT_FAMILY = "Lato";
export const PRINT_STYLES = { normal: "Regular", bold: "Bold", italics: "Italic", bolditalics: "BoldItalic" } as const;
export type PrintStyle = keyof typeof PRINT_STYLES;

export function printFontOf(v: string | null | undefined): PrintFont {
  return PRINT_FONTS.some((f) => f.value === v) ? (v as PrintFont) : "Lato";
}

export function printFontFile(font: PrintFont, style: PrintStyle): string {
  return `${font}-${PRINT_STYLES[style]}.ttf`;
}

/** Definicja rodziny dla pdfmake w przeglądarce (pliki z bieżącego ustawienia). */
export function clientPrintFonts(origin: string): Record<string, Record<PrintStyle, string>> {
  const url = (s: PrintStyle) => `${origin}/api/print-font/${s}`;
  return { [PRINT_FAMILY]: { normal: url("normal"), bold: url("bold"), italics: url("italics"), bolditalics: url("bolditalics") } };
}
