import { AlignmentType, BorderStyle, VerticalMergeType, Document, Footer, Header, Packer, PageNumber, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, VerticalAlign, WidthType } from "docx";
import { renderPdf } from "@/lib/serverPdf";
import type { ReportVote, VotesReport } from "@/lib/votesReport";

/**
 * Raport z głosowań: każde głosowanie oddzielone czarną kreską - „Głosowanie nr N”, pod nim linia
 * kontekstu jak w raporcie indywidualnym, przedmiot, data i godzina zakończenia, tabela wyniku
 * z pełnym zestawem kolumn (za, przeciw, wstrzymało się, nie głosowało, nieobecni - także zera),
 * przy jawnych wyniki imienne. Bez oceny wyniku. Linie czarne. PDF Lato, DOCX Arial.
 */

const M = { l: 56, r: 56, t: 56, b: 52 };
const W = 595.28 - M.l - M.r;
const shortRef = (r: VotesReport) => `${r.meetingNumber ? `${r.meetingNumber} - ` : ""}${r.meetingName}`;
const caps = (t: string, o: Record<string, unknown> = {}) => ({ text: t.toUpperCase(), fontSize: 6.8, bold: true, characterSpacing: 0.7, ...o });
const none = { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 0 };
const hair = (n: { table: { body: unknown[] } }, i: number) => (i === 0 || i === n.table.body.length ? 0 : 0.3);
const marks = (v: ReportVote) => [v.scopeLabel ? `Głosuje: ${v.scopeLabel}` : null, v.secret ? "Głosowanie tajne" : null].filter(Boolean).join("   ");
const grid = { hLineWidth: () => 0.6, vLineWidth: () => 0.6, hLineColor: () => "#000", vLineColor: () => "#000" };

function pdfVote(v: ReportVote, first: boolean): unknown[] {
  const head = { stack: [
    ...(first ? [] : [{ canvas: [{ type: "line", x1: 0, y1: 0, x2: W, y2: 0, lineWidth: 0.8, lineColor: "#000" }], margin: [0, 0, 0, 8] }]),
    { text: `Głosowanie nr ${v.number ?? "-"}`, bold: true, fontSize: 12 },
    { text: v.context, fontSize: 9.5, margin: [0, 3, 0, 0] },
    { text: v.when, fontSize: 9.5, margin: [0, 1, 0, 0] },
    ...(v.title && v.title !== v.context ? [{ text: v.title, bold: true, fontSize: 10.5, margin: [0, 4, 0, 0] }] : []),
    ...(v.description ? [{ text: v.description, fontSize: 8.5, margin: [0, 2, 0, 0] }] : []),
    ...(marks(v) ? [{ text: marks(v), fontSize: 8.5, bold: true, margin: [0, 3, 0, 0] }] : []),
    { table: { widths: v.table.map(() => "*"), body: [
      v.table.map(([l]) => caps(l, { fontSize: 6.6, characterSpacing: 0.4, alignment: "center" })),
      v.table.map(([, n]) => ({ text: String(n), bold: true, fontSize: 13, alignment: "center" })),
    ] }, layout: { ...grid, paddingLeft: () => 3, paddingRight: () => 3, paddingTop: () => 3, paddingBottom: () => 3 }, margin: [0, 8, 0, 0] },
  ], unbreakable: true, margin: [0, first ? 0 : 16, 0, 0] };
  const out: unknown[] = [head];

  if (v.rows?.length && v.rowHeader) {
    out.push({
      table: { headerRows: 1, keepWithHeaderRows: 1, dontBreakRows: true, widths: ["*", ...v.rowHeader.slice(1).map(() => 50)], body: [
        v.rowHeader.map((h, i) => caps(h, { alignment: i ? "center" : "left" })),
        ...v.rows.map((x) => [x.label, ...x.cells.map((c) => ({ text: c, alignment: "center", bold: true }))]),
      ] },
      layout: { ...grid, paddingLeft: () => 4, paddingRight: () => 4, paddingTop: () => 2.5, paddingBottom: () => 2.5 },
      fontSize: 9, margin: [0, 6, 0, 0],
    });
  }
  if (v.names.length) {
    out.push({ stack: v.names.map((g) => ({ text: [{ text: `${g.label} (${g.names.length}): `, bold: true }, g.names.join(", ")], margin: [0, 0, 0, 2.5] })), fontSize: 8.8, alignment: "justify", margin: [0, 7, 0, 0] });
  }
  if (v.notes.length) out.push({ stack: v.notes.map((n) => ({ text: n })), fontSize: 8, margin: [0, 4, 0, 0] });
  return out;
}

