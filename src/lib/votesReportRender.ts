import { AlignmentType, BorderStyle, Document, Footer, Packer, PageNumber, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, VerticalAlign, WidthType } from "docx";
import { renderPdf } from "@/lib/serverPdf";
import { fmtWeight } from "@/lib/weightedVotes";
import { withDateText } from "@/lib/meetingName";
import { PRINT_FAMILY } from "@/lib/printFonts";
import { FS, groupHeadText, listNonVoting, listNonVotingTables, listVoterBlocks, listVoters } from "@/lib/listTablesPdf";
import type { ReportSection, ReportVote, VotesReport } from "@/lib/votesReport";
import { docxHeadingStyles, H1, H2, H3, type DocxHeading } from "@/lib/docxHeadings";

/**
 * Raport z głosowań: nagłówek z organem i posiedzeniem, potem kolejne głosowania - szary pas
 * „Głosowanie nr N”, kontekst, przedmiot, rodzaj z datą i godziną, dwie kolumny liczb (skład
 * i obecność | głosy) i wiersze imienne w pełnym zestawie (puste z „-”). Lista jawna: wyniki
 * imienne z kolumnami kandydatur. Pakiet: blok dla każdej pozycji. Bez oceny wyniku.
 * Linie czarne, wypełnienia szare. PDF: czcionka wydruków z ustawień, DOCX: Arial.
 */

const M = { l: 50, r: 50, t: 48, b: 50 };
const W = 595.28 - M.l - M.r;
const GAP = 16;
const shortRef = (r: VotesReport) => `${r.meetingNumber ? `${r.meetingNumber} - ` : ""}${r.meetingName}`;
const titleOf = (r: VotesReport) => (!r.dateText ? r.meetingName : /^część|,/.test(r.dateText) ? `${r.meetingName}, ${r.dateText}` : withDateText(r.meetingName, r.dateText));
const caps = (t: string) => t.toUpperCase();
const LINE = "#000000";

// ─── PDF ───────────────────────────────────────────────────────────────

// Szary pas wystaje poza szerokość tekstu o własne wcięcie: napis zaczyna się w linii reszty tekstu.
const BLEED = 6;
const pdfBand = (text: string) => ({
  table: { widths: [W + 2 * BLEED], body: [[{ text, bold: true, fontSize: 10.5, fillColor: "#e6e6e6", margin: [BLEED, 3.5, BLEED, 3.5] }]] },
  layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 0 },
  margin: [-BLEED, 0, -BLEED, 0],
});

const ruled = (rows: number) => ({
  hLineWidth: (i: number) => (i <= rows ? 0.6 : 0), vLineWidth: () => 0, hLineColor: () => LINE,
  paddingLeft: () => 2, paddingRight: () => 2, paddingTop: () => 2.2, paddingBottom: () => 0.6,
});

function statTable(rows: [string, number][]) {
  if (!rows.length) return { text: "" };
  // Sumy wag (rozdz. 24) bywają długie: kolumna liczby rośnie z najdłuższą wartością.
  const numW = Math.max(40, ...rows.map(([, n]) => fmtWeight(n).length * 5.4));
  return {
    table: { widths: ["*", numW], body: rows.map(([l, n]) => [
      { text: caps(l), fontSize: 7, bold: true, characterSpacing: 0.8, margin: [0, 1.6, 0, 0] },
      { text: fmtWeight(n), bold: true, fontSize: 9, alignment: "right" },
    ]) },
    layout: ruled(rows.length),
  };
}

function pdfSection(s: ReportSection): unknown[] {
  const out: unknown[] = [];
  if (s.heading) out.push({ text: s.heading, bold: true, fontSize: 9, margin: [0, 8, 0, 3] });
  out.push({ columns: [{ width: (W - GAP) / 2, stack: [statTable(s.left)] }, { width: (W - GAP) / 2, stack: [statTable(s.right)] }], columnGap: GAP, margin: [0, s.heading ? 0 : 6, 0, 0] });
  if (s.names.length) {
    out.push({
      table: { widths: [128, "*"], dontBreakRows: true, body: s.names.map((g) => [
        { text: `${g.label} (${g.names.length})`, bold: true },
        { text: g.names.length ? g.names.join(", ") : "-" },
      ]) },
      layout: { hLineWidth: (i: number) => (i === 0 ? 0 : 0.6), vLineWidth: () => 0, hLineColor: () => LINE, paddingLeft: () => 0, paddingRight: () => 4, paddingTop: () => 3.4, paddingBottom: () => 2.6 },
      fontSize: 8.8, margin: [0, 12, 0, 0],
    });
  }
  return out;
}

