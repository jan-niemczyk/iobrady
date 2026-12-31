import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { AlignmentType, BorderStyle, Document, Footer, Header, HeadingLevel, Packer, PageNumber, Paragraph, TabStopType, TextRun } from "docx";
import { renderPdf } from "@/lib/serverPdf";
import { REF_RE, type AttachmentMeta, type ProtocolModel, type ResolvedFile } from "@/lib/meetingProtocol";

/**
 * Protokół z posiedzenia (rozdz. 16.3 i 17): wstęp, porządek, przebieg w kolejności obrad
 * (dyskusja, ustalenia, rozstrzygnięcia z wynikiem), zakończenie, podpisy i spis załączników.
 * Treść budowana raz jako lista bloków, renderowana do PDF (Lato) i DOCX (Arial): numery
 * załączników i odwołania są w obu formatach zgodne.
 */

type Data = ProtocolModel["data"];
type Point = Data["points"][number];
type Entry = Point["entries"][number];
type VoteB = Extract<Entry, { kind: "vote" }>["vote"];

export interface Opts { recipient?: boolean }
export interface SpisRow { number: number; title: string; page?: number; separate?: boolean }

type Node =
  | { k: "head"; org: string; title: string; ref: string; when: string }
  | { k: "h"; level: 1 | 2 | 3; text: string }
  | { k: "p"; text: string; small?: boolean }
  | { k: "lp"; label: string; text: string; small?: boolean }
  | { k: "list"; items: { num: string; text: string; sub: boolean }[] }
  | { k: "decision"; head: string; lines: string[] }
  | { k: "end"; closing: string; signs: { role: string; name: string }[] }
  | { k: "spis"; rows: SpisRow[] };

const TZ = "Europe/Warsaw";
const isoDayText = (iso: string) => new Date(iso).toLocaleDateString("pl-PL", { day: "numeric", month: "long", year: "numeric", timeZone: TZ });
const hm = (iso: string) => new Date(iso).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
type Sit = { seq: number; startedAt: string | null; endedAt: string | null; endKind: string | null; note: string | null };
/** Części posiedzenia, gdy więcej niż jedna (dane starszych protokołów ich nie mają). */
const sitsOf = (d: Data): Sit[] => { const s = (d as { sittings?: Sit[] }).sittings ?? []; return s.length > 1 ? s : []; };
const sitText = (x: Sit) => `${x.startedAt ? `${isoDayText(x.startedAt)} r., godz. ${hm(x.startedAt)}${x.endedAt ? ` - ${hm(x.endedAt)}` : ""}` : ""}`;
const dayText = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("pl-PL", { day: "numeric", month: "long", year: "numeric", timeZone: TZ });
const ptLabel = (p: Point) => (p.unnumbered || !p.number.trim() ? p.title : `pkt ${p.number.replace(/\.$/, "")}`);
const ptNum = (p: Point) => (p.unnumbered || !p.number.trim() ? "" : `${p.number.replace(/\.$/, "")}.`);

export const meetingRef = (d: Data) => `${d.meetingNumber ? `${d.meetingNumber} - ` : ""}${d.meetingName}`;

/** Odwołania „[[zal:id]]” zamieniane na „załącznik nr N do protokołu” według bieżącej kolejności. */
export function withRefs(text: string, atts: AttachmentMeta[]): string {
  return text.replace(REF_RE, (_m, id: string) => {
    const a = atts.find((x) => x.id === id);
    return a ? `załącznik nr ${a.number} do protokołu` : "[odwołanie do usuniętego załącznika]";
  });
}
const paras = (t: string) => t.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);

