import crypto from "crypto";
import path from "path";
import { readFile } from "fs/promises";
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/booth";
import { ATTACHMENTS_DIR, saveAttachmentFile, sniffAttachment } from "@/lib/attachments";
import { buildProtocolData, type ProtocolDataT } from "@/lib/protocolData";
import { meetingAttendance } from "@/lib/attendanceReport";
import { meetingAttendancePdf } from "@/lib/attendanceExport";
import { buildVotesReport } from "@/lib/votesReport";
import { votesReportPdf } from "@/lib/votesReportRender";
import { DECISION_LABEL, opinionView } from "@/lib/registers";
import { renderPdf } from "@/lib/serverPdf";

/**
 * Protokół z posiedzenia (rozdz. 17): projekt, załączniki z automatyczną numeracją, walidacja
 * i zatwierdzenie z utrwaleniem treści, kolejności, numerów, tytułów i kopii plików.
 */

export const REF_RE = /\[\[zal:([a-z0-9]+)\]\]/g;
export const refToken = (id: string) => `[[zal:${id}]]`;

export interface Section { discussion?: string; findings?: string }
export interface ProtocolTexts { intro: string | null; closing: string | null; recorder: string | null; chair: string | null; sections: Record<string, Section> }
export interface AttachmentMeta {
  id: string; number: number; title: string; kind: string; source: string | null; sourceId: string | null;
  agendaItemIds: string[]; confidential: boolean; fileName: string | null; mimeType: string | null;
}
export interface ProtocolModel {
  data: ProtocolDataT;
  texts: ProtocolTexts;
  attachments: AttachmentMeta[];
  version: { number: number; approvedAt: string } | null;
}
/** Plik załącznika gotowy do eksportu. */
export interface ResolvedFile { id: string; buffer: Buffer; mimeType: string; fileName: string }

export const GENERATED_LABEL: Record<string, string> = {
  ATTENDANCE: "Lista obecności", VOTES_REPORT: "Raport z głosowań", OPINION: "Opinia komisji", RESOLUTION: "Uchwała",
};

const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const stripExt = (n: string) => n.replace(/\.[a-z0-9]{2,5}$/i, "");

export async function ensureProtocol(meetingId: string) {
  return prisma.meetingProtocol.upsert({ where: { meetingId }, update: {}, create: { meetingId }, include: { attachments: { orderBy: { order: "asc" } }, versions: { orderBy: { version: "desc" } } } });
}

export function textsOf(p: { intro: string | null; closing: string | null; recorder: string | null; chair: string | null; sections: unknown }): ProtocolTexts {
  const sections = p.sections && typeof p.sections === "object" && !Array.isArray(p.sections) ? (p.sections as Record<string, Section>) : {};
  return { intro: p.intro, closing: p.closing, recorder: p.recorder, chair: p.chair, sections };
}

export function metaOf(list: { id: string; title: string; kind: string; source: string | null; sourceId: string | null; agendaItemIds: string[]; confidential: boolean; fileName: string | null; mimeType: string | null }[]): AttachmentMeta[] {
  return list.map((a, i) => ({ id: a.id, number: i + 1, title: a.title, kind: a.kind, source: a.source, sourceId: a.sourceId, agendaItemIds: a.agendaItemIds, confidential: a.confidential, fileName: a.fileName, mimeType: a.mimeType }));
}

/** Model bieżącego projektu (dane z zapisów posiedzenia + redakcja + spis). */
export async function draftModel(meetingId: string): Promise<ProtocolModel | null> {
  const data = await buildProtocolData(meetingId);
  if (!data) return null;
  const p = await ensureProtocol(meetingId);
  return { data, texts: textsOf(p), attachments: metaOf(p.attachments), version: null };
}

// ─── Kandydaci na załączniki ───────────────────────────────────────────

