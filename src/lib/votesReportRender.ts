import { AlignmentType, BorderStyle, VerticalMergeType, Document, Footer, Header, Packer, PageNumber, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, VerticalAlign, WidthType } from "docx";
import { renderPdf } from "@/lib/serverPdf";
import type { ReportVote, VotesReport } from "@/lib/votesReport";

/**
 * Raport z głosowań: każde głosowanie jako pasek z numerem, punkt i przedmiot, godzina zakończenia,
 * ramka statystyk (głosy | skład | większość inna niż zwykła), przy jawnych wykaz imienny.
 * Bloki ciągiem, bez wymuszania nowej strony; kreski czarne, szare tylko tło paska. PDF Lato, DOCX Arial.
 */

const M = { l: 48, r: 48, t: 54, b: 50 };
const W = 595.28 - M.l - M.r;
const shortRef = (r: VotesReport) => `${r.meetingNumber ? `${r.meetingNumber} - ` : ""}${r.meetingName}`;
const caps = (t: string, o: Record<string, unknown> = {}) => ({ text: t.toUpperCase(), fontSize: 6.8, bold: true, characterSpacing: 0.7, ...o });
const none = { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 0 };
const hair = (n: { table: { body: unknown[] } }, i: number) => (i === 0 || i === n.table.body.length ? 0 : 0.3);

/** Komórki statystyk: głosy | skład | większość (gdy inna niż zwykła). Grupy oddzielone grubszą kreską. */
function statGroups(v: ReportVote): [string, number][][] {
  return [v.grid.right, v.grid.left, ...(v.majorityStat ? [[v.majorityStat]] : [])];
}
const metaLine = (v: ReportVote) => [v.scopeLabel ? `Głosuje: ${v.scopeLabel}` : null, v.secret ? "Głosowanie tajne" : null, `Zakończenie: ${v.closeTime}`].filter(Boolean).join("   ");

