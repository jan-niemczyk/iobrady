import { HeadingLevel } from "docx";

/**
 * Rozdz. 23: struktura nagłówków w DOCX (nawigacja w edytorze, czytniki ekranu, spis treści).
 * Style nagłówków są neutralne wizualnie - czarne, bez własnego rozmiaru, z odstępami jak w zwykłym akapicie dokumentu; wygląd
 * nadal określają właściwości akapitu i tekstu ustawione w generatorze.
 */
export const H1 = HeadingLevel.HEADING_1;
export const H2 = HeadingLevel.HEADING_2;
export const H3 = HeadingLevel.HEADING_3;
export type DocxHeading = typeof H1 | typeof H2 | typeof H3;

export function docxHeadingStyles(font: string, spacing: { before?: number; after?: number; line?: number } = { before: 0, after: 0 }) {
  // Odstępy podane jawnie: edytory nie zawsze dziedziczą je w stylach nagłówków z ustawień domyślnych.
  const style = (outlineLevel: number) => ({
    run: { font, color: "000000" },
    paragraph: { outlineLevel, spacing },
  });
  return { heading1: style(0), heading2: style(1), heading3: style(2) };
}