function pdfParticipation(r: VotesReport): unknown[] {
  return r.participation.flatMap((t) => [
    { text: `Udział w głosowaniach jawnych: ${t.organ}`, bold: true, fontSize: 12, margin: [0, 22, 0, 2], headlineLevel: 1 },
    { text: `Głosowań jawnych w zakresie raportu: ${t.total}. Udział oznacza oddanie głosu, także wstrzymującego się.`, fontSize: 8.5, margin: [0, 0, 0, 6] },
    { table: { headerRows: 1, dontBreakRows: true, widths: [20, "*", 64, 64, 50], body: [
      ["Lp.", "Nazwisko i imię", "Głosował(a)", "Uprawniony(a)", "Udział"].map((h, i) => caps(h, { alignment: i >= 2 ? "right" : "left" })),
      ...t.rows.map((x, i) => [{ text: `${i + 1}.`, alignment: "right" }, x.name, { text: String(x.voted), alignment: "right" }, { text: String(x.eligible), alignment: "right" },
        { text: x.eligible ? `${Math.round((x.voted / x.eligible) * 100)}%` : "-", alignment: "right", bold: true }]),
    ] }, layout: { ...none, hLineColor: () => "#000", hLineWidth: (i: number, n: { table: { body: unknown[] } }) => (i === 1 ? 0.8 : hair(n, i)), paddingTop: () => 2.5, paddingBottom: () => 2.5, paddingRight: () => 4 }, fontSize: 9 },
  ]);
}

export async function votesReportPdf(r: VotesReport): Promise<Buffer> {
  const content: unknown[] = [
    { text: r.organization, fontSize: 9.5 },
    { text: "Raport z głosowań", bold: true, fontSize: 16, margin: [0, 2, 0, 1] },
    { text: `${shortRef(r)}${r.dateText ? `, ${r.dateText}` : ""}`, fontSize: 9.5 },
    { canvas: [{ type: "line", x1: 0, y1: 0, x2: W, y2: 0, lineWidth: 1.4, lineColor: "#000" }], margin: [0, 8, 0, 14] },
  ];
  if (!r.votes.length) content.push({ text: "Brak zamkniętych głosowań w wybranym zakresie." });
  r.votes.forEach((v, i) => content.push(...pdfVote(v, i === 0)));
  content.push(...pdfParticipation(r));
  return renderPdf({
    info: { title: `Raport z głosowań - ${shortRef(r)}` },
    pageSize: "A4",
    pageMargins: [M.l, M.t, M.r, M.b],
    defaultStyle: { font: "Lato", fontSize: 9, lineHeight: 1.1 },
    header: (page: number) => (page > 1 ? { text: `${shortRef(r)} - raport z głosowań`, fontSize: 7.5, margin: [M.l, 26, M.r, 0] } : null),
    footer: (cp: number, pc: number) => ({ text: `Strona ${cp} z ${pc}`, alignment: "right", fontSize: 7.5, margin: [M.l, 20, M.r, 0] }),
    pageBreakBefore: (node: { headlineLevel?: number; startPosition: { top: number; pageInnerHeight: number } }) =>
      node.headlineLevel === 1 && node.startPosition.top > node.startPosition.pageInnerHeight - 90,
    content,
  });
}

// ─── DOCX: te same tabele jako rzeczywiste tabele Worda ─────────────────

const FONT = "Arial";
const LINE = { style: BorderStyle.SINGLE, size: 4, color: "000000" };
const BORDERS = { top: LINE, bottom: LINE, left: LINE, right: LINE };
const run = (text: string, o: { bold?: boolean; size?: number } = {}) => new TextRun({ text, bold: o.bold, size: o.size ?? 17, font: FONT });
const para = (text: string, o: { bold?: boolean; size?: number; center?: boolean; keepNext?: boolean } = {}) =>
  new Paragraph({ alignment: o.center ? AlignmentType.CENTER : undefined, keepNext: o.keepNext, keepLines: true, spacing: { before: 30, after: 30 }, children: text.split("\n").flatMap((t, i) => (i ? [new TextRun({ break: 1 }), run(t, o)] : [run(t, o)])) });