export async function attachmentCandidates(meetingId: string) {
  const [items, materials, opinions, resolutions] = await Promise.all([
    prisma.agendaItem.findMany({ where: { meetingId }, select: { id: true, resolutionDraftId: true } }),
    prisma.attachment.findMany({ where: { meetingId }, orderBy: { createdAt: "asc" }, select: { id: true, fileName: true, agendaItemId: true, visibleToPublic: true } }),
    prisma.committeeOpinion.findMany({
      where: { supersededAt: null, supersededById: null, OR: [{ targetAgendaItem: { meetingId } }, { voteId: { in: (await prisma.vote.findMany({ where: { meetingId }, select: { id: true } })).map((v) => v.id) } }] },
      include: { orgUnit: { select: { name: true } }, draft: { select: { number: true } } }, orderBy: { createdAt: "asc" },
    }),
    prisma.resolution.findMany({ where: { meetingId }, orderBy: { seq: "asc" }, select: { id: true, number: true, title: true, files: { select: { id: true, role: true } } } }),
  ]);
  const draftIds = items.map((i) => i.resolutionDraftId).filter((x): x is string => !!x);
  const registerFiles = await prisma.registerFile.findMany({
    where: { OR: [{ draftId: { in: draftIds } }, { resolutionId: { in: resolutions.map((r) => r.id) } }] },
    orderBy: { createdAt: "asc" }, select: { id: true, fileName: true, role: true, draft: { select: { number: true } }, resolution: { select: { number: true } } },
  });
  return {
    opinions: opinions.map((o) => ({ id: o.id, label: `Opinia: ${o.orgUnit.name} (projekt nr ${o.draft.number})`, title: `Opinia ${o.orgUnit.name} do projektu uchwały nr ${o.draft.number}` })),
    resolutions: resolutions.map((r) => ({ id: r.id, label: `Uchwała nr ${r.number}`, title: `Uchwała nr ${r.number} ${r.title}`, hasDocument: r.files.some((f) => f.role === "SIGNED" || f.role === "FINAL") })),
    materials: [
      ...materials.map((m) => ({ id: `A:${m.id}`, label: m.fileName, title: stripExt(m.fileName), nonPublic: !m.visibleToPublic })),
      ...registerFiles.map((f) => ({ id: `R:${f.id}`, label: `${f.draft ? `Projekt nr ${f.draft.number}` : `Uchwała nr ${f.resolution?.number}`}: ${f.fileName}`, title: stripExt(f.fileName), nonPublic: false })),
    ],
  };
}

/** Dodanie wskazanego materiału: utrwalamy nazwę pliku na dysku i skrót treści (wskazana wersja). */
export async function materialRef(ref: string) {
  const [t, id] = ref.split(":");
  const f = t === "A"
    ? await prisma.attachment.findUnique({ where: { id }, select: { fileName: true, storedName: true, mimeType: true, sizeBytes: true } })
    : t === "R" ? await prisma.registerFile.findUnique({ where: { id }, select: { fileName: true, storedName: true, mimeType: true, sizeBytes: true } }) : null;
  if (!f) throw new HttpError(404, "Nie znaleziono materiału.");
  const buf = await readFile(path.join(ATTACHMENTS_DIR, path.basename(f.storedName))).catch(() => null);
  if (!buf) throw new HttpError(409, "Plik materiału jest niedostępny.");
  return { source: t === "A" ? "ATTACHMENT" : "REGISTER_FILE", sourceId: id, fileName: f.fileName, storedName: f.storedName, mimeType: f.mimeType, sizeBytes: f.sizeBytes, sha256: sha(buf), title: stripExt(f.fileName) };
}

// ─── Pliki załączników ────────────────────────────────────────────────

const pdfName = (title: string) => `${title.replace(/[\\/:*?"<>|]/g, "-").slice(0, 120)}.pdf`;

