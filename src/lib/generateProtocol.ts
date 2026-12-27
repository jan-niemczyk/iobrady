import { withDateText } from "@/lib/meetingName";

interface VoteCounts { za: number; przeciw: number; wstrzym: number; brak: number; nieob: number; wylaczeni: number; glosowalo: number }
interface VoteBlock {
  voteId: string; number: number | null; title: string; type: string; closeTime: string | null;
  /** Organ, który głosował (głosowanie komisji). */
  scopeLabel?: string | null;
  secret?: boolean;
  counts?: VoteCounts;
  za?: string[]; przeciw?: string[]; wstrzym?: string[];
  brak?: string[]; nieob?: string[]; wylaczeni?: string[];
  list?: { label: string; count: number; za?: string[] }[];
  pkg?: { label: string; yes: number; no: number; abstain: number; za?: string[]; przeciw?: string[]; wstrzym?: string[] }[];
  quorum?: { present: string[]; absent: string[] };
}
type PointEntry =
  | { kind: "vote"; vote: VoteBlock }
  | { kind: "motion"; name: string; time: string | null };
interface Point {
  number: string; title: string; isSubItem: boolean; unnumbered?: boolean;
  presenter: string | null; committee: string | null;
  openTime: string | null; closeTime: string | null;
  discussion: string[]; entries: PointEntry[];
  /** Dyskusja łączna: oznaczenie punktów; przy punktach niebędących prowadzącym - odesłanie. */
  /** Dyskusja łączna; speakers - wspólna lista (tylko przy pierwszym punkcie). Własna dyskusja punktu w discussion. */
  joint?: { label: string; isLead: boolean; leadRef: string; speakers?: string[] } | null;
  protocolNotes?: string[];
  draftNumber?: string | null;
  opinions?: { organ: string; decision: string | null; yes: number | null; no: number | null; abstain: number | null; date: string; content: string | null; source: string | null }[];
  speeches?: { speaker: string; text: string; quote: boolean }[];
}
type Block =
  | { kind: "point"; point: Point }
  | { kind: "adhoc"; entries: PointEntry[] };
/** Opinia komisji w protokole: rozstrzygnięcie, liczby głosów, źródło (bez pozoru głosowania na tym posiedzeniu). */
function opinionText(o: NonNullable<Point["opinions"]>[number]): string {
  const counts = o.yes != null || o.no != null ? `, za ${o.yes ?? 0}, przeciw ${o.no ?? 0}, wstrzymało się ${o.abstain ?? 0}` : "";
  const when = new Date(o.date).toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw" });
  return `${o.decision ?? "bez rozstrzygnięcia"}${counts} (${o.source ? `${o.source}, ` : ""}${when})${o.content ? `. ${o.content}` : ""}`;
}

