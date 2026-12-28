/** Wydruk porządku obrad (PDF i DOCX) z danych protocol-data. Protokół: lib/meetingProtocolRender. */

interface Point {
  number: string; title: string; isSubItem: boolean; unnumbered?: boolean; withdrawn?: { note: string | null; vote?: string | null } | null;
  presenter: string | null; proposer?: string | null; committee: string | null;
  draftNumber?: string | null;
}
export interface ProtocolData {
  organization: string; meetingName: string; meetingNumber: string; dateText: string;
  startTime?: string | null; location?: string | null;
  points: Point[];
}

async function loadPdfMake() {
  const mod = await import("pdfmake/build/pdfmake");
  const pdfMake = mod.default;
  pdfMake.fonts = {
    Lato: {
      normal: `${location.origin}/fonts/Lato-Regular.ttf`,
      bold: `${location.origin}/fonts/Lato-Bold.ttf`,
      italics: `${location.origin}/fonts/Lato-Italic.ttf`,
      bolditalics: `${location.origin}/fonts/Lato-BoldItalic.ttf`,
    },
  };
  return pdfMake;
}

const FS = 10;

// Stała kolumna numeru, kolejne wiersze tytułu wyrównane do początku treści, podpunkty wcięte
// i mniejsze, projekt uchwały i referent jako informacje uzupełniające; punkty bez numeru zostają.
const agendaRef = (d: ProtocolData) => `${d.meetingNumber ? `${d.meetingNumber} - ` : ""}${d.meetingName}`;
const agendaWhen = (d: ProtocolData) => [d.dateText, d.startTime ? `godz. ${d.startTime}` : "", d.location ?? ""].filter(Boolean).join(", ");
function agendaMeta(p: Point): string {
  return [p.withdrawn ? `zdjęty z porządku obrad${p.withdrawn.note ? ` (${p.withdrawn.note})` : ""}` : "", p.draftNumber ? `projekt uchwały nr ${p.draftNumber}` : "", p.proposer ? `wnioskodawca: ${p.proposer}` : "", p.presenter ? `referuje: ${p.presenter}` : "", p.committee ? `opinia: ${p.committee}` : ""].filter(Boolean).join("; ");
}
const agendaNum = (p: Point) => (p.unnumbered || !p.number.trim() ? "" : `${p.number.replace(/\.$/, "")}.`);
function agendaPdfContent(d: ProtocolData): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [
    { text: d.organization, fontSize: 10 },
    { text: "Porządek obrad", bold: true, fontSize: 18, margin: [0, 4, 0, 2] },
    { text: agendaRef(d), fontSize: 11 },
    ...(agendaWhen(d) ? [{ text: agendaWhen(d), fontSize: 10, margin: [0, 1, 0, 0] }] : []),
    { canvas: [{ type: "line", x1: 0, y1: 0, x2: 495, y2: 0, lineWidth: 1 }], margin: [0, 8, 0, 10] },
  ];
  const rows = d.points.map((p) => {
    const sub = p.isSubItem;
    const meta = agendaMeta(p);
    const body = { stack: [{ text: p.title, fontSize: sub ? 10 : 11 }, ...(meta ? [{ text: meta, fontSize: 8.5, margin: [0, 1, 0, 0] }] : [])] };
    const num = { text: agendaNum(p), fontSize: sub ? 10 : 11 };
    return sub
      ? [{ text: "" }, { columns: [{ ...num, width: 30 }, { ...body, width: "*" }], columnGap: 0 }]
      : [num, body];
  });
  out.push({
    table: { widths: [34, "*"], dontBreakRows: true, body: rows },
    layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingRight: () => 0, paddingTop: (i: number) => (i > 0 && !d.points[i].isSubItem ? 6 : 2), paddingBottom: () => 1 },
  });
  return out;
}

export async function downloadAgendaPdf(data: ProtocolData, fileName: string) {
  const pdfMake = await loadPdfMake();
  pdfMake.createPdf({
    content: agendaPdfContent(data),
    defaultStyle: { font: "Lato", fontSize: FS, lineHeight: 1.15 },
    pageMargins: [56, 56, 50, 50] as [number, number, number, number],
    header: (cp: number) => (cp > 1 ? { text: `${agendaRef(data)} - porządek obrad`, fontSize: 8, margin: [56, 26, 50, 0] } : null),
    footer: (cp: number, pc: number) => ({ text: `Strona ${cp} z ${pc}`, fontSize: 8, alignment: "right", margin: [56, 16, 50, 0] }),
    info: { title: fileName },
  }).download(`${fileName}.pdf`);
}

const DOCX_FONT = "Arial";

async function agendaDocx(d: ProtocolData, docx: typeof import("docx")) {
  const { Document, Packer, Paragraph, TextRun, AlignmentType, BorderStyle, Header, Footer, PageNumber, TabStopType } = docx;
  const run = (text: string, o: { bold?: boolean; size?: number } = {}) => new TextRun({ text, font: DOCX_FONT, bold: o.bold, size: o.size ?? 22 });
  const NUM = 680; // szerokość kolumny numeru (twip)
  const children = [
    new Paragraph({ children: [run(d.organization, { size: 20 })] }),
    new Paragraph({ spacing: { before: 60, after: 40 }, children: [run("Porządek obrad", { bold: true, size: 36 })] }),
    new Paragraph({ children: [run(agendaRef(d))] }),
    ...(agendaWhen(d) ? [new Paragraph({ children: [run(agendaWhen(d), { size: 20 })] })] : []),
    new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: "000000", space: 1 } }, spacing: { after: 200 }, children: [] }),
  ];
  for (const p of d.points) {
    const left = p.isSubItem ? NUM * 2 : NUM;
    const size = p.isSubItem ? 20 : 22;
    const meta = agendaMeta(p);
    children.push(new Paragraph({
      indent: { left, hanging: NUM }, tabStops: [{ type: TabStopType.LEFT, position: left }],
      spacing: { before: p.isSubItem ? 40 : 120 }, keepNext: !!meta, keepLines: true,
      children: [run(`${agendaNum(p)}\t${p.title}`, { size })],
    }));
    if (meta) children.push(new Paragraph({ indent: { left }, keepLines: true, children: [run(meta, { size: 17 })] }));
  }
  const page = (t: unknown[]) => new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ children: t as string[], font: DOCX_FONT, size: 16 })] });
  const doc = new Document({
    creator: "iOBRADY", title: `Porządek obrad - ${agendaRef(d)}`,
    styles: { default: { document: { run: { font: DOCX_FONT, size: 22 } } } },
    sections: [{
      properties: { titlePage: true, page: { margin: { top: 1134, bottom: 1020, left: 1134, right: 1020, header: 567, footer: 567 } } },
      headers: { default: new Header({ children: [new Paragraph({ children: [run(`${agendaRef(d)} - porządek obrad`, { size: 16 })] })] }), first: new Header({ children: [new Paragraph({ children: [] })] }) },
      footers: { default: new Footer({ children: [page(["Strona ", PageNumber.CURRENT, " z ", PageNumber.TOTAL_PAGES])] }), first: new Footer({ children: [page(["Strona ", PageNumber.CURRENT, " z ", PageNumber.TOTAL_PAGES])] }) },
      children,
    }],
  });
  return Packer.toBlob(doc);
}

function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = fileName;
  document.body.appendChild(a); a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadAgendaDocx(data: ProtocolData, fileName: string) {
  saveBlob(await agendaDocx(data, await import("docx")), `${fileName}.docx`);
}