// Lista jawna: dosłownie tabele z raportu jednostkowego (wspólny kod).
function pdfListNamed(v: ReportVote): unknown[] {
  if (!v.listData) return [];
  return [{ text: "Wyniki imienne", bold: true, fontSize: FS, margin: [0, 12, 0, 3] }, ...listVoterBlocks(v.listData), ...listNonVotingTables(v.listData)];
}

function pdfVote(v: ReportVote, first: boolean): unknown[] {
  const [s0, ...rest] = v.sections;
  const head = { stack: [
    pdfBand(`Głosowanie nr ${v.number ?? "-"}`),
    ...(v.contextLine ? [{ text: v.contextLine, fontSize: 8, margin: [0, 7, 0, 0] }] : [{ text: "", margin: [0, 3, 0, 0] }]),
    { text: v.title, bold: true, fontSize: 11.5, margin: [0, 2, 0, 0] },
    ...(v.description ? [{ text: v.description, fontSize: 8.5, margin: [0, 2, 0, 0] }] : []),
    { text: `${v.kindLine}${v.scopeLabel ? `. Głosuje: ${v.scopeLabel}` : ""}`, fontSize: 8, margin: [0, 3, 0, 0] },
    ...(s0 ? pdfSection(s0) : []),
  ], unbreakable: true, margin: [0, first ? 0 : 20, 0, 0] };
  const out: unknown[] = [head];
  for (const s of rest) out.push({ stack: pdfSection(s), unbreakable: true });
  out.push(...pdfListNamed(v));
  if (v.notes.length) out.push({ stack: v.notes.map((n) => ({ text: n })), fontSize: 8, margin: [0, 6, 0, 0] });
  return out;
}

function pdfParticipation(r: VotesReport): unknown[] {
  return r.participation.flatMap((t) => [
    { ...pdfBand(`Udział w głosowaniach jawnych: ${t.organ}`), margin: [-BLEED, 22, -BLEED, 0], headlineLevel: 1 },
    { text: `Głosowań jawnych w zakresie raportu: ${t.total}. Udział oznacza oddanie głosu, także wstrzymującego się.`, fontSize: 8, margin: [0, 6, 0, 6] },
    { table: { headerRows: 1, dontBreakRows: true, widths: [22, "*", 60, 60, 46], body: [
      ["Lp.", "Nazwisko i imię", "Głosowało", "Uprawnione", "Udział"].map((h, i) => ({ text: h, bold: true, alignment: i >= 2 ? "right" : "left" })),
      ...t.rows.map((x, i) => [{ text: String(i + 1), alignment: "right" }, x.name, { text: String(x.voted), alignment: "right" }, { text: String(x.eligible), alignment: "right" },
        { text: x.eligible ? `${Math.round((x.voted / x.eligible) * 100)}%` : "-", alignment: "right", bold: true }]),
    ] }, layout: { hLineWidth: (i: number) => (i <= 1 ? 0.8 : 0.4), vLineWidth: () => 0, hLineColor: () => LINE, paddingLeft: () => 3, paddingRight: () => 3, paddingTop: () => 2.4, paddingBottom: () => 2 }, fontSize: 8.8 },
  ]);
}

