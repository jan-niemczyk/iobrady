import fs from "fs/promises";
import path from "path";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ATTACHMENTS_DIR, saveAttachmentFile } from "@/lib/attachments";
import { computeAgendaNumbers } from "@/lib/agendaNumbering";

/**
 * Kopiowanie przebiegu posiedzenia (rozdz. 6 i 7): szablon -> posiedzenie, posiedzenie -> szablon,
 * posiedzenie -> posiedzenie, wybrane punkty -> jedno lub kilka posiedzeń.
 *
 * Kopiowane są wyłącznie elementy przygotowania: treść punktów, materiały, ustawienia i projekty
 * głosowań (jako przygotowane READY, bez wyników, kart, rosteru i numeru). Nigdy: obecność, głosy, czasy,
 * stany punktów, listy mówców, notatki uczestników, wersje projektów utrwalone w głosowaniach.
 */

export type CopyParts = { content: boolean; materials: boolean; settings: boolean; votes: boolean };

export interface BlueprintVote {
  title: string;
  description: string | null;
  type: "STANDARD" | "LIST" | "QUORUM" | "PACKAGE";
  visibility: "OPEN" | "SECRET";
  majorityKind: "SIMPLE" | "ABSOLUTE" | "QUALIFIED_TWO_THIRDS" | "QUALIFIED_THREE_FIFTHS";
  majorityBase: "OF_VOTERS" | "OF_PRESENT" | "OF_FULL_BODY";
  minSelections: number | null;
  maxSelections: number | null;
  pinRequired: boolean;
  requireAllPositions: boolean;
  firstVoteFinal: boolean | null;
  boothMode: boolean;
  pollMode?: boolean;
  weighted?: boolean;
  quorumByWeight?: boolean;
  majorityByWeight?: boolean;
  splitVoting?: boolean;
  exclusionsReduceBase: boolean;
  orgUnitIds: string[];
  scopeJoint: boolean;
  options: { label: string; positionNumber: string | null; description: string | null }[];
}

export interface BlueprintItem {
  title: string;
  description: string | null;
  presenter: string | null;
  proposer: string | null;
  committee: string | null;
  isSubItem: boolean;
  unnumbered: boolean;
  hiddenFromDisplay: boolean;
  speechLimitSec: number | null;
  discussionProfileId?: string | null;
  /** Numer kolejny pierwszego punktu grupy dyskusji łącznej w obrębie kopiowanych punktów. */
  jointWith: number | null;
  resolutionDraftId: string | null;
  votes: BlueprintVote[];
  /** Tylko przy kopiowaniu z posiedzenia: id materiałów źródłowych. Szablon nie przechowuje plików. */
  attachmentIds?: string[];
}

/** Ustawienia posiedzenia przenoszone z szablonem lub kopią. */
const SETTING_KEYS = [
  "attendanceMode", "attendanceSelfCheckEnabled", "allowFormalMotionsAnytime",
  "speakerDefaultRegular", "speakerDefaultAdVocem", "speakerDefaultFormalMotion",
  "speechLimitEnabled", "formalMotionLimitEnabled", "autoCloseVotes",
  "discussionClockEnabled", "discussionClockMode", "discussionClockScope", "discussionBudgetSec",
  "quorumRule", "quorumValue", "discussionProfileId",
  "displayMessageOnOverlay", "displayMessageObsStyle", "displayShowCastCount", "displayShowByName",
  "displaySummaryAfterClose", "displayShowIndividualVotes", "displayCandidateSort",
  "displayRoomPlan", "displayPlanTiles", "displayPlanScale", "displayPlanDot", "displayPlanNumbers", "displayPlanTables",
] as const;
export type MeetingSettings = Partial<Record<(typeof SETTING_KEYS)[number], unknown>>;

export function settingsOf(m: Record<string, unknown>): MeetingSettings {
  const out: MeetingSettings = {};
  for (const k of SETTING_KEYS) if (k in m) out[k] = m[k];
  return out;
}
/** Tylko znane klucze (dane z JSON szablonu). */
export function cleanSettings(s: unknown): MeetingSettings {
  return s && typeof s === "object" ? settingsOf(s as Record<string, unknown>) : {};
}