async function opinionPdf(opinionId: string, org: string): Promise<Buffer | null> {
  const o = await prisma.committeeOpinion.findUnique({ where: { id: opinionId }, include: { draft: { select: { number: true, title: true } } } });
  if (!o) return null;
  const v = await opinionView(prisma, o);
  const counts = v.yes != null || v.no != null ? `Za ${v.yes ?? 0}, przeciw ${v.no ?? 0}, wstrzymało się ${v.abstain ?? 0}.` : null;
  return renderPdf({
    pageMargins: [56, 60, 50, 56],
    content: [
      { text: org, fontSize: 10 },
      { text: `Opinia: ${v.organ}`, bold: true, fontSize: 16, margin: [0, 4, 0, 2] },
      { text: `do projektu uchwały nr ${o.draft.number} ${o.draft.title}`, fontSize: 11, margin: [0, 0, 0, 12] },
      { text: [{ text: "Rozstrzygnięcie: ", bold: true }, v.decision ? DECISION_LABEL[v.decision] ?? v.decision : "bez rozstrzygnięcia"] },
      ...(counts ? [{ text: counts, margin: [0, 2, 0, 0] }] : []),
      { text: `Data: ${new Date(v.date).toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw" })}`, margin: [0, 2, 0, 0] },
      ...(v.vote ? [{ text: `Głosowanie nr ${v.vote.number}, ${v.vote.meetingName}`, margin: [0, 2, 0, 0] }] : []),
      ...(v.content ? [{ text: v.content, margin: [0, 10, 0, 0] }] : []),
    ],
  });
}

/** Plik załącznika z bieżących danych (projekt). Błąd opisuje, czego brakuje. */
export async function resolveFile(meetingId: string, a: { id: string; title: string; kind: string; source: string | null; sourceId: string | null; storedName: string | null; mimeType: string | null; fileName: string | null; sha256: string | null }, org: string): Promise<ResolvedFile | { error: string }> {
  if (a.kind === "GENERATED") {
    if (a.source === "ATTENDANCE") {
      const r = await meetingAttendance(meetingId);
      if (!r) return { error: "Brak danych obecności." };
      return { id: a.id, buffer: await meetingAttendancePdf(r, org, false), mimeType: "application/pdf", fileName: pdfName(a.title) };
    }
    if (a.source === "VOTES_REPORT") {
      const r = await buildVotesReport(meetingId, { participation: true });
      if (!r) return { error: "Brak danych głosowań." };
      return { id: a.id, buffer: await votesReportPdf(r), mimeType: "application/pdf", fileName: pdfName(a.title) };
    }
    if (a.source === "OPINION" && a.sourceId) {
      const b = await opinionPdf(a.sourceId, org);
      return b ? { id: a.id, buffer: b, mimeType: "application/pdf", fileName: pdfName(a.title) } : { error: "Opinia została usunięta." };
    }
    if (a.source === "RESOLUTION" && a.sourceId) {
      const files = await prisma.registerFile.findMany({ where: { resolutionId: a.sourceId, role: { in: ["SIGNED", "FINAL"] } }, orderBy: { createdAt: "desc" } });
      const f = files.find((x) => x.role === "SIGNED") ?? files[0];
      if (!f) return { error: "Uchwała nie ma dokumentu." };
      const buf = await readFile(path.join(ATTACHMENTS_DIR, path.basename(f.storedName))).catch(() => null);
      return buf ? { id: a.id, buffer: buf, mimeType: f.mimeType, fileName: f.fileName } : { error: "Plik uchwały jest niedostępny." };
    }
    return { error: "Nieznany dokument." };
  }
  if (!a.storedName) return { error: "Brak pliku." };
  const buf = await readFile(path.join(ATTACHMENTS_DIR, path.basename(a.storedName))).catch(() => null);
  if (!buf) return { error: "Plik jest niedostępny." };
  if (a.sha256 && sha(buf) !== a.sha256) return { error: "Plik różni się od wskazanej wersji." };
  return { id: a.id, buffer: buf, mimeType: a.mimeType ?? sniffAttachment(buf) ?? "application/octet-stream", fileName: a.fileName ?? "plik" };
}

// ─── Walidacja ───────────────────────────────────────────────────────

export interface Problem { level: "error" | "warning"; text: string }

export function danglingRefs(texts: ProtocolTexts, ids: Set<string>, labelOf: (key: string) => string): Problem[] {
  const out: Problem[] = [];
  const check = (t: string | null | undefined, where: string) => {
    for (const m of (t ?? "").matchAll(REF_RE)) if (!ids.has(m[1])) out.push({ level: "error", text: `${where}: odwołanie do usuniętego załącznika.` });
  };
  check(texts.intro, "Część wstępna");
  check(texts.closing, "Zakończenie");
  for (const [k, s] of Object.entries(texts.sections)) { check(s.discussion, labelOf(k)); check(s.findings, labelOf(k)); }
  return out;
}