// Treść automatyczna protokołu trafia do dokumentu: liczby i imienne wyniki, bez oceny wniosku
// (wynik sprawdzenia kworum zostaje).
function voteLines(v: VoteB): { head: string; lines: string[] } {
  // Jak we wzorze protokołu: „Głosowanie nr N”, przedmiot, „Wynik głosowania:” i liczby w wierszach.
  const head = `Głosowanie nr ${v.number ?? "-"}${v.secret ? " (tajne)" : ""}`;
  const lines: string[] = [`${v.title}${v.scopeLabel ? ` (głosuje: ${v.scopeLabel})` : ""}`, "Wynik głosowania:"];
  const c = "counts" in v ? v.counts : undefined;
  const rest = (x: NonNullable<typeof c>) => [
    ...(x.brak ? [`Nie głosowało - ${x.brak}`] : []), ...(x.nieob ? [`Nieobecni - ${x.nieob}`] : []), ...(x.wylaczeni ? [`Wyłączeni - ${x.wylaczeni}`] : []),
  ];
  if (v.type === "QUORUM" && "quorum" in v && v.quorum) {
    lines.push(`Obecnych - ${v.quorum.present.length}`, `Nieobecnych - ${v.quorum.absent.length}`);
    if (v.passed != null) lines.push(v.passed ? "Kworum jest." : "Brak kworum.");
  } else if (v.type === "LIST" && "list" in v && v.list) {
    if (c) lines.push(`Głosowało - ${c.glosowalo}`);
    for (const l of v.list) lines.push(`${l.label} - ${l.count}`);
    if (c) lines.push(...rest(c));
  } else if (v.type === "PACKAGE" && "pkg" in v && v.pkg) {
    if (c) lines.push(`Głosowało - ${c.glosowalo}`);
    for (const o of v.pkg) lines.push(`${o.label}: za - ${o.yes ?? 0}, przeciw - ${o.no ?? 0}, wstrzymało się - ${o.abstain ?? 0}`);
    if (c) lines.push(...rest(c));
  } else if (c) {
    lines.push(`Głosowało - ${c.glosowalo}`, `Za - ${c.za}`, `Przeciw - ${c.przeciw}`, `Wstrzymało się - ${c.wstrzym}`, ...rest(c));
  }
  return { head, lines };
}

export function introDefault(d: Data, atts: AttachmentMeta[]): string {
  const att = atts.find((a) => a.kind === "GENERATED" && a.source === "ATTENDANCE");
  const present = d.attendance.present.length, all = present + d.attendance.absent.length;
  const sits = sitsOf(d);
  const days = sits.length ? ` Posiedzenie odbyło się w ${sits.length} częściach: ${sits.map((x) => `część ${x.seq} - ${sitText(x)}`).join("; ")}.` : d.sittingDays.length > 1 ? ` Obrady odbyły się w dniach: ${d.sittingDays.map(dayText).join(", ")}.` : "";
  const open = d.meetingOpenTime ? `Posiedzenie otwarto ${d.meetingOpenTime}.` : "";
  const obec = all ? ` Na ${all} uprawnionych obecnych było ${present}${att ? ` (lista obecności - załącznik nr ${att.number} do protokołu)` : ""}.` : "";
  const nb = d.attendance.absent.length ? ` Nieobecni: ${d.attendance.absent.map((a) => a.name).join(", ")}.` : "";
  return `${open}${days}${obec}${nb}`.trim();
}
export function closingDefault(d: Data): string {
  return d.meetingCloseTime ? `Wobec wyczerpania porządku obrad posiedzenie zamknięto ${d.meetingCloseTime}.` : "";
}
/** Wygenerowany opis dyskusji punktu (gdy brak redakcji). */
export function discussionDefault(p: Point): string[] {
  const out: string[] = [];
  if (p.joint && !p.joint.isLead) out.push(`Dyskusja łączna (${p.joint.label}) - opis przy ${p.joint.leadRef}.`);
  else if (p.joint?.isLead) out.push(`Dyskusja łączna (${p.joint.label}).${p.joint.speakers?.length ? ` Głos zabrali: ${p.joint.speakers.join(", ")}.` : ""}`);
  if (p.discussion.length) out.push(`W dyskusji głos zabrali: ${p.discussion.join(", ")}.`);
  for (const sp of p.speeches ?? []) out.push(`${sp.speaker}: ${sp.quote ? `„${sp.text}”` : sp.text}`);
  for (const n of p.protocolNotes ?? []) out.push(n);
  return out;
}