export interface ProtocolData {
  organization: string; meetingName: string; meetingNumber: string; dateText: string;
  startTime?: string | null; location?: string | null;
  meetingOpenTime: string | null; meetingCloseTime: string | null;
  attendance: { present: { name: string; club: string | null }[]; absent: { name: string; club: string | null }[] };
  points: Point[]; blocks: Block[];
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

/** Treść bloku głosowania jako wiersze - wspólna dla PDF i DOCX. W tajnym bez przypisania wyborów do osób. */
type VoteLine = { text: string; italics?: boolean; indent?: boolean } | { label: string; names: string[] };

function voteLines(v: VoteBlock): VoteLine[] {
  const out: VoteLine[] = [];
  const cat = (label: string, arr?: string[]) => { if (arr && arr.length) out.push({ label, names: arr }); };
  if (v.quorum) {
    out.push({ text: `Sprawdzenie kworum - obecni ${v.quorum.present.length}, nieobecni ${v.quorum.absent.length}` });
    cat("Obecni", v.quorum.present); cat("Nieobecni", v.quorum.absent);
    return out;
  }
  const c = v.counts;
  const tail = c ? `nie głosowało ${c.brak}, nieobecni ${c.nieob}${c.wylaczeni ? `, wyłączeni z głosowania ${c.wylaczeni}` : ""}` : "";
  if (v.list) {
    out.push({ text: `${v.secret ? "Głosowanie tajne. " : ""}Głosowało ${c?.glosowalo ?? 0}, ${tail}` });
    for (const o of v.list) {
      out.push({ text: `${o.label}: ${o.count}`, italics: true, indent: true });
      cat("Wskazali", o.za);
    }
  } else if (v.pkg) {
    out.push({ text: `${v.secret ? "Głosowanie tajne. " : ""}Głosowało ${c?.glosowalo ?? 0}, ${tail}` });
    for (const o of v.pkg) {
      out.push({ text: `${o.label}: za ${o.yes}, przeciw ${o.no}, wstrzymało się ${o.abstain}`, italics: true, indent: true });
      cat("Za", o.za); cat("Przeciw", o.przeciw); cat("Wstrzymało się", o.wstrzym);
    }
  } else if (c) {
    out.push({ text: `${v.secret ? "Głosowanie tajne. " : ""}Za ${c.za}, przeciw ${c.przeciw}, wstrzymało się ${c.wstrzym}, ${tail}` });
    if (!v.secret) { cat("Za", v.za); cat("Przeciw", v.przeciw); cat("Wstrzymało się", v.wstrzym); }
  }
  if (!v.secret) cat("Nie głosowało", v.brak); cat("Nieobecni", v.nieob); cat("Wyłączeni z głosowania", v.wylaczeni);
  return out;
}

function voteFoot(v: VoteBlock): string {
  return `${v.number != null ? `głosowanie nr ${v.number}` : "głosowanie ad hoc"}${v.closeTime ? `, zakończono ${v.closeTime}` : ""}`;
}

function pdfVoteBlock(v: VoteBlock): Record<string, unknown> {
  const parts: Record<string, unknown>[] = [];
  if (v.scopeLabel) parts.push({ text: `Głosuje: ${v.scopeLabel}`, bold: true, fontSize: FS, margin: [0, 0, 0, 1] });
  parts.push({ text: v.title, bold: true, fontSize: FS, margin: [0, 0, 0, 2] });
  for (const l of voteLines(v)) {
    if ("names" in l) parts.push({ text: [{ text: `${l.label} (${l.names.length}): `, bold: true }, { text: l.names.join(", ") }], fontSize: FS - 1, margin: [0, 1, 0, 1] });
    else parts.push({ text: l.text, italics: l.italics, fontSize: FS - 1, margin: [l.indent ? 4 : 0, l.indent ? 2 : 0, 0, 2] });
  }
  parts.push({ text: voteFoot(v), fontSize: FS - 3, margin: [0, 3, 0, 0] });
  return { unbreakable: true, margin: [30, 6, 0, 8], stack: parts };
}

function pdfMotionLine(m: { name: string; time: string | null }): Record<string, unknown> {
  return {
    text: [{ text: "Wniosek formalny: ", bold: true }, { text: m.name }, ...(m.time ? [{ text: ` (${m.time})`, color: "#000000" }] : [])],
    fontSize: FS - 1, margin: [30, 2, 0, 2],
  };
}

function pdfEntry(e: PointEntry): Record<string, unknown> {
  return e.kind === "vote" ? pdfVoteBlock(e.vote) : pdfMotionLine(e);
}

function pdfPointHeader(p: Point): Record<string, unknown> {
  const meta: string[] = [];
  if (p.presenter) meta.push(`referuje: ${p.presenter}`);
  if (p.committee) meta.push(`opinia: ${p.committee}`);
  const times = p.openTime ? `${p.openTime}${p.closeTime ? ` - ${p.closeTime}` : ""}` : null;
  const indent = p.isSubItem ? 28 : 0;
  return {
    columns: [
      { width: 30 + indent, text: `${p.number}.`, fontSize: FS + 1, margin: [indent, 0, 0, 0] },
      { width: "*", stack: [
        { text: p.title, fontSize: FS + 1 },
        ...(meta.length ? [{ text: meta.join(",   "), fontSize: FS - 1, margin: [0, 2, 0, 0] }] : []),
        ...(times ? [{ text: times, fontSize: FS - 2, margin: [0, 1, 0, 0], color: "#000000" }] : []),
      ] },
    ],
    margin: [0, 8, 0, 2],
  };
}

function pdfContent(data: ProtocolData, withVotes: boolean): Record<string, unknown>[] {
  const c: Record<string, unknown>[] = [
    { text: data.organization, fontSize: FS + 1, bold: true, alignment: "center" },
    { text: `${withDateText(`Posiedzenie nr ${data.meetingNumber} - ${data.meetingName}`, data.dateText)}`, fontSize: FS + 4, bold: true, alignment: "center", margin: [0, 4, 0, 4] },
    ...(withVotes && (data.meetingOpenTime || data.meetingCloseTime)
      ? [{ text: `Otwarcie: ${data.meetingOpenTime ?? "-"}    Zamknięcie: ${data.meetingCloseTime ?? "-"}`, fontSize: FS - 1, alignment: "center", margin: [0, 0, 0, 4] } as Record<string, unknown>]
      : []),
    { canvas: [{ type: "line", x1: 0, y1: 0, x2: 495, y2: 0, lineWidth: 1, lineColor: "#000000" }], margin: [0, 0, 0, 14] },
  ];

  if (!withVotes) return agendaPdfContent(data);

  if (data.attendance.present.length + data.attendance.absent.length > 0) {
    c.push({ text: "Lista obecności", bold: true, fontSize: FS + 2, margin: [0, 0, 0, 6] });
    if (data.attendance.present.length) {
      c.push({ text: `Obecni (${data.attendance.present.length})`, italics: true, fontSize: FS - 1, margin: [0, 2, 0, 1] });
      c.push({ text: data.attendance.present.map((a) => a.club ? `${a.name} (${a.club})` : a.name).join(", "), fontSize: FS - 1, margin: [0, 0, 0, 4] });
    }
    if (data.attendance.absent.length) {
      c.push({ text: `Nieobecni (${data.attendance.absent.length})`, italics: true, fontSize: FS - 1, margin: [0, 2, 0, 1] });
      c.push({ text: data.attendance.absent.map((a) => a.club ? `${a.name} (${a.club})` : a.name).join(", "), fontSize: FS - 1, margin: [0, 0, 0, 4] });
    }
    c.push({ canvas: [{ type: "line", x1: 0, y1: 0, x2: 495, y2: 0, lineWidth: 0.5, lineColor: "#000000" }], margin: [0, 8, 0, 14] });
  }

  for (const block of data.blocks) {
    if (block.kind === "point") {
      const p = block.point;
      c.push(pdfPointHeader(p));
      if (p.joint && !p.joint.isLead)
        c.push({ text: `Dyskusja łączna (${p.joint.label}) - opis przy ${p.joint.leadRef}.`, fontSize: FS - 1, margin: [30, 2, 0, 2] });
      else if (p.joint && p.joint.isLead)
        c.push({ text: [{ text: `Dyskusja łączna (${p.joint.label}). `, bold: true }, ...((p.joint.speakers?.length ?? 0) > 0 ? [{ text: "Głos zabrali: ", bold: true }, { text: p.joint.speakers!.join(", ") }] : [])], fontSize: FS - 1, margin: [30, 2, 0, 2] });
      if (p.discussion.length > 0)
        c.push({ text: [{ text: "W dyskusji głos zabrali: ", bold: true }, { text: p.discussion.join(", ") }], fontSize: FS - 1, margin: [30, 2, 0, 2] });
      if (p.draftNumber) c.push({ text: `Projekt uchwały nr ${p.draftNumber}.`, fontSize: FS - 1, margin: [30, 2, 0, 2] });
      for (const o of p.opinions ?? [])
        c.push({ text: [{ text: `Opinia: ${o.organ}`, bold: true }, { text: ` - ${opinionText(o)}` }], fontSize: FS - 1, margin: [30, 2, 0, 2] });
      for (const sp of p.speeches ?? [])
        c.push({ text: [{ text: `${sp.speaker}: `, bold: true }, { text: sp.quote ? `„${sp.text}”` : sp.text }], fontSize: FS - 1, margin: [30, 2, 0, 2] });
      for (const n of p.protocolNotes ?? [])
        c.push({ text: n, fontSize: FS - 1, margin: [30, 2, 0, 2] });
      for (const e of p.entries) c.push(pdfEntry(e));
    } else {
      c.push({ text: "Poza porządkiem obrad", bold: true, fontSize: FS + 1, margin: [0, 14, 0, 2] });
      for (const e of block.entries) c.push(pdfEntry(e));
    }
  }

  return c;
}

// ─── Porządek obrad (rozdz. 16.3) ───────────────────────────────────────
// Stała kolumna numeru, kolejne wiersze tytułu wyrównane do początku treści, podpunkty wcięte
// i mniejsze, projekt uchwały i referent jako informacje uzupełniające; punkty bez numeru zostają.
const agendaRef = (d: ProtocolData) => `${d.meetingNumber ? `${d.meetingNumber} - ` : ""}${d.meetingName}`;
const agendaWhen = (d: ProtocolData) => [d.dateText, d.startTime ? `godz. ${d.startTime}` : "", d.location ?? ""].filter(Boolean).join(", ");
function agendaMeta(p: Point): string {
  return [p.draftNumber ? `projekt uchwały nr ${p.draftNumber}` : "", p.presenter ? `referuje: ${p.presenter}` : "", p.committee ? `opinia: ${p.committee}` : ""].filter(Boolean).join("; ");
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

function pdfDoc(data: ProtocolData, withVotes: boolean, fileName: string) {
  if (!withVotes) return {
    content: agendaPdfContent(data),
    defaultStyle: { font: "Lato", fontSize: FS, lineHeight: 1.15 },
    pageMargins: [56, 56, 50, 50] as [number, number, number, number],
    header: (cp: number) => (cp > 1 ? { text: `${agendaRef(data)} - porządek obrad`, fontSize: 8, margin: [56, 26, 50, 0] } : null),
    footer: (cp: number, pc: number) => ({ text: `Strona ${cp} z ${pc}`, fontSize: 8, alignment: "right", margin: [56, 16, 50, 0] }),
    info: { title: fileName },
  };
  return {
    content: pdfContent(data, withVotes),
    defaultStyle: { font: "Lato", fontSize: FS },
    pageMargins: [50, 48, 50, 44] as [number, number, number, number],
    header: (cp: number, pc: number) => ({
      margin: [50, 20, 50, 0],
      columns: [
        { text: `Posiedzenie nr ${data.meetingNumber}${withVotes ? "" : " - porządek obrad"}`, fontSize: 8 },
        { text: `Strona ${cp} z ${pc}`, fontSize: 8, alignment: "right" },
      ],
    }),
    info: { title: fileName },
  };
}

export async function downloadAgendaPdf(data: ProtocolData, fileName: string) {
  const pdfMake = await loadPdfMake();
  pdfMake.createPdf(pdfDoc(data, false, fileName)).download(`${fileName}.pdf`);
}

export async function downloadProtocolPdf(data: ProtocolData, fileName: string) {
  const pdfMake = await loadPdfMake();
  pdfMake.createPdf(pdfDoc(data, true, fileName)).download(`${fileName}.pdf`);
}

const DOCX_FONT = "Arial";

async function buildDocx(data: ProtocolData, withVotes: boolean) {
  const docx = await import("docx");
  const { Document, Packer, Paragraph, TextRun, AlignmentType, BorderStyle } = docx;

  const children: InstanceType<typeof Paragraph>[] = [];
  const run = (text: string, opts: Record<string, unknown> = {}) => new TextRun({ text, font: DOCX_FONT, ...opts });

  children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [run(data.organization, { bold: true })] }));
  children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 60, after: 20 }, children: [run(`${withDateText(`Posiedzenie nr ${data.meetingNumber} - ${data.meetingName}`, data.dateText)}`, { bold: true, size: 28 })] }));
  if (withVotes && (data.meetingOpenTime || data.meetingCloseTime)) {
    children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 60 }, children: [run(`Otwarcie: ${data.meetingOpenTime ?? "-"}    Zamknięcie: ${data.meetingCloseTime ?? "-"}`, { size: 18 })] }));
  }
  if (!withVotes) {
    children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 60 }, children: [] }));
  }
  children.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "000000", space: 1 } }, spacing: { after: 200 }, children: [] }));

  const pointHeading = (p: Point) => {
    const indent = p.isSubItem ? 720 : 0;
    children.push(new Paragraph({
      indent: { left: indent, hanging: 360 },
      spacing: { before: 160, after: 40 },
      children: [run(`${p.number}.  ${p.title}`)],
    }));
    const meta: string[] = [];
    if (p.presenter) meta.push(`referuje: ${p.presenter}`);
    if (p.committee) meta.push(`opinia: ${p.committee}`);
    if (meta.length) children.push(new Paragraph({ indent: { left: 720 + indent }, children: [run(meta.join(",   "), { italics: true, size: 18 })] }));
    if (withVotes && p.openTime) {
      children.push(new Paragraph({ indent: { left: 720 + indent }, children: [run(`${p.openTime}${p.closeTime ? ` - ${p.closeTime}` : ""}`, { size: 16, color: "000000" })] }));
    }
  };

  if (!withVotes) return agendaDocx(data, docx);

  if (data.attendance.present.length + data.attendance.absent.length > 0) {
    children.push(new Paragraph({ spacing: { before: 60, after: 60 }, children: [run("Lista obecności", { bold: true, size: 24 })] }));
    if (data.attendance.present.length) {
      children.push(new Paragraph({ children: [run(`Obecni (${data.attendance.present.length}): `, { bold: true, size: 18 }), run(data.attendance.present.map((a) => a.club ? `${a.name} (${a.club})` : a.name).join(", "), { size: 18 })] }));
    }
    if (data.attendance.absent.length) {
      children.push(new Paragraph({ spacing: { before: 40 }, children: [run(`Nieobecni (${data.attendance.absent.length}): `, { bold: true, size: 18 }), run(data.attendance.absent.map((a) => a.club ? `${a.name} (${a.club})` : a.name).join(", "), { size: 18 })] }));
    }
    children.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "000000", space: 1 } }, spacing: { before: 120, after: 160 }, children: [] }));
  }

  for (const block of data.blocks) {
    if (block.kind === "point") {
      const p = block.point;
      pointHeading(p);
      if (p.joint && !p.joint.isLead)
        children.push(new Paragraph({ indent: { left: 720 }, children: [run(`Dyskusja łączna (${p.joint.label}) - opis przy ${p.joint.leadRef}.`)] }));
      else if (p.joint && p.joint.isLead)
        children.push(new Paragraph({ indent: { left: 720 }, children: [run(`Dyskusja łączna (${p.joint.label}). `, { bold: true }), ...((p.joint.speakers?.length ?? 0) > 0 ? [run("Głos zabrali: ", { bold: true }), run(p.joint.speakers!.join(", "))] : [])] }));
      if (p.discussion.length > 0)
        children.push(new Paragraph({ indent: { left: 720 }, children: [run("W dyskusji głos zabrali: ", { bold: true }), run(p.discussion.join(", "))] }));
      if (p.draftNumber) children.push(new Paragraph({ indent: { left: 720 }, children: [run(`Projekt uchwały nr ${p.draftNumber}.`)] }));
      for (const o of p.opinions ?? [])
        children.push(new Paragraph({ indent: { left: 720 }, children: [run(`Opinia: ${o.organ}`, { bold: true }), run(` - ${opinionText(o)}`)] }));
      for (const sp of p.speeches ?? [])
        children.push(new Paragraph({ indent: { left: 720 }, children: [run(`${sp.speaker}: `, { bold: true }), run(sp.quote ? `„${sp.text}”` : sp.text)] }));
      for (const n of p.protocolNotes ?? [])
        children.push(new Paragraph({ indent: { left: 720 }, children: [run(n)] }));
      for (const e of p.entries) docxEntry(children, e, docx, run);
    } else {
      children.push(new Paragraph({ spacing: { before: 200, after: 40 }, children: [run("Poza porządkiem obrad", { bold: true, size: 22 })] }));
      for (const e of block.entries) docxEntry(children, e, docx, run);
    }
  }

  const doc = new Document({
    styles: { default: { document: { run: { font: DOCX_FONT, size: 20 } } } },
    sections: [{ children }],
  });
  return Packer.toBlob(doc);
}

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

