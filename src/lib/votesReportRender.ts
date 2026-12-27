import { AlignmentType, BorderStyle, Document, Footer, Header, Packer, PageNumber, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from "docx";
import { renderPdf } from "@/lib/serverPdf";
import type { ReportVote, VotesReport } from "@/lib/votesReport";

/**
 * Wydruk raportu z głosowań: jeden przebieg, kolejne bloki pod sobą (bez wymuszania nowej strony).
 * Nagłówek, przedmiot i wynik bloku trzymane razem; wykaz imienny jako tabela z powtarzanym
 * nagłówkiem „Głosowanie nr N - organ - wykaz imienny”, dzielona między wierszami.
 * Wyłącznie czerń; PDF Lato, DOCX Arial.
 */

const M = { l: 56, r: 50, t: 60, b: 56 };
const thin = { hLineWidth: () => 0.5, vLineWidth: () => 0, hLineColor: () => "#000", paddingTop: () => 2, paddingBottom: () => 2, paddingLeft: () => 0, paddingRight: () => 6 };
const grid = { hLineWidth: () => 0.5, vLineWidth: () => 0.5, hLineColor: () => "#000", vLineColor: () => "#000", paddingTop: () => 2, paddingBottom: () => 2 };
const shortRef = (r: VotesReport) => `${r.meetingNumber ? `${r.meetingNumber} - ` : ""}${r.meetingName}`;

function voteHead(v: ReportVote, prev: ReportVote | null): unknown[] {
  const sameBatch = !!v.batchId && prev?.batchId === v.batchId;
  const out: unknown[] = [];
  if (!sameBatch) {
    out.push({ columns: [
      { text: `Głosowanie nr ${v.number ?? "-"}`, bold: true, fontSize: 11 },
      { text: `${v.item}${v.itemTitle ? ` ${v.itemTitle}` : ""}`, fontSize: 9, alignment: "right", width: "*" },
    ], columnGap: 12, margin: [0, 0, 0, 3] });
    out.push({ text: v.title, bold: true, fontSize: 11, margin: [0, 0, 0, 2] });
    if (v.description) out.push({ text: v.description, fontSize: 9, margin: [0, 0, 0, 2] });
  } else {
    out.push({ text: `Głosowanie nr ${v.number ?? "-"}`, bold: true, fontSize: 10, margin: [0, 0, 0, 2] });
  }
  out.push({ text: [{ text: "Organ: ", bold: true }, v.organ], fontSize: 9 });
  out.push({ text: `${v.when}; ${v.kind}`, fontSize: 8.5 });
  out.push({ text: [{ text: "Większość: ", bold: true }, v.majority, ...(v.quorum ? [{ text: "   Kworum: ", bold: true }, v.quorum] : [])], fontSize: 8.5, margin: [0, 0, 0, 4] });
  // Rozstrzygnięcie razem z liczbami (jedna tabela, nie dzielona).
  out.push({
    table: { widths: [v.decision ? 90 : 0, ...v.counts.map(() => "*")], body: [
      [{ text: v.decision ? v.decision.toUpperCase() : "", bold: true, fontSize: 11, rowSpan: 2, margin: [0, 4, 0, 0] }, ...v.counts.map(([l]) => ({ text: l, fontSize: 8, alignment: "center" }))],
      [{}, ...v.counts.map(([, n]) => ({ text: String(n), bold: true, fontSize: 11, alignment: "center" }))],
    ] },
    layout: { hLineWidth: (i: number) => (i === 0 || i === 2 ? 0.75 : 0), vLineWidth: () => 0, paddingTop: () => 2, paddingBottom: () => 2 },
  });
  return out;
}

function voteBlock(v: ReportVote, prev: ReportVote | null, idx: number): unknown[] {
  const blocks: unknown[] = [{ stack: voteHead(v, prev), unbreakable: true, margin: [0, idx === 0 ? 0 : 10, 0, 0] }];
  if (v.rows?.length && v.rowHeader) {
    blocks.push({
      table: { headerRows: 1, keepWithHeaderRows: 1, dontBreakRows: true, widths: ["*", ...v.rowHeader.slice(1).map(() => 50), ...(v.rows.some((r) => r.decision) ? [60] : [])], body: [
        [...v.rowHeader.map((h) => ({ text: h, bold: true })), ...(v.rows.some((r) => r.decision) ? [{ text: "Wynik", bold: true }] : [])],
        ...v.rows.map((r) => [r.label, ...r.cells.map((c) => ({ text: c, alignment: "center" })), ...(v.rows!.some((x) => x.decision) ? [r.decision ?? "-"] : [])]),
      ] },
      layout: grid, fontSize: 9, margin: [0, 6, 0, 0],
    });
  }
  if (v.names.length) {
    blocks.push({
      table: { headerRows: 1, keepWithHeaderRows: 1, dontBreakRows: true, widths: [110, "*"], body: [
        [{ text: `Głosowanie nr ${v.number ?? "-"} - ${v.organ} - wykaz imienny`, colSpan: 2, fontSize: 8, italics: true }, {}],
        ...v.names.map((g) => [{ text: `${g.label} (${g.names.length})`, bold: true }, g.names.join(", ")]),
      ] },
      layout: thin, fontSize: 9, margin: [0, 6, 0, 0],
    });
  }
  if (v.notes.length) blocks.push({ stack: v.notes.map((n) => ({ text: n, fontSize: 8.5 })), margin: [0, 4, 0, 0] });
  blocks.push({ canvas: [{ type: "line", x1: 0, y1: 0, x2: 595.28 - M.l - M.r, y2: 0, lineWidth: 0.5 }], margin: [0, 8, 0, 0] });
  return blocks;
}

function participationBlocks(r: VotesReport): unknown[] {
  return r.participation.flatMap((t) => [
    { text: `Udział w głosowaniach jawnych - ${t.organ}`, bold: true, fontSize: 11, margin: [0, 14, 0, 2], headlineLevel: 1 },
    { text: `Głosowań jawnych w zakresie raportu: ${t.total}. Udział oznacza oddanie głosu, także wstrzymującego się.`, fontSize: 8.5, margin: [0, 0, 0, 4] },
    { table: { headerRows: 1, keepWithHeaderRows: 1, dontBreakRows: true, widths: [24, "*", 70, 70], body: [
      [{ text: "Lp.", bold: true }, { text: "Nazwisko i imię", bold: true }, { text: "Głosował(a)", bold: true, alignment: "center" }, { text: "Uprawniony(a)", bold: true, alignment: "center" }],
      ...t.rows.map((x, i) => [String(i + 1), x.name, { text: String(x.voted), alignment: "center" }, { text: String(x.eligible), alignment: "center" }]),
    ] }, layout: grid, fontSize: 9 },
  ]);
}

export async function votesReportPdf(r: VotesReport): Promise<Buffer> {
  const content: unknown[] = [
    { text: r.organization, fontSize: 10 },
    { text: "Raport z głosowań", bold: true, fontSize: 18, margin: [0, 4, 0, 2] },
    { text: `${shortRef(r)}${r.dateText ? `, ${r.dateText}` : ""}`, fontSize: 11 },
    { text: r.variant === "short" ? "Wariant skrócony (bez wykazów imiennych)." : "", fontSize: 8.5, margin: [0, 2, 0, 0] },
    { canvas: [{ type: "line", x1: 0, y1: 0, x2: 595.28 - M.l - M.r, y2: 0, lineWidth: 1 }], margin: [0, 8, 0, 10] },
  ];
  if (!r.votes.length) content.push({ text: "Brak zamkniętych głosowań w wybranym zakresie." });
  r.votes.forEach((v, i) => content.push(...voteBlock(v, i ? r.votes[i - 1] : null, i)));
  content.push(...participationBlocks(r));
  return renderPdf({
    info: { title: `Raport z głosowań - ${shortRef(r)}` },
    pageSize: "A4",
    pageMargins: [M.l, M.t, M.r, M.b],
    defaultStyle: { font: "Lato", fontSize: 9.5, lineHeight: 1.1 },
    header: (page: number) => (page > 1 ? { text: `${shortRef(r)} - raport z głosowań`, fontSize: 8, margin: [M.l, 28, M.r, 0] } : null),
    footer: (cp: number, pc: number) => ({ text: `Strona ${cp} z ${pc}`, alignment: "right", fontSize: 8, margin: [M.l, 20, M.r, 0] }),
    // Nagłówek sekcji nie zostaje sam na dole strony.
    pageBreakBefore: (node: { headlineLevel?: number; startPosition: { top: number; pageInnerHeight: number } }) =>
      node.headlineLevel === 1 && node.startPosition.top > node.startPosition.pageInnerHeight - 90,
    content,
  });
}

// ─── DOCX ─────────────────────────────────────────────────────────────

const FONT = "Arial";
const run = (text: string, o: { bold?: boolean; size?: number; italics?: boolean } = {}) => new TextRun({ text, bold: o.bold, italics: o.italics, size: o.size ?? 19, font: FONT });
const para = (children: TextRun[], o: { after?: number; before?: number; keepNext?: boolean; align?: (typeof AlignmentType)[keyof typeof AlignmentType] } = {}) =>
  new Paragraph({ children, spacing: { after: o.after ?? 40, before: o.before ?? 0 }, keepNext: o.keepNext, keepLines: true, alignment: o.align });
const NONE = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const LINE = { style: BorderStyle.SINGLE, size: 4, color: "000000" };
const cell = (children: Paragraph[], o: { width?: number; span?: number; borders?: "grid" | "rows" } = {}) => new TableCell({
  children, columnSpan: o.span,
  width: o.width ? { size: o.width, type: WidthType.DXA } : undefined,
  borders: o.borders === "grid" ? { top: LINE, bottom: LINE, left: LINE, right: LINE } : { top: LINE, bottom: LINE, left: NONE, right: NONE },
});

function docxVote(v: ReportVote, prev: ReportVote | null): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  const sameBatch = !!v.batchId && prev?.batchId === v.batchId;
  out.push(para([run(`Głosowanie nr ${v.number ?? "-"}`, { bold: true, size: 22 }), ...(sameBatch ? [] : [run(`     ${v.item}${v.itemTitle ? ` ${v.itemTitle}` : ""}`, { size: 18 })])], { before: 200, keepNext: true }));
  if (!sameBatch) out.push(para([run(v.title, { bold: true, size: 22 })], { keepNext: true }));
  if (!sameBatch && v.description) out.push(para([run(v.description, { size: 18 })], { keepNext: true }));
  out.push(para([run("Organ: ", { bold: true, size: 18 }), run(v.organ, { size: 18 })], { keepNext: true }));
  out.push(para([run(`${v.when}; ${v.kind}`, { size: 17 })], { keepNext: true }));
  out.push(para([run("Większość: ", { bold: true, size: 17 }), run(v.majority, { size: 17 }), ...(v.quorum ? [run("   Kworum: ", { bold: true, size: 17 }), run(v.quorum, { size: 17 })] : [])], { keepNext: true, after: 80 }));
  out.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({ cantSplit: true, children: [cell([para([run(v.decision ? v.decision.toUpperCase() : "", { bold: true, size: 22 })], { keepNext: true })]), ...v.counts.map(([l]) => cell([para([run(l, { size: 16 })], { align: AlignmentType.CENTER, keepNext: true })]))] }),
      new TableRow({ cantSplit: true, children: [cell([para([])]), ...v.counts.map(([, n]) => cell([para([run(String(n), { bold: true, size: 22 })], { align: AlignmentType.CENTER })]))] }),
    ],
  }));
  if (v.rows?.length && v.rowHeader) {
    const dec = v.rows.some((r) => r.decision);
    out.push(new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({ tableHeader: true, cantSplit: true, children: [...v.rowHeader, ...(dec ? ["Wynik"] : [])].map((h) => cell([para([run(h, { bold: true, size: 18 })])], { borders: "grid" })) }),
        ...v.rows.map((r) => new TableRow({ cantSplit: true, children: [r.label, ...r.cells, ...(dec ? [r.decision ?? "-"] : [])].map((t) => cell([para([run(t, { size: 18 })])], { borders: "grid" })) })),
      ],
    }));
  }
  if (v.names.length) {
    out.push(new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({ tableHeader: true, cantSplit: true, children: [cell([para([run(`Głosowanie nr ${v.number ?? "-"} - ${v.organ} - wykaz imienny`, { italics: true, size: 16 })])], { span: 2 })] }),
        ...v.names.map((g) => new TableRow({ cantSplit: true, children: [
          cell([para([run(`${g.label} (${g.names.length})`, { bold: true, size: 18 })])], { width: 2200 }),
          cell([para([run(g.names.join(", "), { size: 18 })])]),
        ] })),
      ],
    }));
  }
  for (const n of v.notes) out.push(para([run(n, { size: 17 })]));
  return out;
}