export async function votesReportPdf(r: VotesReport): Promise<Buffer> {
  const content: unknown[] = [
    ...(r.organization ? [{ text: caps(r.organization), fontSize: 8, bold: true, characterSpacing: 1.2 }] : []),
    { text: titleOf(r), bold: true, fontSize: 14.5, margin: [0, 4, 0, 0] },
    { canvas: [{ type: "line", x1: 0, y1: 0, x2: W, y2: 0, lineWidth: 1.2, lineColor: LINE }], margin: [0, 9, 0, 16] },
  ];
  if (!r.votes.length) content.push({ text: "Brak zamkniętych głosowań w wybranym zakresie." });
  r.votes.forEach((v, i) => content.push(...pdfVote(v, i === 0)));
  content.push(...pdfParticipation(r));
  return renderPdf({
    info: { title: `Raport z głosowań - ${shortRef(r)}` },
    pageSize: "A4",
    pageMargins: [M.l, M.t, M.r, M.b],
    defaultStyle: { font: PRINT_FAMILY, fontSize: 9, lineHeight: 1.12 },
    footer: (cp: number, pc: number) => ({ text: `Strona ${cp} z ${pc}`, alignment: "right", fontSize: 7.5, margin: [M.l, 22, M.r, 0] }),
    pageBreakBefore: (node: { headlineLevel?: number; startPosition: { top: number; pageInnerHeight: number } }) =>
      node.headlineLevel === 1 && node.startPosition.top > node.startPosition.pageInnerHeight - 90,
    content,
  });
}

// ─── DOCX: ten sam układ w tabelach Worda ─────────────────────────────

const FONT = "Arial";
const NONE = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const HAIR = { style: BorderStyle.SINGLE, size: 4, color: "000000" };
const THICK = { style: BorderStyle.SINGLE, size: 8, color: "000000" };
type Border = typeof HAIR;
const t = (text: string, o: { bold?: boolean; size?: number; caps?: boolean } = {}) =>
  new TextRun({ text: o.caps ? text.toUpperCase() : text, bold: o.bold, size: o.size ?? 18, font: FONT, characterSpacing: o.caps ? 16 : undefined });
const p = (runs: TextRun[], o: { right?: boolean; center?: boolean; before?: number; after?: number; keepNext?: boolean; bottom?: Border; heading?: DocxHeading } = {}) =>
  new Paragraph({
    heading: o.heading,
    alignment: o.right ? AlignmentType.RIGHT : o.center ? AlignmentType.CENTER : undefined,
    keepNext: o.keepNext ?? true, keepLines: true, spacing: { before: o.before ?? 0, after: o.after ?? 0 },
    border: o.bottom ? { bottom: { ...o.bottom, space: 6 } } : undefined,
    children: runs,
  });
function cell(children: Paragraph[], o: { w: number; top?: Border; bottom?: Border }) {
  return new TableCell({
    width: { size: o.w, type: WidthType.DXA }, verticalAlign: VerticalAlign.CENTER,
    borders: { top: o.top ?? NONE, bottom: o.bottom ?? NONE, left: NONE, right: NONE },
    margins: { left: 60, right: 60, top: 40, bottom: 30 },
    children,
  });
}
const tbl = (rows: TableRow[], cols: number[]) => new Table({
  width: { size: cols.reduce((a, b) => a + b, 0), type: WidthType.DXA }, columnWidths: cols,
  borders: { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE }, rows,
});
const TW = 9638; // szerokość tekstu przy marginesach 1134
// Szary pas nagłówka głosowania: komórka z marginesami (cieniowanie akapitu jest za niskie).
const BLEED_DXA = 120;
const band = (text: string, heading: DocxHeading = H2) => new Table({
  width: { size: TW + 2 * BLEED_DXA, type: WidthType.DXA }, columnWidths: [TW + 2 * BLEED_DXA], indent: { size: -BLEED_DXA, type: WidthType.DXA },
  borders: { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE },
  rows: [new TableRow({ cantSplit: true, children: [new TableCell({
    width: { size: TW + 2 * BLEED_DXA, type: WidthType.DXA }, verticalAlign: VerticalAlign.CENTER,
    borders: { top: NONE, bottom: NONE, left: NONE, right: NONE },
    shading: { type: ShadingType.CLEAR, color: "auto", fill: "E6E6E6" },
    margins: { left: BLEED_DXA, right: BLEED_DXA, top: 70, bottom: 70 },
    children: [p([t(text, { bold: true, size: 21 })], { heading })],
  })] })],
});
const spacer = (before = 120) => new Paragraph({ keepNext: true, spacing: { before, after: 0 }, children: [] });