function docxEntry(
  children: unknown[], e: PointEntry, docx: typeof import("docx"),
  run: (text: string, opts?: Record<string, unknown>) => InstanceType<typeof import("docx").TextRun>,
) {
  const { Paragraph } = docx;
  if (e.kind === "motion") {
    (children as InstanceType<typeof Paragraph>[]).push(new Paragraph({
      indent: { left: 720 },
      children: [run("Wniosek formalny: ", { bold: true, size: 18 }), run(e.name, { size: 18 }), ...(e.time ? [run(` (${e.time})`, { size: 16, color: "000000" })] : [])],
    }));
    return;
  }
  docxVoteBlock(children, e.vote, docx, run);
}

function docxVoteBlock(
  children: unknown[], v: VoteBlock, docx: typeof import("docx"),
  run: (text: string, opts?: Record<string, unknown>) => InstanceType<typeof import("docx").TextRun>,
) {
  const { Paragraph } = docx;
  const push = (p: unknown) => (children as InstanceType<typeof Paragraph>[]).push(p as InstanceType<typeof Paragraph>);
  const line = (runs: InstanceType<typeof docx.TextRun>[]) => push(new Paragraph({ indent: { left: 720 }, children: runs }));

  if (v.scopeLabel) push(new Paragraph({ indent: { left: 720 }, spacing: { before: 120 }, children: [run(`Głosuje: ${v.scopeLabel}`, { bold: true })] }));
  push(new Paragraph({ indent: { left: 720 }, spacing: { before: v.scopeLabel ? 0 : 120 }, children: [run(v.title, { bold: true })] }));

  for (const l of voteLines(v)) {
    if ("names" in l) line([run(`${l.label} (${l.names.length}): `, { bold: true, size: 18 }), run(l.names.join(", "), { size: 18 })]);
    else line([run(l.text, { size: 18, italics: l.italics })]);
  }

  push(new Paragraph({ indent: { left: 720 }, spacing: { after: 120 }, children: [run(voteFoot(v), { size: 14 })] }));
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
  saveBlob(await buildDocx(data, false), `${fileName}.docx`);
}

export async function downloadProtocolDocx(data: ProtocolData, fileName: string) {
  saveBlob(await buildDocx(data, true), `${fileName}.docx`);
}