function buildNodes(m: ProtocolModel, o: Opts, spis: SpisRow[]): Node[] {
  const { data: d, texts: t, attachments: atts } = m;
  const votesRep = atts.find((a) => a.kind === "GENERATED" && a.source === "VOTES_REPORT");
  const nodes: Node[] = [];
  const when = [sitsOf(d).length ? sitsOf(d).map((x) => (x.startedAt ? isoDayText(x.startedAt) : "")).filter((x, i, a) => x && a.indexOf(x) === i).join(", ") : d.sittingDays.length > 1 ? d.sittingDays.map(dayText).join(", ") : d.dateText, d.location ?? ""].filter(Boolean).join(", ");
  nodes.push({ k: "head", org: d.organization, title: `Protokół${d.meetingNumber ? ` nr ${d.meetingNumber}` : ""}`, ref: d.meetingName, when });
  if (m.version) nodes.push({ k: "p", text: `Wersja zatwierdzona nr ${m.version.number} z ${new Date(m.version.approvedAt).toLocaleDateString("pl-PL", { timeZone: TZ })}.`, small: true });
  const intro = t.intro?.trim() ? withRefs(t.intro, atts) : introDefault(d, atts);
  for (const x of paras(intro)) nodes.push({ k: "p", text: x });

  nodes.push({ k: "h", level: 2, text: "Porządek obrad" });
  nodes.push({ k: "list", items: d.points.map((p) => ({ num: ptNum(p), text: p.title, sub: p.isSubItem })) });

  nodes.push({ k: "h", level: 2, text: "Przebieg obrad" });
  const dayOf = new Map(d.agendaTimes.map((a) => [a.id, a.startedAt ? new Date(a.startedAt).toLocaleDateString("sv-SE", { timeZone: TZ }) : null]));
  let curDay: string | null = null;
  const sits = sitsOf(d);
  const startOf = new Map(d.agendaTimes.map((a) => [a.id, a.startedAt]));
  const sitOf = (iso: string | null | undefined) => { if (!iso) return null; const t = new Date(iso).getTime(); let r: Sit | null = null; for (const x of sits) if (x.startedAt && new Date(x.startedAt).getTime() <= t) r = x; return r ?? sits[0] ?? null; };
  let curSit: Sit | null = null;
  const openSit = (x: Sit) => {
    if (curSit && curSit.endKind === "ADJOURNED" && curSit.endedAt) nodes.push({ k: "p", text: `Obrady odroczono ${isoDayText(curSit.endedAt)} r. o godz. ${hm(curSit.endedAt)}${curSit.note ? ` (${curSit.note})` : ""}.` });
    nodes.push({ k: "h", level: 2, text: `Część ${x.seq} - ${sitText(x)}` });
    curSit = x;
  };
  if (sits.length) openSit(sits[0]);
  const attsFor = (id: string) => atts.filter((a) => a.agendaItemIds.includes(id));
  const attRef = (a: AttachmentMeta) => `załącznik nr ${a.number} do protokołu${o.recipient && a.confidential ? "" : ` (${a.title})`}`;

  const entryNodes = (entries: Entry[]) => {
    for (const e of entries) {
      // Punkt kontynuowany w kolejnej części: nagłówek części przed czynnością, która w niej nastąpiła.
      const es = sits.length ? sitOf((e as { at?: string | null }).at) : null;
      if (es && curSit && (e as { at?: string | null }).at && es.seq > (curSit as Sit).seq) openSit(es);
      if (e.kind === "motion") { nodes.push({ k: "lp", label: "Wniosek formalny: ", text: `${e.name}${e.time ? ` (${e.time})` : ""}`, small: true }); continue; }
      const { head, lines } = voteLines(e.vote);
      if (votesRep && !e.vote.secret) lines.push(`Wykaz imienny - załącznik nr ${votesRep.number} do protokołu.`);
      nodes.push({ k: "decision", head, lines });
    }
  };

  for (const b of d.blocks) {
    if (b.kind === "resume") {
      // Powrót do rozpatrywania punktu: numer i tytuł, pod nimi dalszy przebieg.
      const p = b.point;
      const first = (b.entries[0] as { at?: string | null } | undefined)?.at ?? null;
      const day = first ? new Date(first).toLocaleDateString("sv-SE", { timeZone: TZ }) : null;
      if (!sits.length && d.sittingDays.length > 1 && day && day !== curDay) { nodes.push({ k: "h", level: 2, text: `Obrady w dniu ${dayText(day)}` }); curDay = day; }
      const es = sits.length ? sitOf(first) : null;
      if (es && curSit && es.seq > (curSit as Sit).seq) openSit(es);
      nodes.push({ k: "h", level: 3, text: ptNum(p) ? `Ad ${ptNum(p)} ${p.title}` : p.title });
      nodes.push({ k: "p", text: "Powrót do rozpatrywania punktu.", small: true });
      entryNodes(b.entries);
      continue;
    }
    if (b.kind === "adhoc") {
      nodes.push({ k: "h", level: 3, text: "Poza porządkiem obrad" });
      const s = t.sections.adhoc;
      if (s?.discussion?.trim()) for (const x of paras(withRefs(s.discussion, atts))) nodes.push({ k: "p", text: x });
      entryNodes(b.entries);
      if (s?.findings?.trim()) for (const x of paras(withRefs(s.findings, atts))) nodes.push({ k: "lp", label: "Ustalenia: ", text: x });
      continue;
    }
    const p = b.point;
    const day = dayOf.get(p.id) ?? null;
    const ps = sits.length ? sitOf(startOf.get(p.id)) : null;
    if (ps && curSit && ps.seq > (curSit as Sit).seq) openSit(ps);
    if (!sits.length && d.sittingDays.length > 1 && day && day !== curDay) { nodes.push({ k: "h", level: 2, text: `Obrady w dniu ${dayText(day)}` }); curDay = day; }
    nodes.push({ k: "h", level: 3, text: ptNum(p) ? `Ad ${ptNum(p)} ${p.title}` : p.title });
    const meta = [p.draftNumber ? `Projekt uchwały nr ${p.draftNumber}.` : "", p.presenter ? `Referuje: ${p.presenter}.` : "", p.openTime ? `Godz. ${p.openTime}${p.closeTime ? ` - ${p.closeTime}` : ""}.` : ""].filter(Boolean).join(" ");
    if (meta) nodes.push({ k: "p", text: meta, small: true });
    const s = t.sections[p.id];
    if (p.withdrawn) {
      const w = p.withdrawn;
      nodes.push({ k: "p", text: `Punkt zdjęty z porządku obrad${w.note ? `: ${w.note}` : ""}${w.vote ? ` (${w.vote})` : ""}.` });
      if (s?.discussion?.trim()) for (const x of paras(withRefs(s.discussion, atts))) nodes.push({ k: "p", text: x });
      continue;
    }
    const disc = s?.discussion?.trim() ? paras(withRefs(s.discussion, atts)) : discussionDefault(p);
    for (const x of disc) nodes.push({ k: "p", text: x });
    for (const op of p.opinions ?? []) {
      const counts = op.yes != null || op.no != null ? `, za ${op.yes ?? 0}, przeciw ${op.no ?? 0}, wstrzymało się ${op.abstain ?? 0}` : "";
      const opAtt = atts.find((a) => a.source === "OPINION" && a.agendaItemIds.includes(p.id));
      nodes.push({ k: "lp", label: `Opinia: ${op.organ} - `, text: `${op.decision ?? "bez rozstrzygnięcia"}${counts}${op.source ? ` (${op.source})` : ""}${opAtt ? `; ${attRef(opAtt)}` : ""}.` });
    }
    const pa = attsFor(p.id).filter((a) => a.source !== "OPINION");
    if (pa.length) nodes.push({ k: "lp", label: "Materiały: ", text: `${pa.map(attRef).join("; ")}.`, small: true });
    entryNodes(p.entries);
    if (s?.findings?.trim()) for (const x of paras(withRefs(s.findings, atts))) nodes.push({ k: "lp", label: "Ustalenia: ", text: x });
  }

  const closing = t.closing?.trim() ? withRefs(t.closing, atts) : closingDefault(d);
  nodes.push({ k: "end", closing, signs: [{ role: "Protokołował(a)", name: t.recorder ?? "" }, { role: "Przewodniczący(a) obrad", name: t.chair ?? "" }] });
  if (spis.length) nodes.push({ k: "spis", rows: spis });
  return nodes;
}