function c(text: string, o: { span?: number; grey?: boolean; bold?: boolean; center?: boolean; size?: number; w?: number; keepNext?: boolean; merge?: "start" | "cont"; paras?: Paragraph[] } = {}) {
  return new TableCell({
    columnSpan: o.span,
    verticalMerge: o.merge === "start" ? VerticalMergeType.RESTART : o.merge === "cont" ? VerticalMergeType.CONTINUE : undefined, borders: BORDERS, verticalAlign: VerticalAlign.CENTER,
    width: o.w ? { size: o.w, type: WidthType.DXA } : undefined,
    shading: o.grey ? { type: ShadingType.CLEAR, color: "auto", fill: "E6E6E6" } : undefined,
    margins: { left: 80, right: 80 },
    children: o.paras ?? [para(text, { bold: o.bold, center: o.center, size: o.size, keepNext: o.keepNext })],
  });
}
const row = (cells: TableCell[], o: { header?: boolean } = {}) => new TableRow({ cantSplit: true, tableHeader: o.header, children: cells });
const table = (rows: TableRow[], cols: number[]) => new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, columnWidths: cols, rows });

const NONE = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const HAIR = { style: BorderStyle.SINGLE, size: 2, color: "000000" };
const RULE = { style: BorderStyle.SINGLE, size: 6, color: "000000" };
const nb = { top: NONE, bottom: NONE, left: NONE, right: NONE };
function cell(children: Paragraph[], o: { span?: number; fill?: boolean; bottom?: typeof HAIR; left?: typeof HAIR; w?: number } = {}) {
  return new TableCell({
    columnSpan: o.span, verticalAlign: VerticalAlign.CENTER,
    width: o.w ? { size: o.w, type: WidthType.DXA } : undefined,
    borders: { ...nb, bottom: o.bottom ?? NONE, left: o.left ?? NONE },
    shading: o.fill ? { type: ShadingType.CLEAR, color: "auto", fill: "E3E3E3" } : undefined,
    margins: { left: 100, right: 100, top: 30, bottom: 30 },
    children,
  });
}
const p2 = (runs: TextRun[], o: { right?: boolean; keepNext?: boolean; after?: number; before?: number } = {}) =>
  new Paragraph({ alignment: o.right ? AlignmentType.RIGHT : undefined, keepNext: o.keepNext ?? true, keepLines: true, spacing: { before: o.before ?? 0, after: o.after ?? 0 }, children: runs });
const t = (text: string, o: { bold?: boolean; size?: number; white?: boolean; caps?: boolean } = {}) =>
  new TextRun({ text: o.caps ? text.toUpperCase() : text, bold: o.bold, size: o.size ?? 17, font: FONT, color: o.white ? "FFFFFF" : undefined, characterSpacing: o.caps ? 14 : undefined });
const plainTable = (rows: TableRow[], cols: number[]) => new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, columnWidths: cols, borders: { ...nb, insideHorizontal: NONE, insideVertical: NONE }, rows });

