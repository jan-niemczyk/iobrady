import { fmtWeight } from "@/lib/weightedVotes";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { AlignmentType, Document, Footer, Packer, PageNumber, Paragraph, TabStopType, TextRun } from "docx";
import { docxHeadingStyles, H1, H2, H3 } from "@/lib/docxHeadings";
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

// Układ według wzoru protokołu: tytuł wyśrodkowany w trzech wierszach, akapity wyjustowane,
// „Zrealizowany porządek obrad”, punkty jako pogrubione pozycje numerowane, wystąpienia z
// pogrubionym mówcą, głosowania „Głosowanie nr N” z wynikiem w wierszach i wynikami imiennymi.
type Node =
  | { k: "title"; lines: string[] }
  | { k: "gap" }
  | { k: "hb"; text: string }
  | { k: "p"; text: string; label?: string }
  | { k: "list"; items: { num: string; text: string; sub: boolean }[] }
  | { k: "ph"; num: string; text: string; sub: boolean }
  | { k: "vote"; head: string; title: string; counts: string[]; named: { label: string; names: string[] }[] }
  | { k: "end"; closing: string; role: string; name: string }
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

// Treść automatyczna protokołu: liczby i wyniki imienne (jawne), bez oceny wniosku - ocenę
// („przyjęto/odrzucono”) widzi tylko operator i przewodniczący, protokolant dopisuje ją sam.
function voteNode(v: VoteB): Extract<Node, { k: "vote" }> {
  const head = `Głosowanie nr ${v.number ?? "-"}${v.secret ? " (tajne)" : ""}`;
  const title = `${v.title}${v.scopeLabel ? ` (głosuje: ${v.scopeLabel})` : ""}`;
  const counts: string[] = [];
  const named: { label: string; names: string[] }[] = [];
  const c = "counts" in v ? v.counts : undefined;
  const rest = (x: NonNullable<typeof c>) => [
    ...(x.brak ? [`Nie głosowało - ${x.brak}`] : []), ...(x.nieob ? [`Nieobecni - ${x.nieob}`] : []), ...(x.wylaczeni ? [`Wyłączeni - ${x.wylaczeni}`] : []),
  ];
  const add = (label: string, names: string[] | undefined) => { if (names?.length) named.push({ label, names }); };
  if (v.type === "QUORUM" && "quorum" in v && v.quorum) {
    counts.push(`Obecnych - ${v.quorum.present.length}`, `Nieobecnych - ${v.quorum.absent.length}`);
    if (v.passed != null) counts.push(v.passed ? "Kworum jest." : "Brak kworum.");
    add("Nieobecni", v.quorum.absent);
  } else if (v.type === "LIST" && "list" in v && v.list) {
    if (c) counts.push(`Głosowało - ${c.glosowalo}`);
    for (const l of v.list) { counts.push(`${l.label} - ${l.count}`); add(l.label, l.za); }
    if (c) counts.push(...rest(c));
  } else if (v.type === "PACKAGE" && "pkg" in v && v.pkg) {
    if (c) counts.push(`Głosowało - ${c.glosowalo}`);
    for (const o of v.pkg) {
      counts.push(`${o.label}: za - ${o.yes ?? 0}, przeciw - ${o.no ?? 0}, wstrzymało się - ${o.abstain ?? 0}`);
      if ("za" in o) { add(`${o.label} - za`, o.za); add(`${o.label} - przeciw`, o.przeciw); add(`${o.label} - wstrzymało się`, o.wstrzym); }
    }
    if (c) counts.push(...rest(c));
  } else if (c) {
    counts.push(`Głosowało - ${c.glosowalo}`, `Za - ${c.za}`, `Przeciw - ${c.przeciw}`, `Wstrzymało się - ${c.wstrzym}`, ...rest(c));
    if ("weights" in v && v.weights) {
      const w = v.weights;
      counts.push(`Głosy oddane - ${fmtWeight(w.cast)} z ${fmtWeight(w.present)} głosów obecnych: za - ${fmtWeight(w.yes)}, przeciw - ${fmtWeight(w.no)}, wstrzymujące się - ${fmtWeight(w.abstain)}`);
    }
    if ("za" in v) { add("Za", v.za); add("Przeciw", v.przeciw); add("Wstrzymało się", v.wstrzym); if ("podzielone" in v) add("Głosy podzielone", v.podzielone); add("Nie głosowało", v.brak); }
  }
  if ("nieob" in v && v.type !== "QUORUM") add("Nieobecni", v.nieob);
  if ("wylaczeni" in v) add("Wyłączeni", v.wylaczeni);
  return { k: "vote", head, title, counts, named };
}