export function spisRows(m: ProtocolModel, o: Opts): SpisRow[] {
  return m.attachments.map((a) => ({ number: a.number, title: o.recipient && a.confidential ? "Załącznik chroniony" : a.title }));
}

// ─── PDF ─────────────────────────────────────────────────────────────

const M = { l: 62, r: 50, t: 60, b: 56 };
const W = 595.28 - M.l - M.r;

function pdfNodes(nodes: Node[], firstPages?: Map<number, number>): unknown[] {
  const out: unknown[] = [];
  for (const n of nodes) {
    switch (n.k) {
      case "head":
        out.push({ text: n.org, fontSize: 10 }, { text: n.title, bold: true, fontSize: 18, margin: [0, 4, 0, 2] }, { text: n.ref, fontSize: 11 },
          ...(n.when ? [{ text: n.when, fontSize: 10, margin: [0, 1, 0, 0] }] : []),
          { canvas: [{ type: "line", x1: 0, y1: 0, x2: W, y2: 0, lineWidth: 1 }], margin: [0, 8, 0, 10] });
        break;
      case "h":
        out.push({ text: n.text, bold: true, fontSize: n.level === 2 ? 12.5 : 11, margin: [0, n.level === 2 ? 14 : 10, 0, 3], headlineLevel: 1 });
        break;
      case "p":
        out.push({ text: n.text, fontSize: n.small ? 9 : 10.5, alignment: n.small ? "left" : "justify", margin: [0, 0, 0, 4] });
        break;
      case "lp":
        out.push({ text: [{ text: n.label, bold: true }, n.text], fontSize: n.small ? 9 : 10.5, margin: [0, 0, 0, 4] });
        break;
      case "list":
        out.push({ table: { widths: [26, "*"], dontBreakRows: true, body: n.items.map((i) => i.sub
          ? [{ text: "" }, { columns: [{ text: i.num, width: 26 }, { text: i.text, width: "*" }], columnGap: 0 }]
          : [{ text: i.num }, { text: i.text }]) },
          layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 1, paddingBottom: () => 1 }, fontSize: 10, margin: [0, 0, 0, 4] });
        break;
      case "decision":
        // Rozstrzygnięcie razem z liczbami głosów.
        out.push({ stack: [{ text: n.head, bold: true }, ...n.lines.map((l) => ({ text: l }))], fontSize: 10, margin: [0, 4, 0, 6], unbreakable: true });
        break;
      case "end":
        out.push({ unbreakable: true, stack: [
          ...(n.closing ? [{ text: n.closing, fontSize: 10.5, margin: [0, 12, 0, 0] }] : []),
          { columns: n.signs.map((s) => ({ stack: [
            { canvas: [{ type: "line", x1: 0, y1: 0, x2: 190, y2: 0, lineWidth: 0.5, dash: { length: 2 } }], margin: [0, 48, 0, 3] },
            { text: s.role, fontSize: 9 }, ...(s.name ? [{ text: s.name, fontSize: 9 }] : []),
          ] })), columnGap: 60 },
        ] });
        break;
      case "spis":
        out.push({ text: "Spis załączników", bold: true, fontSize: 12.5, margin: [0, 18, 0, 4], headlineLevel: 1 });
        out.push({ table: { widths: [26, "*", 60], dontBreakRows: true, body: n.rows.map((r) => {
          const page = firstPages?.get(r.number);
          const link = page ? { linkToPage: page } : {};
          return [{ text: `${r.number}.`, ...link }, { text: `${r.title}${r.separate ? " (dostarczany osobno)" : ""}`, ...link }, { text: page ? `s. ${page}` : "", alignment: "right", ...link }];
        }) }, layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingTop: () => 1, paddingBottom: () => 1 }, fontSize: 10 });
        break;
    }
  }
  return out;
}