/** Punkty posiedzenia jako przepis do skopiowania (opcjonalnie tylko wybrane, w kolejności porządku). */
export async function blueprintOf(meetingId: string, opts: { itemIds?: string[]; withMaterials?: boolean } = {}): Promise<BlueprintItem[]> {
  const items = await prisma.agendaItem.findMany({
    where: { meetingId, ...(opts.itemIds ? { id: { in: opts.itemIds } } : {}) },
    orderBy: { order: "asc" },
    include: {
      votes: { where: { status: { not: "CANCELLED" } }, orderBy: { createdAt: "asc" }, include: { options: { orderBy: { order: "asc" } } } },
      attachments: { where: { resolutionDraftVersionId: null }, select: { id: true }, orderBy: { createdAt: "asc" } },
    },
  });
  const pos = new Map(items.map((it, i) => [it.id, i]));
  return items.map((it) => ({
    title: it.title, description: it.description, presenter: it.presenter, proposer: it.proposer, committee: it.committee,
    isSubItem: it.isSubItem, unnumbered: it.unnumbered, hiddenFromDisplay: it.hiddenFromDisplay, speechLimitSec: it.speechLimitSec, discussionProfileId: it.discussionProfileId,
    jointWith: it.discussionLeadId && pos.has(it.discussionLeadId) && it.discussionLeadId !== it.id ? pos.get(it.discussionLeadId)! : it.discussionLeadId === it.id ? pos.get(it.id)! : null,
    resolutionDraftId: it.resolutionDraftId,
    votes: it.votes.filter((v) => !v.adHoc).map((v) => ({
      title: v.title, description: v.description, type: v.type, visibility: v.visibility,
      majorityKind: v.majorityKind, majorityBase: v.majorityBase, minSelections: v.minSelections, maxSelections: v.maxSelections,
      pinRequired: v.pinRequired, requireAllPositions: v.requireAllPositions, firstVoteFinal: v.firstVoteFinal, boothMode: v.boothMode, pollMode: v.pollMode,
      weighted: v.weighted, quorumByWeight: v.quorumByWeight, majorityByWeight: v.majorityByWeight, splitVoting: v.splitVoting,
      exclusionsReduceBase: v.exclusionsReduceBase, orgUnitIds: v.orgUnitIds, scopeJoint: v.scopeJoint,
      options: v.options.map((o) => ({ label: o.label, positionNumber: o.positionNumber, description: o.description })),
    })),
    ...(opts.withMaterials ? { attachmentIds: it.attachments.map((a) => a.id) } : {}),
  }));
}

/** Odczyt przepisu z JSON szablonu (odporny na stare lub niepełne dane). */
export function cleanBlueprint(x: unknown): BlueprintItem[] {
  if (!Array.isArray(x)) return [];
  const str = (v: unknown, max = 2000) => (typeof v === "string" && v.trim() ? v.slice(0, max) : null);
  return x.filter((i) => i && typeof i === "object" && typeof (i as { title?: unknown }).title === "string").slice(0, 500).map((raw) => {
    const i = raw as Record<string, unknown>;
    return {
      title: String(i.title).slice(0, 1000), description: str(i.description, 20000), presenter: str(i.presenter, 300), proposer: str(i.proposer, 300), committee: str(i.committee, 300),
      isSubItem: !!i.isSubItem, unnumbered: !!i.unnumbered, hiddenFromDisplay: !!i.hiddenFromDisplay,
      speechLimitSec: typeof i.speechLimitSec === "number" && i.speechLimitSec > 0 ? Math.round(i.speechLimitSec) : null,
      discussionProfileId: str(i.discussionProfileId, 64),
      jointWith: typeof i.jointWith === "number" ? i.jointWith : null,
      resolutionDraftId: null,
      votes: Array.isArray(i.votes) ? (i.votes as BlueprintVote[]).filter((v) => v && typeof v.title === "string").slice(0, 50) : [],
    };
  });
}

/**
 * Dopisuje punkty na koniec porządku (albo na wskazaną pozycję) posiedzenia docelowego.
 * Zwraca liczbę punktów i głosowań. Pliki materiałów są kopiowane fizycznie (usunięcie w jednym
 * posiedzeniu nie narusza drugiego).
 */