function docxSection(s: ReportSection): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  if (s.heading) out.push(p([t(s.heading, { bold: true, size: 18 })], { before: 160, after: 60, heading: H3 }));
  else out.push(spacer(100));
  const half = Math.floor((TW - 300) / 2);
  const NW = Math.max(800, ...[...s.left, ...s.right].map(([, v]) => fmtWeight(v).length * 115));
  const n = Math.max(s.left.length, s.right.length);
  const side = (x: [string, number] | undefined, i: number) => x
    ? [cell([p([t(x[0], { bold: true, size: 14, caps: true })])], { w: half - NW, top: i === 0 ? HAIR : undefined, bottom: HAIR }),
      cell([p([t(fmtWeight(x[1]), { bold: true, size: 19 })], { right: true })], { w: NW, top: i === 0 ? HAIR : undefined, bottom: HAIR })]
    : [cell([p([])], { w: half - NW }), cell([p([])], { w: NW })];
  out.push(tbl(Array.from({ length: n }, (_, i) => new TableRow({ cantSplit: true, children: [...side(s.left[i], i), cell([p([])], { w: 300 }), ...side(s.right[i], i)] })),
    [half - NW, NW, 300, half - NW, NW]));
  if (s.names.length) {
    out.push(spacer(160));
    out.push(tbl(s.names.map((g) => new TableRow({ cantSplit: true, children: [
      cell([p([t(`${g.label} (${g.names.length})`, { bold: true })])], { w: 2600, bottom: HAIR }),
      cell([p([t(g.names.length ? g.names.join(", ") : "-")], { keepNext: false })], { w: TW - 2600, bottom: HAIR }),
    ] })), [2600, TW - 2600]));
  }
  return out;
}

// Lista jawna: tabele jak w PDF (wspólne dane), z podziałem na kluby, gdy są włączone.
function docxListNamed(v: ReportVote): (Paragraph | Table)[] {
  const d = v.listData;
  if (!d) return [];
  const out: (Paragraph | Table)[] = [];
  const nCand = d.candidatesCount ?? 0;
  const head = (cells: Paragraph[][], ws: number[]) => new TableRow({ tableHeader: true, cantSplit: true, children: cells.map((c, i) => cell(c, { w: ws[i], top: THICK, bottom: HAIR })) });
  const showClub = d.groupsEnabled !== false;
  let titled = false;
  for (const g of d.groups ?? []) {
    const voters = listVoters(g);
    if (!titled) { out.push(p([t("Wyniki imienne", { bold: true })], { before: 200, after: 60, heading: H3 })); titled = true; }
    if (showClub) out.push(p([t(groupHeadText(g, true, d.isQuorum || d.isSecret), { bold: true })], { before: 120, after: 60 }));
    if (!voters.length) continue;
    const idx = Array.from({ length: nCand }, (_, i) => i);
    for (let k = 0; k < idx.length; k += 15) {
      const ch = idx.slice(k, k + 15);
      const cw = 560;
      const ws = [560, TW - 560 - ch.length * cw, ...ch.map(() => cw)];
      const rows = voters.map((x, i) => {
        const b = i === voters.length - 1 ? THICK : HAIR;
        return new TableRow({ cantSplit: true, children: [
          cell([p([t(String(i + 1))])], { w: ws[0], bottom: b }),
          cell([p([t(`${x.lastName} ${x.firstName}`.toUpperCase())])], { w: ws[1], bottom: b }),
          ...ch.map((ci, j) => cell([p([t(x.perCandidate?.[ci] ?? "")], { center: true })], { w: ws[2 + j], bottom: b })),
        ] });
      });
      out.push(tbl([
        head([[p([t("Lp.", { bold: true })])], [p([t("Nazwisko i imię", { bold: true })])], ...ch.map((ci) => [p([t(String(ci + 1), { bold: true })], { center: true })])], ws),
        ...rows,
      ], ws));
      out.push(spacer(80));
    }
  }
  const nv = listNonVoting(d);
  if (nv.length) {
    out.push(p([t("Niegłosujący i nieobecni", { bold: true })], { before: 160, after: 60, heading: H3 }));
    const ws = [560, TW - 560 - 800, 800];
    out.push(tbl([
      head([[p([t("Lp.", { bold: true })])], [p([t("Nazwisko i imię", { bold: true })])], [p([])]], ws),
      ...nv.map((x, i) => {
        const b = i === nv.length - 1 ? THICK : HAIR;
        return new TableRow({ cantSplit: true, children: [
          cell([p([t(String(i + 1))])], { w: ws[0], bottom: b }),
          cell([p([t(`${x.lastName} ${x.firstName}`.toUpperCase())])], { w: ws[1], bottom: b }),
          cell([p([t(x.mark === "nb." || !x.present ? "nb." : "ng.")], { center: true })], { w: ws[2], bottom: b }),
        ] });
      }),
    ], ws));
  }
  return out;
}