function pdfDef(nodes: Node[], ref: string, extra: unknown[] = [], firstPages?: Map<number, number>, noFrame?: Set<number>) {
  return {
    info: { title: `Protokół - ${ref}` },
    pageSize: "A4",
    pageMargins: [M.l, M.t, M.r, M.b],
    defaultStyle: { font: "Lato", fontSize: 10.5, lineHeight: 1.15 },
    header: (cp: number) => (cp > 1 && !noFrame?.has(cp) ? { text: `${ref} - protokół`, fontSize: 8, margin: [M.l, 28, M.r, 0] } : null),
    footer: (cp: number, pc: number) => (noFrame?.has(cp) ? null : { text: `Strona ${cp} z ${pc}`, alignment: "right", fontSize: 8, margin: [M.l, 20, M.r, 0] }),
    pageBreakBefore: (node: { headlineLevel?: number; startPosition: { top: number; pageInnerHeight: number } }) =>
      node.headlineLevel === 1 && node.startPosition.top > node.startPosition.pageInnerHeight - 80,
    content: [...pdfNodes(nodes, firstPages), ...extra],
  };
}

export async function protocolPdf(m: ProtocolModel, o: Opts = {}): Promise<Buffer> {
  return renderPdf(pdfDef(buildNodes(m, o, spisRows(m, o)), meetingRef(m.data)));
}