function pdfVote(v: ReportVote, first: boolean): unknown[] {
  const band = {
    table: { widths: ["*", "auto"], body: [[
      { text: `Głosowanie nr ${v.number ?? "-"}`, bold: true, fontSize: 11, fillColor: "#e3e3e3", margin: [8, 5, 8, 4] },
      { text: v.decision ? v.decision.toUpperCase() : "", bold: true, fontSize: 9.5, characterSpacing: 1.2, fillColor: "#e3e3e3", margin: [8, 6, 8, 4] },
    ]] },
    layout: none,
  };
  const groups = statGroups(v);
  const cells = groups.flat();
  const groupEnds = new Set<number>(); let acc = 0;
  for (const g of groups) { acc += g.length; groupEnds.add(acc); }
  const stats = {
    table: { widths: cells.map(() => "*"), body: [
      cells.map(([l]) => caps(l, { fontSize: 6.3, characterSpacing: 0.4 })),
      cells.map(([, n]) => ({ text: String(n), bold: true, fontSize: 16, lineHeight: 1 })),
    ] },
    layout: {
      hLineWidth: (i: number) => (i === 0 || i === 2 ? 0.8 : 0), vLineWidth: (i: number) => (i === 0 || i === cells.length ? 0.8 : groupEnds.has(i) ? 1.4 : 0.4),
      hLineColor: () => "#000", vLineColor: () => "#000",
      paddingLeft: () => 5, paddingRight: () => 4, paddingTop: (i: number) => (i ? 0 : 4), paddingBottom: (i: number) => (i ? 4 : 1),
    },
    margin: [0, 8, 0, 0],
  };
  const head = { stack: [
    band,
    { text: `${v.item}${v.itemTitle ? `${/[.-]$/.test(v.item) ? "" : " -"} ${v.itemTitle}` : ""}`, fontSize: 8.5, margin: [0, 7, 0, 1] },
    { text: v.title, bold: true, fontSize: 12, lineHeight: 1.1 },
    ...(v.description ? [{ text: v.description, fontSize: 8.5, margin: [0, 2, 0, 0] }] : []),
    { text: metaLine(v), fontSize: 8, margin: [0, 4, 0, 0] },
    stats,
  ], unbreakable: true, margin: [0, first ? 0 : 20, 0, 0] };
  const out: unknown[] = [head];
  const black = { hLineColor: () => "#000", vLineColor: () => "#000" };

  if (v.rows?.length && v.rowHeader) {
    const dec = v.rows.some((x) => x.decision);
    out.push({
      table: { headerRows: 1, keepWithHeaderRows: 1, dontBreakRows: true, widths: ["*", ...v.rowHeader.slice(1).map(() => 46), ...(dec ? [60] : [])], body: [
        [...v.rowHeader.map((h, i) => caps(h, { alignment: i ? "right" : "left" })), ...(dec ? [caps("Wynik", { alignment: "right" })] : [])],
        ...v.rows.map((x) => [x.label, ...x.cells.map((c) => ({ text: c, alignment: "right", bold: true })), ...(dec ? [{ text: x.decision ?? "-", alignment: "right" }] : [])]),
      ] },
      layout: { ...none, ...black, hLineWidth: (i: number, n: { table: { body: unknown[] } }) => (i === 1 ? 0.8 : i === n.table.body.length ? 0.4 : i === 0 ? 0 : 0.3), paddingTop: () => 2.5, paddingBottom: () => 2.5, paddingRight: () => 2 },
      fontSize: 9, margin: [0, 10, 0, 0],
    });
  }
  if (v.names.length) {
    out.push({
      table: { dontBreakRows: true, widths: [110, "*"], body: v.names.map((g) => [{ text: `${g.label} (${g.names.length})`, bold: true }, g.names.join(", ")]) },
      layout: { ...none, ...black, hLineWidth: (i: number, n: { table: { body: unknown[] } }) => (i === n.table.body.length ? 0.4 : i === 0 ? 0 : 0.3), paddingTop: () => 2.5, paddingBottom: () => 2.5, paddingRight: () => 6 },
      fontSize: 8.8, margin: [0, 8, 0, 0],
    });
  }
  if (v.notes.length) out.push({ stack: v.notes.map((n) => ({ text: n })), fontSize: 8, margin: [0, 5, 0, 0] });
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
    caps(r.organization, { fontSize: 8, characterSpacing: 1.2 }),
    { text: "Raport z głosowań", bold: true, fontSize: 22, margin: [0, 4, 0, 2] },
    { text: `${shortRef(r)}${r.dateText ? `, ${r.dateText}` : ""}`, fontSize: 10.5 },
    { canvas: [{ type: "line", x1: 0, y1: 0, x2: W, y2: 0, lineWidth: 1.2, lineColor: "#000" }], margin: [0, 10, 0, 16] },
  ];
  if (!r.votes.length) content.push({ text: "Brak zamkniętych głosowań w wybranym zakresie." });
  r.votes.forEach((v, i) => content.push(...pdfVote(v, i === 0)));
  content.push(...pdfParticipation(r));
  return renderPdf({
    info: { title: `Raport z głosowań - ${shortRef(r)}` },
    pageSize: "A4",
    pageMargins: [M.l, M.t, M.r, M.b],
    defaultStyle: { font: "Lato", fontSize: 9, lineHeight: 1.1 },
    header: (page: number) => (page > 1 ? { text: `${shortRef(r)} - raport z głosowań`, fontSize: 7.5, margin: [M.l, 24, M.r, 0] } : null),
    footer: (cp: number, pc: number) => ({ text: `Strona ${cp} z ${pc}`, alignment: "right", fontSize: 7.5, margin: [M.l, 18, M.r, 0] }),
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

function docxVote(v: ReportVote): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  out.push(plainTable([new TableRow({ cantSplit: true, children: [
    cell([p2([t(`Głosowanie nr ${v.number ?? "-"}`, { bold: true, size: 22 })])], { fill: true, w: 7000 }),
    cell([p2([t(v.decision ?? "", { bold: true, size: 19, caps: true })], { right: true })], { fill: true, w: 2600 }),
  ] })], [7000, 2600]));
  out.push(p2([t(`${v.item}${v.itemTitle ? `${/[.-]$/.test(v.item) ? "" : " -"} ${v.itemTitle}` : ""}`, { size: 16 })], { before: 120 }));
  out.push(p2([t(v.title, { bold: true, size: 23 })]));
  if (v.description) out.push(p2([t(v.description, { size: 16 })], { before: 30 }));
  out.push(p2([t(metaLine(v), { size: 15 })], { before: 60, after: 100 }));
  // Statystyki: jedna ramka, grupy (głosy | skład | większość) oddzielone grubszą kreską.
  const groups = statGroups(v);
  const cells = groups.flat();
  const starts = new Set<number>(); let acc = 0;
  for (const g of groups) { starts.add(acc); acc += g.length; }
  const w = Math.floor(9600 / cells.length);
  const FRAME = { style: BorderStyle.SINGLE, size: 6, color: "000000" };
  const THICK = { style: BorderStyle.SINGLE, size: 12, color: "000000" };
  const statCell = (children: Paragraph[], i: number, top: boolean) => new TableCell({
    width: { size: w, type: WidthType.DXA }, verticalAlign: VerticalAlign.CENTER,
    borders: { top: top ? FRAME : NONE, bottom: top ? NONE : FRAME, left: i === 0 ? FRAME : starts.has(i) ? THICK : HAIR, right: i === cells.length - 1 ? FRAME : NONE },
    margins: { left: 90, right: 60, top: top ? 50 : 0, bottom: top ? 0 : 50 }, children,
  });
  out.push(plainTable([
    new TableRow({ cantSplit: true, children: cells.map(([l], i) => statCell([p2([t(l, { bold: true, size: 12, caps: true })])], i, true)) }),
    new TableRow({ cantSplit: true, children: cells.map(([, n], i) => statCell([p2([t(String(n), { bold: true, size: 32 })])], i, false)) }),
  ], cells.map(() => w)));

  if (v.rows?.length && v.rowHeader) {
    const dec = v.rows.some((x) => x.decision);
    const hdr = [...v.rowHeader, ...(dec ? ["Wynik"] : [])];
    out.push(new Paragraph({ keepNext: true, spacing: { before: 120 }, children: [] }));
    out.push(plainTable([
      new TableRow({ tableHeader: true, cantSplit: true, children: hdr.map((h, i) => cell([p2([t(h, { bold: true, size: 13, caps: true })], { right: i > 0, keepNext: false })], { bottom: RULE })) }),
      ...v.rows.map((x) => new TableRow({ cantSplit: true, children: [x.label, ...x.cells, ...(dec ? [x.decision ?? "-"] : [])].map((c, i) => cell([p2([t(c, { bold: i > 0 && i <= x.cells.length, size: 17 })], { right: i > 0, keepNext: false })], { bottom: HAIR })) })),
    ], [5600, ...v.rowHeader.slice(1).map(() => 900), ...(dec ? [1200] : [])]));
  }
  if (v.names.length) {
    out.push(new Paragraph({ keepNext: true, spacing: { before: 100 }, children: [] }));
    out.push(plainTable(v.names.map((g) => new TableRow({ cantSplit: true, children: [
      cell([p2([t(`${g.label} (${g.names.length})`, { bold: true, size: 17 })], { keepNext: false })], { bottom: HAIR }),
      cell([p2([t(g.names.join(", "), { size: 17 })], { keepNext: false })], { bottom: HAIR }),
    ] })), [2300, 7300]));
  }
  for (const n of v.notes) out.push(p2([t(n, { size: 15 })], { before: 60, keepNext: false }));
  out.push(new Paragraph({ spacing: { after: 320 }, children: [] }));
  return out;
}

export async function votesReportDocx(r: VotesReport): Promise<Buffer> {
  const body: (Paragraph | Table)[] = [
    new Paragraph({ children: [t(r.organization, { bold: true, size: 15, caps: true })] }),
    new Paragraph({ spacing: { before: 60, after: 40 }, children: [run("Raport z głosowań", { bold: true, size: 40 })] }),
    new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 16, color: "000000", space: 8 } }, spacing: { after: 320 }, children: [run(`${shortRef(r)}${r.dateText ? `, ${r.dateText}` : ""}`, { size: 21 })] }),
  ];
  for (const v of r.votes) body.push(...docxVote(v));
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