function docxVote(v: ReportVote, first: boolean): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  if (!first) out.push(spacer(360));
  out.push(band(`Głosowanie nr ${v.number ?? "-"}`));
  out.push(p([t(v.contextLine, { size: 16 })], { before: 120 }));
  out.push(p([t(v.title, { bold: true, size: 23 })], { before: 30 }));
  if (v.description) out.push(p([t(v.description, { size: 17 })], { before: 30 }));
  out.push(p([t(`${v.kindLine}${v.scopeLabel ? `. Głosuje: ${v.scopeLabel}` : ""}`, { size: 16 })], { before: 50 }));
  for (const s of v.sections) out.push(...docxSection(s));
  out.push(...docxListNamed(v));
  for (const n of v.notes) out.push(p([t(n, { size: 16 })], { before: 80, keepNext: false }));
  return out;
}

export async function votesReportDocx(r: VotesReport): Promise<Buffer> {
  const body: (Paragraph | Table)[] = [];
  if (r.organization) body.push(p([t(r.organization, { bold: true, size: 16, caps: true })]));
  body.push(p([t(titleOf(r), { bold: true, size: 29 })], { before: 60, after: 320, bottom: THICK, heading: H1 }));
  if (!r.votes.length) body.push(p([t("Brak zamkniętych głosowań w wybranym zakresie.")]));
  r.votes.forEach((v, i) => body.push(...docxVote(v, i === 0)));
  for (const pt of r.participation) {
    body.push(spacer(400), band(`Udział w głosowaniach jawnych: ${pt.organ}`));
    body.push(p([t(`Głosowań jawnych w zakresie raportu: ${pt.total}. Udział oznacza oddanie głosu, także wstrzymującego się.`, { size: 16 })], { before: 100, after: 100 }));
    const cols = [500, TW - 500 - 3 * 1100, 1100, 1100, 1100];
    const hd = ["Lp.", "Nazwisko i imię", "Głosowało", "Uprawnione", "Udział"];
    body.push(tbl([
      new TableRow({ tableHeader: true, cantSplit: true, children: hd.map((h, i) => cell([p([t(h, { bold: true })], { right: i >= 2 })], { w: cols[i], top: THICK, bottom: THICK })) }),
      ...pt.rows.map((x, i) => new TableRow({ cantSplit: true, children: [
        `${i + 1}`, x.name, String(x.voted), String(x.eligible), x.eligible ? `${Math.round((x.voted / x.eligible) * 100)}%` : "-",
      ].map((val, j) => cell([p([t(val, { bold: j === 4 })], { right: j !== 1, keepNext: false })], { w: cols[j], bottom: HAIR })) })),
    ], cols));
  }
  const pageNo = () => new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ children: ["Strona ", PageNumber.CURRENT, " z ", PageNumber.TOTAL_PAGES], font: FONT, size: 15 })] });
  const doc = new Document({
    creator: "iOBRADY", title: `Raport z głosowań - ${shortRef(r)}`,
    styles: { default: { document: { run: { font: FONT, size: 18 } }, ...docxHeadingStyles(FONT) } },
    sections: [{
      properties: { page: { margin: { top: 1000, bottom: 1000, left: 1134, right: 1134, header: 500, footer: 520 } } },
      footers: { default: new Footer({ children: [pageNo()] }), first: new Footer({ children: [pageNo()] }) },
      children: body,
    }],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}