/** Plik nadaje się do scalenia: PDF bez szyfrowania albo obraz PNG/JPG. */
async function mergeInfo(f: ResolvedFile): Promise<{ pages: number; image: boolean } | null> {
  if (f.mimeType === "image/png" || f.mimeType === "image/jpeg") return { pages: 1, image: true };
  if (f.mimeType !== "application/pdf") return null;
  try { const d = await PDFDocument.load(f.buffer); return { pages: d.getPageCount(), image: false }; } catch { return null; }
}

/**
 * Komplet PDF: protokół, a po nim każdy załącznik poprzedzony kartą z numerem i tytułem.
 * Strony załączników PDF wstawiane w miejsca zarezerwowane w tym samym dokumencie, dzięki czemu
 * odsyłacze ze spisu prowadzą do właściwej strony. Oryginały pozostają nienaruszone (paczka ZIP).
 */
export async function protocolMergedPdf(m: ProtocolModel, files: ResolvedFile[], o: Opts = {}): Promise<Buffer> {
  const ref = meetingRef(m.data);
  const atts = m.attachments.filter((a) => !(o.recipient && a.confidential));
  const info = new Map<string, { pages: number; image: boolean } | null>();
  for (const a of atts) { const f = files.find((x) => x.id === a.id); info.set(a.id, f ? await mergeInfo(f) : null); }
  const baseRows = spisRows(m, o).map((r) => {
    const a = m.attachments[r.number - 1];
    return { ...r, separate: !(o.recipient && a.confidential) && !info.get(a.id) };
  });

  let protoPages = (await PDFDocument.load(await renderPdf(pdfDef(buildNodes(m, o, baseRows.map((r) => ({ ...r, page: 999 }))), ref)))).getPageCount();
  for (let pass = 0; pass < 3; pass++) {
    const first = new Map<number, number>();
    const noFrame = new Set<number>();
    const extra: unknown[] = [];
    const slots: { id: string; start: number; pages: number }[] = [];
    let page = protoPages;
    for (const a of atts) {
      const mi = info.get(a.id);
      if (!mi) continue;
      page += 1; first.set(a.number, page);
      extra.push({ pageBreak: "before", stack: [
        { text: `Załącznik nr ${a.number} do protokołu`, bold: true, fontSize: 20, margin: [0, 220, 0, 8] },
        { text: a.title, fontSize: 14, margin: [0, 0, 0, 6] },
        { text: ref, fontSize: 10 },
      ] });
      const f = files.find((x) => x.id === a.id)!;
      if (mi.image) {
        extra.push({ pageBreak: "before", image: `data:${f.mimeType};base64,${f.buffer.toString("base64")}`, fit: [W, 842 - M.t - M.b] });
        page += 1; noFrame.add(page);
      } else {
        for (let i = 0; i < mi.pages; i++) { extra.push({ text: " ", pageBreak: "before" }); noFrame.add(page + 1 + i); }
        slots.push({ id: a.id, start: page + 1, pages: mi.pages });
        page += mi.pages;
      }
    }
    const buf = await renderPdf(pdfDef(buildNodes(m, o, baseRows), ref, extra, first, noFrame));
    const doc = await PDFDocument.load(buf);
    if (doc.getPageCount() !== page) { protoPages += doc.getPageCount() - page; continue; }
    for (const s of slots) {
      const src = await PDFDocument.load(files.find((x) => x.id === s.id)!.buffer);
      const emb = await doc.embedPdf(src, src.getPageIndices());
      emb.forEach((e, i) => { const pg = doc.getPage(s.start - 1 + i); pg.setSize(e.width, e.height); pg.drawPage(e, { x: 0, y: 0 }); });
    }
    return Buffer.from(await doc.save());
  }
  throw new Error("Nie udało się ułożyć stron kompletu.");
}