export async function applyBlueprint(
  tx: Prisma.TransactionClient, meetingId: string, items: BlueprintItem[], parts: CopyParts, opts: { userId?: string | null; insertAt?: number } = {},
): Promise<{ items: number; votes: number; materials: number }> {
  if (!parts.content || !items.length) return { items: 0, votes: 0, materials: 0 };
  const meeting = await tx.meeting.findUnique({ where: { id: meetingId }, select: { orgUnits: { select: { orgUnitId: true } } } });
  if (!meeting) throw new Error("Nie znaleziono posiedzenia.");
  const units = new Set(meeting.orgUnits.map((u) => u.orgUnitId));
  const existing = await tx.agendaItem.findMany({ where: { meetingId }, orderBy: { order: "asc" }, select: { id: true, order: true } });
  // Wstawienie w środek: przesuwamy dalsze punkty (dwa kroki, by nie naruszyć unikalności order).
  const at = opts.insertAt != null ? Math.max(0, Math.min(opts.insertAt, existing.length)) : existing.length;
  const tail = existing.slice(at);
  const base = 100000 + existing.length + items.length;
  for (let i = 0; i < tail.length; i++) await tx.agendaItem.update({ where: { id: tail[i].id }, data: { order: base + i } });
  const startOrder = (existing[at - 1]?.order ?? 0) + 1;

  const created: string[] = [];
  let votes = 0, materials = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const profileOk = it.discussionProfileId ? !!(await tx.discussionProfile.findUnique({ where: { id: it.discussionProfileId }, select: { id: true } })) : false;
    const draftOk = it.resolutionDraftId ? !!(await tx.resolutionDraft.findUnique({ where: { id: it.resolutionDraftId }, select: { id: true } })) : false;
    const row = await tx.agendaItem.create({
      data: {
        meetingId, order: startOrder + i, number: it.unnumbered ? "" : "0", title: it.title, description: it.description,
        presenter: it.presenter, proposer: it.proposer, committee: it.committee, isSubItem: it.isSubItem, unnumbered: it.unnumbered,
        hiddenFromDisplay: it.hiddenFromDisplay, speechLimitSec: it.speechLimitSec, resolutionDraftId: draftOk ? it.resolutionDraftId : null,
        discussionProfileId: profileOk ? it.discussionProfileId : null,
        status: "PENDING",
      },
    });
    created.push(row.id);
    if (parts.votes) {
      for (const v of it.votes) {
        // Grupy spoza posiedzenia docelowego są pomijane; zmiana zakresu wychodzi przy sprawdzeniu przed otwarciem.
        const orgUnitIds = (v.orgUnitIds ?? []).filter((u) => units.has(u));
        await tx.vote.create({
          data: {
            meetingId, agendaItemId: row.id, title: v.title, description: v.description, type: v.type, visibility: v.visibility,
            majorityKind: v.majorityKind, majorityBase: v.majorityBase, minSelections: v.minSelections, maxSelections: v.maxSelections,
            pinRequired: v.pinRequired, requireAllPositions: v.requireAllPositions, firstVoteFinal: v.firstVoteFinal,
            boothMode: v.boothMode && v.visibility === "SECRET", exclusionsReduceBase: v.exclusionsReduceBase,
            pollMode: v.type === "LIST" && v.pollMode === true,
            weighted: v.type === "STANDARD" && v.weighted === true, quorumByWeight: v.quorumByWeight ?? true, majorityByWeight: v.majorityByWeight ?? true,
            splitVoting: v.type === "STANDARD" && v.weighted === true && v.splitVoting === true,
            orgUnitIds, scopeJoint: v.scopeJoint && orgUnitIds.length > 1, status: "READY",
            options: { create: (v.options ?? []).map((o, k) => ({ order: k, label: o.label, positionNumber: o.positionNumber, description: o.description })) },
          },
        });
        votes++;
      }
    }
    if (parts.materials && it.attachmentIds?.length) {
      const src = await tx.attachment.findMany({ where: { id: { in: it.attachmentIds } }, orderBy: { createdAt: "asc" } });
      for (const a of src) {
        const buf = await fs.readFile(path.join(ATTACHMENTS_DIR, a.storedName)).catch(() => null);
        if (!buf) continue;
        const saved = await saveAttachmentFile(buf, a.mimeType);
        await tx.attachment.create({
          data: { meetingId, agendaItemId: row.id, fileName: a.fileName, storedName: saved.storedName, mimeType: a.mimeType, sizeBytes: a.sizeBytes,
            visibleToParticipants: a.visibleToParticipants, visibleToPublic: a.visibleToPublic, uploadedByUserId: opts.userId ?? null },
        });
        materials++;
      }
    }
  }
  // Dyskusja łączna w obrębie kopiowanych punktów.
  for (let i = 0; i < items.length; i++) {
    const j = items[i].jointWith;
    if (j != null && created[j]) await tx.agendaItem.update({ where: { id: created[i] }, data: { discussionLeadId: created[j] } });
  }
  for (let i = 0; i < tail.length; i++) await tx.agendaItem.update({ where: { id: tail[i].id }, data: { order: startOrder + items.length + i } });

  const all = await tx.agendaItem.findMany({ where: { meetingId }, orderBy: { order: "asc" }, select: { id: true, number: true, isSubItem: true, unnumbered: true } });
  for (const u of computeAgendaNumbers(all)) await tx.agendaItem.update({ where: { id: u.id }, data: { number: u.number } });
  return { items: items.length, votes, materials };
}

/** Ustawienia przepisu na posiedzenie docelowe. */
export async function applySettings(tx: Prisma.TransactionClient, meetingId: string, s: MeetingSettings) {
  const data = cleanSettings(s);
  // Profil dyskusji z szablonu mógł zostać usunięty.
  if (typeof data.discussionProfileId === "string" && !(await tx.discussionProfile.findUnique({ where: { id: data.discussionProfileId }, select: { id: true } }))) delete data.discussionProfileId;
  if (Object.keys(data).length) await tx.meeting.update({ where: { id: meetingId }, data: data as Prisma.MeetingUpdateInput });
}

/** Posiedzenia do wyboru jako źródło kopii (najnowsze). */
export async function copySources() {
  const [templates, meetings] = await Promise.all([
    prisma.proceedingTemplate.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, agenda: true, orgUnitIds: true } }),
    prisma.meeting.findMany({ where: { isRehearsal: false }, orderBy: { scheduledAt: "desc" }, take: 60, select: { id: true, number: true, name: true, scheduledAt: true, _count: { select: { agenda: true } } } }),
  ]);
  return {
    templates: templates.map((t) => ({ id: t.id, name: t.name, items: Array.isArray(t.agenda) ? t.agenda.length : 0 })),
    meetings: meetings.map((m) => ({ id: m.id, label: `${m.number} - ${m.name}`, date: m.scheduledAt.toISOString(), items: m._count.agenda })),
  };
}