export async function votesReportDocx(r: VotesReport): Promise<Buffer> {
  const body: (Paragraph | Table)[] = [
    para([run(r.organization, { size: 20 })]),
    para([run("Raport z głosowań", { bold: true, size: 36 })], { after: 60 }),
    para([run(`${shortRef(r)}${r.dateText ? `, ${r.dateText}` : ""}`, { size: 22 })], { after: 200 }),
  ];
  if (r.variant === "short") body.push(para([run("Wariant skrócony (bez wykazów imiennych).", { size: 17 })]));
  r.votes.forEach((v, i) => body.push(...docxVote(v, i ? r.votes[i - 1] : null)));
  for (const t of r.participation) {
    body.push(para([run(`Udział w głosowaniach jawnych - ${t.organ}`, { bold: true, size: 22 })], { before: 280, keepNext: true }));
    body.push(para([run(`Głosowań jawnych w zakresie raportu: ${t.total}. Udział oznacza oddanie głosu, także wstrzymującego się.`, { size: 17 })], { keepNext: true }));
    body.push(new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({ tableHeader: true, cantSplit: true, children: ["Lp.", "Nazwisko i imię", "Głosował(a)", "Uprawniony(a)"].map((h) => cell([para([run(h, { bold: true, size: 18 })])], { borders: "grid" })) }),
        ...t.rows.map((x, i) => new TableRow({ cantSplit: true, children: [String(i + 1), x.name, String(x.voted), String(x.eligible)].map((s) => cell([para([run(s, { size: 18 })])], { borders: "grid" })) })),
      ],
    }));
  }
  const doc = new Document({
    creator: "iOBRADY", title: `Raport z głosowań - ${shortRef(r)}`,
    styles: { default: { document: { run: { font: FONT, size: 19 } } } },
    sections: [{
      properties: { page: { margin: { top: 1134, bottom: 1134, left: 1134, right: 1020, header: 567, footer: 567 } }, titlePage: true },
      headers: { default: new Header({ children: [para([run(`${shortRef(r)} - raport z głosowań`, { size: 16 })])] }), first: new Header({ children: [para([])] }) },
      footers: {
        default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ children: ["Strona ", PageNumber.CURRENT, " z ", PageNumber.TOTAL_PAGES], font: FONT, size: 16 })] })] }),
        first: new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ children: ["Strona ", PageNumber.CURRENT, " z ", PageNumber.TOTAL_PAGES], font: FONT, size: 16 })] })] }),
      },
      children: body,
    }],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}