function docxVote(v: ReportVote, first: boolean): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  out.push(new Paragraph({
    keepNext: true, keepLines: true, spacing: { before: first ? 0 : 280, after: 0 },
    border: first ? undefined : { top: { style: BorderStyle.SINGLE, size: 6, color: "000000", space: 8 } },
    children: [t(`Głosowanie nr ${v.number ?? "-"}`, { bold: true, size: 24 })],
  }));
  out.push(p2([t(v.context, { size: 19 })], { before: 60 }));
  out.push(p2([t(v.when, { size: 19 })], { before: 20 }));
  if (v.title && v.title !== v.context) out.push(p2([t(v.title, { bold: true, size: 21 })], { before: 80 }));
  if (v.description) out.push(p2([t(v.description, { size: 17 })], { before: 40 }));
  if (marks(v)) out.push(p2([t(marks(v), { bold: true, size: 17 })], { before: 60 }));
  out.push(new Paragraph({ keepNext: true, spacing: { before: 120, after: 0 }, children: [] }));
  const w = Math.floor(9600 / v.table.length);
  out.push(table([
    row(v.table.map(([l]) => c(l.toUpperCase(), { center: true, bold: true, size: 13, w, keepNext: true }))),
    row(v.table.map(([, n]) => c(String(n), { center: true, bold: true, size: 26, w }))),
  ], v.table.map(() => w)));
  if (v.rows?.length && v.rowHeader) {
    out.push(new Paragraph({ keepNext: true, spacing: { before: 100 }, children: [] }));
    out.push(table([
      row(v.rowHeader.map((h, i) => c(h.toUpperCase(), { bold: true, size: 13, center: i > 0 })), { header: true }),
      ...v.rows.map((x) => row([c(x.label), ...x.cells.map((cc) => c(cc, { center: true, bold: true }))])),
    ], [5800, ...v.rowHeader.slice(1).map(() => Math.floor(3800 / (v.rowHeader!.length - 1)))]));
  }
  if (v.names.length) {
    out.push(new Paragraph({ spacing: { before: 100 }, children: [] }));
    for (const g of v.names) out.push(new Paragraph({ alignment: AlignmentType.JUSTIFIED, spacing: { after: 50 }, children: [t(`${g.label} (${g.names.length}): `, { bold: true, size: 17 }), t(g.names.join(", "), { size: 17 })] }));
  }
  for (const n of v.notes) out.push(p2([t(n, { size: 15 })], { before: 60, keepNext: false }));
  return out;
}

export async function votesReportDocx(r: VotesReport): Promise<Buffer> {
  const body: (Paragraph | Table)[] = [
    new Paragraph({ children: [run(r.organization, { size: 19 })] }),
    new Paragraph({ spacing: { before: 40, after: 20 }, children: [run("Raport z głosowań", { bold: true, size: 32 })] }),
    new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: "000000", space: 8 } }, spacing: { after: 280 }, children: [run(`${shortRef(r)}${r.dateText ? `, ${r.dateText}` : ""}`, { size: 19 })] }),
  ];
  r.votes.forEach((v, i) => body.push(...docxVote(v, i === 0)));
  for (const t of r.participation) {
    body.push(new Paragraph({ keepNext: true, spacing: { before: 280, after: 40 }, children: [run(`Udział w głosowaniach jawnych: ${t.organ}`, { bold: true, size: 22 })] }));
    body.push(new Paragraph({ keepNext: true, spacing: { after: 80 }, children: [run(`Głosowań jawnych w zakresie raportu: ${t.total}. Udział oznacza oddanie głosu, także wstrzymującego się.`, { size: 16 })] }));
    body.push(table([
      row(["Lp.", "Nazwisko i imię", "Głosował(a)", "Uprawniony(a)", "Udział"].map((h, i) => c(h, { grey: true, center: i !== 1 })), { header: true }),
      ...t.rows.map((x, i) => row([c(`${i + 1}.`, { center: true }), c(x.name), c(String(x.voted), { center: true }), c(String(x.eligible), { center: true }), c(x.eligible ? `${Math.round((x.voted / x.eligible) * 100)}%` : "-", { center: true, bold: true })])),
    ], [600, 4400, 1400, 1400, 1200]));
  }
  const pageNo = () => new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ children: ["Strona ", PageNumber.CURRENT, " z ", PageNumber.TOTAL_PAGES], font: FONT, size: 15 })] });
  const doc = new Document({
    creator: "iOBRADY", title: `Raport z głosowań - ${shortRef(r)}`,
    styles: { default: { document: { run: { font: FONT, size: 17 } } } },
    sections: [{
      properties: { titlePage: true, page: { margin: { top: 1077, bottom: 1000, left: 900, right: 900, header: 520, footer: 520 } } },
      headers: { default: new Header({ children: [new Paragraph({ children: [run(`${shortRef(r)} - raport z głosowań`, { size: 15 })] })] }), first: new Header({ children: [new Paragraph({ children: [] })] }) },
      footers: { default: new Footer({ children: [pageNo()] }), first: new Footer({ children: [pageNo()] }) },
      children: body,
    }],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}