// ─── DOCX ────────────────────────────────────────────────────────────

const FONT = "Arial";
const run = (text: string, o: { bold?: boolean; size?: number } = {}) => new TextRun({ text, bold: o.bold, size: o.size, font: FONT });

export async function protocolDocx(m: ProtocolModel, o: Opts = {}): Promise<Buffer> {
  const ref = meetingRef(m.data);
  const ch: Paragraph[] = [];
  for (const n of buildNodes(m, o, spisRows(m, o))) {
    switch (n.k) {
      case "head":
        ch.push(new Paragraph({ children: [run(n.org, { size: 20 })] }), new Paragraph({ heading: HeadingLevel.TITLE, children: [run(n.title)] }), new Paragraph({ children: [run(n.ref)] }));
        if (n.when) ch.push(new Paragraph({ children: [run(n.when, { size: 20 })] }));
        ch.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: "000000", space: 1 } }, spacing: { after: 200 }, children: [] }));
        break;
      case "h": ch.push(new Paragraph({ heading: n.level === 2 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2, keepNext: true, children: [run(n.text)] })); break;
      case "p": ch.push(new Paragraph({ style: n.small ? "Meta" : undefined, alignment: n.small ? undefined : AlignmentType.JUSTIFIED, children: [run(n.text)] })); break;
      case "lp": ch.push(new Paragraph({ style: n.small ? "Meta" : undefined, children: [run(n.label, { bold: true }), run(n.text)] })); break;
      case "list":
        for (const i of n.items) {
          const left = i.sub ? 1020 : 510;
          ch.push(new Paragraph({ indent: { left, hanging: 510 }, tabStops: [{ type: TabStopType.LEFT, position: left }], spacing: { after: 20 }, children: [run(`${i.num}\t${i.text}`)] }));
        }
        break;
      case "decision":
        ch.push(new Paragraph({ keepNext: true, keepLines: true, spacing: { before: 120, after: 0 }, children: [run(n.head, { bold: true })] }));
        n.lines.forEach((l, i) => ch.push(new Paragraph({ keepNext: i < n.lines.length - 1, keepLines: true, spacing: { after: i === n.lines.length - 1 ? 120 : 0 }, children: [run(l)] })));
        break;
      case "end":
        if (n.closing) ch.push(new Paragraph({ keepNext: true, spacing: { before: 240 }, children: [run(n.closing)] }));
        ch.push(new Paragraph({ keepNext: true, spacing: { before: 720 }, tabStops: [{ type: TabStopType.LEFT, position: 5100 }], children: [run("................................................\t................................................")] }));
        ch.push(new Paragraph({ keepNext: true, tabStops: [{ type: TabStopType.LEFT, position: 5100 }], children: [run(`${n.signs[0].role}\t${n.signs[1].role}`, { size: 18 })] }));
        ch.push(new Paragraph({ tabStops: [{ type: TabStopType.LEFT, position: 5100 }], children: [run(`${n.signs[0].name}\t${n.signs[1].name}`, { size: 18 })] }));
        break;
      case "spis":
        ch.push(new Paragraph({ heading: HeadingLevel.HEADING_1, keepNext: true, children: [run("Spis załączników")] }));
        for (const r of n.rows) ch.push(new Paragraph({ indent: { left: 510, hanging: 510 }, tabStops: [{ type: TabStopType.LEFT, position: 510 }], children: [run(`${r.number}.\t${r.title}`)] }));
        break;
    }
  }
  const pageNo = () => new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ children: ["Strona ", PageNumber.CURRENT, " z ", PageNumber.TOTAL_PAGES], font: FONT, size: 16 })] });
  const doc = new Document({
    creator: "iOBRADY", title: `Protokół - ${ref}`,
    styles: {
      default: { document: { run: { font: FONT, size: 21 }, paragraph: { spacing: { after: 80 } } } },
      paragraphStyles: [
        { id: "Title", name: "Title", basedOn: "Normal", next: "Normal", run: { font: FONT, size: 36, bold: true }, paragraph: { spacing: { before: 60, after: 40 } } },
        { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true, run: { font: FONT, size: 25, bold: true }, paragraph: { spacing: { before: 280, after: 80 }, keepNext: true } },
        { id: "Heading2", name: "Heading 2", basedOn: "Normal", next: "Normal", quickFormat: true, run: { font: FONT, size: 22, bold: true }, paragraph: { spacing: { before: 200, after: 60 }, keepNext: true } },
        { id: "Meta", name: "Informacja uzupełniająca", basedOn: "Normal", next: "Normal", run: { font: FONT, size: 18 } },
      ],
    },
    sections: [{
      properties: { titlePage: true, page: { margin: { top: 1134, bottom: 1134, left: 1247, right: 1020, header: 567, footer: 567 } } },
      headers: { default: new Header({ children: [new Paragraph({ children: [run(`${ref} - protokół`, { size: 16 })] })] }), first: new Header({ children: [new Paragraph({ children: [] })] }) },
      footers: { default: new Footer({ children: [pageNo()] }), first: new Footer({ children: [pageNo()] }) },
      children: ch,
    }],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

// ─── Paczka ──────────────────────────────────────────────────────────

const safe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/\s+/g, " ").trim().slice(0, 100);
const extOf = (f: ResolvedFile) => (f.fileName.match(/\.([a-z0-9]{2,5})$/i)?.[1] ?? (f.mimeType === "application/pdf" ? "pdf" : "bin")).toLowerCase();

/** Protokół (PDF i DOCX) oraz oryginały plików w kolejności spisu, nazwy poprzedzone numerem. */
export async function protocolZip(m: ProtocolModel, files: ResolvedFile[], o: Opts = {}): Promise<Buffer> {
  const zip = new JSZip();
  const pad = (n: number) => String(n).padStart(2, "0");
  zip.file(`00 Protokół.pdf`, await protocolPdf(m, o));
  zip.file(`00 Protokół.docx`, await protocolDocx(m, o));
  for (const a of m.attachments) {
    if (o.recipient && a.confidential) continue;
    const f = files.find((x) => x.id === a.id);
    if (f) zip.file(`${pad(a.number)} ${safe(a.title)}.${extOf(f)}`, f.buffer);
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