export async function validateDraft(meetingId: string): Promise<Problem[]> {
  const p = await ensureProtocol(meetingId);
  const data = await buildProtocolData(meetingId);
  if (!data) throw new HttpError(404, "Nie znaleziono posiedzenia.");
  const settings = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { organizationName: true } });
  const label = (k: string) => {
    if (k === "adhoc") return "Poza porządkiem obrad";
    const pt = data.points.find((x) => x.id === k);
    return pt ? (pt.unnumbered ? pt.title : `Pkt ${pt.number}`) : "Usunięty punkt";
  };
  const problems = danglingRefs(textsOf(p), new Set(p.attachments.map((a) => a.id)), label);
  for (const [i, a] of p.attachments.entries()) {
    const r = await resolveFile(meetingId, a, settings?.organizationName ?? "");
    if ("error" in r) problems.push({ level: "error", text: `Załącznik nr ${i + 1} (${a.title}): ${r.error}` });
    if (!a.title.trim()) problems.push({ level: "error", text: `Załącznik nr ${i + 1}: brak tytułu.` });
    if (a.source === "ATTACHMENT" && a.sourceId && !a.confidential) {
      const m = await prisma.attachment.findUnique({ where: { id: a.sourceId }, select: { visibleToPublic: true } });
      if (m && !m.visibleToPublic) problems.push({ level: "warning", text: `Załącznik nr ${i + 1} (${a.title}): materiał niepubliczny nie jest oznaczony jako chroniony.` });
    }
  }
  return problems;
}

// ─── Zatwierdzenie ───────────────────────────────────────────────────

export interface FrozenFile { id: string; storedName: string; mimeType: string; fileName: string; sha256: string }
export interface Snapshot { model: ProtocolModel; files: FrozenFile[] }

export async function approveProtocol(meetingId: string, userId: string | null) {
  const problems = await validateDraft(meetingId);
  if (problems.some((x) => x.level === "error")) return { problems };
  const model = await draftModel(meetingId);
  if (!model) throw new HttpError(404, "Nie znaleziono posiedzenia.");
  const p = await ensureProtocol(meetingId);
  const settings = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { organizationName: true } });
  // Kopie plików: późniejsze zmiany materiałów źródłowych nie zmieniają zatwierdzonego zestawu.
  const files: FrozenFile[] = [];
  for (const a of p.attachments) {
    const r = await resolveFile(meetingId, a, settings?.organizationName ?? "");
    if ("error" in r) return { problems: [{ level: "error" as const, text: `${a.title}: ${r.error}` }] };
    const { storedName } = await saveAttachmentFile(r.buffer, r.mimeType);
    files.push({ id: a.id, storedName, mimeType: r.mimeType, fileName: r.fileName, sha256: sha(r.buffer) });
  }
  const version = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`protocol:${p.id}`}))`;
    const last = await tx.protocolVersion.findFirst({ where: { protocolId: p.id }, orderBy: { version: "desc" }, select: { version: true } });
    const n = (last?.version ?? 0) + 1;
    const approvedAt = new Date();
    const snap: Snapshot = { model: { ...model, version: { number: n, approvedAt: approvedAt.toISOString() } }, files };
    return tx.protocolVersion.create({ data: { protocolId: p.id, version: n, snapshot: snap as unknown as object, approvedAt, approvedById: userId } });
  });
  return { problems, version };
}

export function snapshotOf(v: { snapshot: unknown }): Snapshot {
  return v.snapshot as Snapshot;
}

export async function frozenFiles(s: Snapshot): Promise<ResolvedFile[]> {
  const out: ResolvedFile[] = [];
  for (const f of s.files) {
    const buf = await readFile(path.join(ATTACHMENTS_DIR, path.basename(f.storedName))).catch(() => null);
    if (buf) out.push({ id: f.id, buffer: buf, mimeType: f.mimeType, fileName: f.fileName });
  }
  return out;
}