export function introDefault(d: Data, atts: AttachmentMeta[]): string {
  const att = atts.find((a) => a.kind === "GENERATED" && a.source === "ATTENDANCE");
  const present = d.attendance.present.length, all = present + d.attendance.absent.length;
  const sits = sitsOf(d);
  const out: string[] = [];
  if (d.location) out.push(`Miejsce obrad: ${d.location}.`);
  if (d.chairName) out.push(`Obrady prowadzi ${d.chairName}.`);
  const days = sits.length ? `Posiedzenie odbyło się w ${sits.length} częściach: ${sits.map((x) => `część ${x.seq} - ${sitText(x)}`).join("; ")}.` : d.sittingDays.length > 1 ? `Obrady odbyły się w dniach: ${d.sittingDays.map(dayText).join(", ")}.` : "";
  const open = [d.meetingOpenTime ? `Posiedzenie otwarto ${d.meetingOpenTime}.` : "", days].filter(Boolean).join(" ");
  if (open) out.push(open);
  const names = (d as { presentNames?: string[] }).presentNames ?? [];
  if (all) out.push(`W obradach uczestniczy ${present} z ${all} uprawnionych${names.length ? `: ${names.join(", ")}` : ""}.${att ? ` Lista obecności stanowi załącznik nr ${att.number} do protokołu.` : ""}`);
  if (d.attendance.absent.length) out.push(`Nieobecni: ${d.attendance.absent.map((a) => a.name).join(", ")}.`);
  return out.join("\n\n");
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

/** „Mówca: treść” w redagowanym tekście - mówca pogrubiony jak we wzorze. */
function speechPara(x: string): Extract<Node, { k: "p" }> {
  const m = x.match(/^([^:\n.]{3,140}):\s+([\s\S]+)$/);
  return m && /\s/.test(m[1].trim()) ? { k: "p", label: `${m[1]}: `, text: m[2] } : { k: "p", text: x };
}

function buildNodes(m: ProtocolModel, o: Opts, spis: SpisRow[]): Node[] {
  const { data: d, texts: t, attachments: atts } = m;
  const nodes: Node[] = [];
  const when = sitsOf(d).length
    ? sitsOf(d).map((x) => (x.startedAt ? isoDayText(x.startedAt) : "")).filter((x, i, a) => x && a.indexOf(x) === i).join(", ")
    : d.sittingDays.length > 1 ? d.sittingDays.map(dayText).join(", ") : d.dateText;
  nodes.push({ k: "title", lines: [`Protokół${d.meetingNumber ? ` nr ${d.meetingNumber}` : ""}`, d.meetingName, ...(when ? [`w dniu ${when} r.`] : [])] });
  nodes.push({ k: "gap" });
  if (m.version) nodes.push({ k: "p", text: `Wersja zatwierdzona nr ${m.version.number} z ${new Date(m.version.approvedAt).toLocaleDateString("pl-PL", { timeZone: TZ })}.` });
  const intro = t.intro?.trim() ? withRefs(t.intro, atts) : introDefault(d, atts);
  for (const x of paras(intro)) nodes.push({ k: "p", text: x });
  nodes.push({ k: "gap" });

  nodes.push({ k: "hb", text: "Zrealizowany porządek obrad" });
  nodes.push({ k: "list", items: d.points.map((p) => ({ num: ptNum(p), text: p.title, sub: p.isSubItem })) });
  nodes.push({ k: "gap" }, { k: "gap" });

  const dayOf = new Map(d.agendaTimes.map((a) => [a.id, a.startedAt ? new Date(a.startedAt).toLocaleDateString("sv-SE", { timeZone: TZ }) : null]));
  let curDay: string | null = null;
  const sits = sitsOf(d);
  const startOf = new Map(d.agendaTimes.map((a) => [a.id, a.startedAt]));
  const sitOf = (iso: string | null | undefined) => { if (!iso) return null; const tt = new Date(iso).getTime(); let r: Sit | null = null; for (const x of sits) if (x.startedAt && new Date(x.startedAt).getTime() <= tt) r = x; return r ?? sits[0] ?? null; };
  let curSit: Sit | null = null;
  const openSit = (x: Sit) => {
    if (curSit && curSit.endKind === "ADJOURNED" && curSit.endedAt) nodes.push({ k: "p", text: `Obrady odroczono ${isoDayText(curSit.endedAt)} r. o godz. ${hm(curSit.endedAt)}${curSit.note ? ` (${curSit.note})` : ""}.` });
    nodes.push({ k: "hb", text: `Część ${x.seq} - ${sitText(x)}` });
    curSit = x;
  };
  if (sits.length) openSit(sits[0]);
  const newDay = (day: string | null) => { if (!sits.length && d.sittingDays.length > 1 && day && day !== curDay) { nodes.push({ k: "hb", text: `Obrady w dniu ${dayText(day)} r.` }); curDay = day; } };
  const attsFor = (id: string) => atts.filter((a) => a.agendaItemIds.includes(id));
  const attRef = (a: AttachmentMeta) => `załącznik nr ${a.number} do protokołu${o.recipient && a.confidential ? "" : ` (${a.title})`}`;
  const heading = (p: Point) => nodes.push({ k: "ph", num: ptNum(p), text: p.title, sub: p.isSubItem });

  const entryNodes = (entries: Entry[]) => {
    for (const e of entries) {
      const es = sits.length ? sitOf((e as { at?: string | null }).at) : null;
      if (es && curSit && (e as { at?: string | null }).at && es.seq > (curSit as Sit).seq) openSit(es);
      if (e.kind === "motion") { nodes.push({ k: "p", text: `${e.name} zgłasza wniosek formalny${e.time ? ` (godz. ${e.time})` : ""}.` }); continue; }
      nodes.push(voteNode(e.vote));
    }
  };

  for (const b of d.blocks) {
    if (b.kind === "resume") {
      // Powrót do rozpatrywania punktu: numer i tytuł punktu, pod nimi dalszy przebieg.
      const first = (b.entries[0] as { at?: string | null } | undefined)?.at ?? null;
      newDay(first ? new Date(first).toLocaleDateString("sv-SE", { timeZone: TZ }) : null);
      const es = sits.length ? sitOf(first) : null;
      if (es && curSit && es.seq > (curSit as Sit).seq) openSit(es);
      heading(b.point);
      entryNodes(b.entries);
      nodes.push({ k: "gap" });
      continue;
    }
    if (b.kind === "adhoc") {
      const first = b.entries[0];
      const label = first?.kind === "vote" && first.vote.contextLabel ? first.vote.contextLabel : first?.kind === "motion" ? "Wniosek formalny" : "Poza porządkiem obrad";
      nodes.push({ k: "hb", text: label });
      const s = t.sections.adhoc;
      if (s?.discussion?.trim()) for (const x of paras(withRefs(s.discussion, atts))) nodes.push(speechPara(x));
      entryNodes(b.entries);
      if (s?.findings?.trim()) for (const x of paras(withRefs(s.findings, atts))) nodes.push({ k: "p", text: x });
      nodes.push({ k: "gap" });
      continue;
    }
    const p = b.point;
    const ps = sits.length ? sitOf(startOf.get(p.id)) : null;
    if (ps && curSit && ps.seq > (curSit as Sit).seq) openSit(ps);
    newDay(dayOf.get(p.id) ?? null);
    heading(p);
    const s = t.sections[p.id];
    if (p.withdrawn) {
      const w = p.withdrawn;
      nodes.push({ k: "p", text: `Punkt zdjęty z porządku obrad${w.note ? `: ${w.note}` : ""}${w.vote ? ` (${w.vote})` : ""}.` });
      if (s?.discussion?.trim()) for (const x of paras(withRefs(s.discussion, atts))) nodes.push(speechPara(x));
      nodes.push({ k: "gap" });
      continue;
    }
    const meta = [p.draftNumber ? `Projekt uchwały nr ${p.draftNumber}.` : "", p.presenter ? `Referuje ${p.presenter}.` : ""].filter(Boolean).join(" ");
    if (meta) nodes.push({ k: "p", text: meta });
    if (s?.discussion?.trim()) for (const x of paras(withRefs(s.discussion, atts))) nodes.push(speechPara(x));
    else {
      if (p.joint && !p.joint.isLead) nodes.push({ k: "p", text: `Dyskusja łączna (${p.joint.label}) - przebieg przy ${p.joint.leadRef}.` });
      else if (p.joint?.isLead) nodes.push({ k: "p", text: `Dyskusja łączna (${p.joint.label}).${p.joint.speakers?.length ? ` Głos zabrali: ${p.joint.speakers.join(", ")}.` : ""}` });
      if (p.discussion.length) nodes.push({ k: "p", text: `W dyskusji głos zabrali: ${p.discussion.join(", ")}.` });
      for (const sp of p.speeches ?? []) nodes.push(sp.speaker ? { k: "p", label: `${sp.speaker}: `, text: sp.quote ? `„${sp.text}”` : sp.text } : { k: "p", text: sp.text });
      for (const n of p.protocolNotes ?? []) for (const x of paras(n)) nodes.push({ k: "p", text: x });
    }
    for (const op of p.opinions ?? []) {
      const counts = op.yes != null || op.no != null ? `, za ${op.yes ?? 0}, przeciw ${op.no ?? 0}, wstrzymało się ${op.abstain ?? 0}` : "";
      const opAtt = atts.find((a) => a.source === "OPINION" && a.agendaItemIds.includes(p.id));
      nodes.push({ k: "p", text: `Opinia - ${op.organ}: ${op.decision ?? "bez rozstrzygnięcia"}${counts}${op.source ? ` (${op.source})` : ""}${opAtt ? `; ${attRef(opAtt)}` : ""}.` });
    }
    const pa = attsFor(p.id).filter((a) => a.source !== "OPINION");
    if (pa.length) nodes.push({ k: "p", text: `Materiały: ${pa.map(attRef).join("; ")}.` });
    entryNodes(p.entries);
    if (s?.findings?.trim()) for (const x of paras(withRefs(s.findings, atts))) nodes.push({ k: "p", text: x });
    nodes.push({ k: "gap" });
  }

  const closing = t.closing?.trim() ? withRefs(t.closing, atts) : closingDefault(d);
  nodes.push({ k: "end", closing, role: "Sporządził(a):", name: t.recorder ?? "" });
  if (spis.length) nodes.push({ k: "spis", rows: spis });
  return nodes;
}

export function spisRows(m: ProtocolModel, o: Opts): SpisRow[] {
  return m.attachments.map((a) => ({ number: a.number, title: o.recipient && a.confidential ? "Załącznik chroniony" : a.title }));
}

// ─── PDF ─────────────────────────────────────────────────────────────

// Marginesy 2,5 cm jak we wzorze; tekst 10 pt.
const M = { l: 71, r: 71, t: 71, b: 71 };
const W = 595.28 - M.l - M.r;
const PS = 8; // odstęp po akapicie (8 pt jak we wzorze)

function pdfNodes(nodes: Node[], firstPages?: Map<number, number>): unknown[] {
  const out: unknown[] = [];
  for (const n of nodes) {
    switch (n.k) {
      case "title":
        out.push({ text: n.lines.join("\n"), bold: true, alignment: "center", lineHeight: 1.5, margin: [0, 0, 0, PS] });
        break;
      case "gap":
        out.push({ text: " ", margin: [0, 0, 0, PS] });
        break;
      case "hb":
        out.push({ text: n.text, bold: true, alignment: "justify", margin: [0, 0, 0, PS], headlineLevel: 1 });
        break;
      case "p":
        out.push({ text: n.label ? [{ text: n.label, bold: true }, n.text] : n.text, alignment: "justify", margin: [0, 0, 0, PS] });
        break;
      case "list":
        // Pusta lista (np. posiedzenie bez porządku obrad): pdfmake nie przyjmuje tabeli bez wierszy.
        if (!n.items.length) break;
        out.push({ table: { widths: [18, "*"], dontBreakRows: true, body: n.items.map((i) => i.sub
          ? [{ text: "" }, { columns: [{ text: i.num, width: 18 }, { text: i.text, width: "*", alignment: "justify" }], columnGap: 0 }]
          : [{ text: i.num }, { text: i.text, alignment: "justify" }]) },
          layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 0 }, margin: [0, 0, 0, PS] });
        break;
      case "ph":
        out.push({ columns: [{ text: n.num, width: (n.sub ? 36 : 18), bold: true, ...(n.sub ? { margin: [18, 0, 0, 0] } : {}) }, { text: n.text, bold: true, width: "*", alignment: "justify" }], columnGap: 0, margin: [0, 0, 0, PS], headlineLevel: 1 });
        break;
      case "vote":
        out.push({ unbreakable: true, stack: [
          { text: n.head, bold: true },
          { text: n.title, alignment: "justify", margin: [0, 0, 0, PS] },
          { text: "Wynik głosowania:" },
          ...n.counts.map((l) => ({ text: l, margin: [35, 0, 0, 0] })),
        ], margin: [0, 0, 0, PS] });
        if (n.named.length) out.push({ stack: [
          { text: "Wyniki imienne:" },
          ...n.named.map((x) => ({ text: [{ text: `${x.label} (${x.names.length}): ` }, x.names.join(", ")], alignment: "justify", margin: [35, 0, 0, 0] })),
        ], margin: [0, 0, 0, PS] });
        break;
      case "end":
        out.push({ unbreakable: true, stack: [
          ...(n.closing ? [{ text: n.closing, alignment: "justify", margin: [0, 0, 0, PS] }] : []),
          { text: " ", margin: [0, 0, 0, PS] },
          { text: n.role },
          { text: n.name || " " },
        ] });
        break;
      case "spis":
        out.push({ text: "Załączniki do protokołu:", margin: [0, 2 * PS + 10, 0, 2], headlineLevel: 1 });
        out.push({ table: { widths: [18, "*", 50], dontBreakRows: true, body: n.rows.map((r) => {
          const page = firstPages?.get(r.number);
          const link = page ? { linkToPage: page } : {};
          return [{ text: `${r.number}.`, ...link }, { text: `${r.title}${r.separate ? " (dostarczany osobno)" : ""}`, ...link }, { text: page ? `s. ${page}` : "", alignment: "right", ...link }];
        }) }, layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingTop: () => 0, paddingBottom: () => 0 } });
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
    defaultStyle: { font: "Lato", fontSize: 10, lineHeight: 1.12 },
    // Jak we wzorze: numer strony w stopce od drugiej strony, bez nagłówka.
    footer: (cp: number) => (cp === 1 || noFrame?.has(cp) ? null : { text: String(cp), alignment: "right", fontSize: 10, margin: [M.l, 28, M.r, 0] }),
    pageBreakBefore: (node: { headlineLevel?: number; startPosition: { top: number; pageInnerHeight: number } }) =>
      node.headlineLevel === 1 && node.startPosition.top > node.startPosition.pageInnerHeight - 70,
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
const SZ = 20; // 10 pt
const run = (text: string, o: { bold?: boolean; br?: boolean } = {}) => new TextRun({ text, bold: o.bold, size: SZ, font: FONT, break: o.br ? 1 : undefined });
const J = AlignmentType.JUSTIFIED;

export async function protocolDocx(m: ProtocolModel, o: Opts = {}): Promise<Buffer> {
  const ref = meetingRef(m.data);
  const ch: Paragraph[] = [];
  for (const n of buildNodes(m, o, spisRows(m, o))) {
    switch (n.k) {
      case "title":
        ch.push(new Paragraph({ heading: H1, alignment: AlignmentType.CENTER, spacing: { line: 360 }, children: n.lines.map((l, i) => run(l, { bold: true, br: i > 0 })) }));
        break;
      case "gap": ch.push(new Paragraph({ alignment: J, children: [] })); break;
      case "hb": ch.push(new Paragraph({ heading: H2, alignment: J, keepNext: true, children: [run(n.text, { bold: true })] })); break;
      case "p": ch.push(new Paragraph({ alignment: J, children: n.label ? [run(n.label, { bold: true }), run(n.text)] : [run(n.text)] })); break;
      case "list":
        n.items.forEach((i, idx) => {
          const left = i.sub ? 714 : 357;
          ch.push(new Paragraph({ alignment: J, indent: { left, hanging: 357 }, tabStops: [{ type: TabStopType.LEFT, position: left }], spacing: { after: idx === n.items.length - 1 ? 160 : 0 }, children: [run(`${i.num}\t${i.text}`)] }));
        });
        break;
      case "ph": {
        const left = n.sub ? 714 : 357;
        ch.push(new Paragraph({ heading: n.sub ? H3 : H2, alignment: J, keepNext: true, indent: { left, hanging: 357 }, tabStops: [{ type: TabStopType.LEFT, position: left }], children: [run(n.num ? `${n.num}\t${n.text}` : n.text, { bold: true })] }));
        break;
      }
      case "vote":
        ch.push(new Paragraph({ heading: H3, alignment: J, keepNext: true, spacing: { after: 0 }, children: [run(n.head, { bold: true })] }));
        ch.push(new Paragraph({ alignment: J, keepNext: true, children: [run(n.title)] }));
        ch.push(new Paragraph({ alignment: J, keepNext: true, spacing: { after: 0 }, children: [run("Wynik głosowania:")] }));
        n.counts.forEach((l, i) => ch.push(new Paragraph({ alignment: J, keepNext: i < n.counts.length - 1, indent: { left: 709 }, spacing: { after: i === n.counts.length - 1 ? 160 : 0 }, children: [run(l)] })));
        if (n.named.length) {
          ch.push(new Paragraph({ alignment: J, keepNext: true, spacing: { after: 0 }, children: [run("Wyniki imienne:")] }));
          n.named.forEach((x, i) => ch.push(new Paragraph({ alignment: J, indent: { left: 709 }, spacing: { after: i === n.named.length - 1 ? 160 : 0 }, children: [run(`${x.label} (${x.names.length}): ${x.names.join(", ")}`)] })));
        }
        break;
      case "end":
        if (n.closing) ch.push(new Paragraph({ alignment: J, children: [run(n.closing)] }));
        ch.push(new Paragraph({ alignment: J, children: [] }));
        ch.push(new Paragraph({ alignment: J, keepNext: true, spacing: { after: 0 }, children: [run(n.role)] }));
        ch.push(new Paragraph({ alignment: J, children: [run(n.name)] }));
        break;
      case "spis":
        ch.push(new Paragraph({ alignment: J, children: [] }), new Paragraph({ alignment: J, keepNext: true, spacing: { after: 0 }, children: [run("Załączniki do protokołu:")] }));
        n.rows.forEach((r, i) => ch.push(new Paragraph({ alignment: J, indent: { left: 357, hanging: 357 }, tabStops: [{ type: TabStopType.LEFT, position: 357 }], spacing: { after: i === n.rows.length - 1 ? 160 : 0 }, children: [run(`${r.number}.\t${r.title}`)] })));
        break;
    }
  }
  const doc = new Document({
    creator: "iOBRADY", title: `Protokół - ${ref}`,
    styles: { default: { document: { run: { font: FONT, size: SZ }, paragraph: { spacing: { after: 160, line: 259 } } }, ...docxHeadingStyles(FONT, { before: 0, after: 160, line: 259 }) } },
    sections: [{
      properties: { titlePage: true, page: { margin: { top: 1417, bottom: 1417, left: 1417, right: 1417, header: 708, footer: 708 } } },
      footers: {
        default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: SZ })] })] }),
        first: new Footer({ children: [new Paragraph({ children: [] })] }),
      },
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
