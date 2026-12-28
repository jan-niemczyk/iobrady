import JSZip from "jszip";

/**
 * Tekst porządku z DOCX: każdy akapit to linia; akapit listy na poziomie 2+ (w:ilvl >= 1) albo
 * z wyraźnym wcięciem dostaje tabulator (podpunkt). Numery list Worda nie są w tekście, a ręczne
 * numery usuwa parseAgendaText.
 */
export async function docxAgendaText(buf: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file("word/document.xml")?.async("string");
  if (!xml) throw new Error("Plik nie jest dokumentem DOCX.");
  // Poziom listy nadany stylem (np. „List Number 2”, „Lista numerowana 2”) zamiast w akapicie.
  const styles = (await zip.file("word/styles.xml")?.async("string")) ?? "";
  const styleLvl = new Map<string, number>();
  for (const st of styles.matchAll(/<w:style [^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
    const ilvl = st[2].match(/<w:ilvl w:val="(\d+)"/)?.[1];
    const name = st[2].match(/<w:name w:val="([^"]+)"/)?.[1] ?? "";
    const byName = /(list|lista)[^"]*\s([2-9])$/i.exec(name)?.[2];
    if (ilvl != null) styleLvl.set(st[1], Number(ilvl));
    else if (byName) styleLvl.set(st[1], Number(byName) - 1);
  }
  const lines: string[] = [];
  for (const m of xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const p = m[0];
    const text = [...p.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>/g)].map((x) => (x[1] !== undefined ? x[1] : " ")).join("")
      .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").trim();
    if (!text) continue;
    const style = p.match(/<w:pStyle w:val="([^"]+)"/)?.[1];
    const lvl = Number(p.match(/<w:ilvl w:val="(\d+)"/)?.[1] ?? (style ? styleLvl.get(style) ?? 0 : 0));
    const left = Number(p.match(/<w:ind [^>]*w:(?:left|start)="(\d+)"/)?.[1] ?? 0);
    lines.push(`${lvl >= 1 || left >= 1000 ? "\t" : ""}${text}`);
  }
  return lines.join("\n");
}
