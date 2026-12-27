import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

/**
 * Zakres głosowania: kto głosuje w głosowaniu ograniczonym do grup posiedzenia (komisji, organów).
 *
 * Zasady (rozdz. 2-3):
 * - pusty zakres = dotychczasowe działanie: uprawnieni to wszyscy z prawem głosu w posiedzeniu,
 * - zakres grup: uprawniony jest uczestnik z prawem głosu w posiedzeniu ORAZ z prawem głosu
 *   w co najmniej jednej z wybranych grup; wybór grup nigdy nie nadaje prawa głosu,
 * - przy kilku grupach (wspólne rozstrzygnięcie) osoba w kilku grupach liczona jest raz,
 * - osobne rozstrzygnięcia kilku komisji to osobne głosowania (każde z jedną grupą) w jednej partii.
 */

type Tx = Prisma.TransactionClient | typeof prisma;

function memberActiveAt(m: { validFrom: Date | null; validTo: Date | null }, at: Date): boolean {
  if (m.validFrom && m.validFrom.getTime() > at.getTime()) return false;
  if (m.validTo) {
    const end = new Date(m.validTo);
    end.setHours(23, 59, 59, 999);
    if (end.getTime() < at.getTime()) return false;
  }
  return true;
}

/**
 * Zapisuje przynależności uczestników posiedzenia do jego grup (z prawem głosu z członkostwa).
 * Istniejące wpisy zostają bez zmian (operator mógł zmienić prawo głosu w grupie).
 */
export async function syncParticipantUnits(tx: Tx, meetingId: string, orgUnitIds?: string[]) {
  const meeting = await tx.meeting.findUnique({
    where: { id: meetingId },
    select: { scheduledAt: true, orgUnits: { select: { orgUnitId: true } }, participants: { select: { id: true, userId: true } } },
  });
  if (!meeting) return 0;
  const ids = orgUnitIds ?? meeting.orgUnits.map((o) => o.orgUnitId);
  if (ids.length === 0) return 0;
  const byUser = new Map(meeting.participants.map((p) => [p.userId, p.id]));
  const members = await tx.orgUnitMember.findMany({ where: { orgUnitId: { in: ids } }, include: { user: { select: { active: true } } } });
  const data: { participantId: string; orgUnitId: string; hasVotingRight: boolean; functionName: string | null }[] = [];
  const seen = new Set<string>();
  for (const m of members) {
    const participantId = byUser.get(m.userId);
    if (!participantId || !m.user.active || !memberActiveAt(m, meeting.scheduledAt)) continue;
    const key = `${participantId}:${m.orgUnitId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    data.push({ participantId, orgUnitId: m.orgUnitId, hasVotingRight: m.defaultVotingRight, functionName: m.functionName?.trim() || null });
  }
  if (data.length === 0) return 0;
  const r = await tx.meetingParticipantUnit.createMany({ data, skipDuplicates: true });
  return r.count;
}

/**
 * Uzupełnia brakujące przynależności (posiedzenia przypisane do grup przed ich wprowadzeniem,
 * osoby dopisane do posiedzenia później). Nie zmienia istniejących wpisów.
 */
export async function ensureParticipantUnits(tx: Tx, meetingId: string) {
  await syncParticipantUnits(tx, meetingId);
}

export interface ScopeParticipant {
  id: string;
  userId: string;
  hasVotingRight: boolean;
  excludedFromMeeting: boolean;
  excludedFromVoteIds: string[];
  units?: { orgUnitId: string; hasVotingRight: boolean }[];
}

/** Grupy z zakresu, w których uczestnik ma prawo głosu; null = głosowanie bez zakresu grup. */
export function votingUnitsInScope(p: ScopeParticipant, scope: string[]): string[] | null {
  if (scope.length === 0) return null;
  return (p.units ?? []).filter((u) => u.hasVotingRight && scope.includes(u.orgUnitId)).map((u) => u.orgUnitId);
}

/** Czy uczestnik należy do zakresu głosowania (z prawem głosu lub bez) - trafia do migawki. */
export function inScope(p: ScopeParticipant, scope: string[]): boolean {
  if (scope.length === 0) return true;
  return (p.units ?? []).some((u) => scope.includes(u.orgUnitId));
}

/** Prawo głosu w tym głosowaniu przed wyłączeniami (prawo w posiedzeniu i w grupie z zakresu). */
export function hasRightInScope(p: ScopeParticipant, scope: string[]): boolean {
  if (!p.hasVotingRight || p.excludedFromMeeting) return false;
  const units = votingUnitsInScope(p, scope);
  return units === null || units.length > 0;
}

export type ScopeIssue = { level: "error" | "warning"; text: string };

/**
 * Kontrola głosowania przygotowanego do uruchomienia: lista uprawnionych i niezgodności.
 * Błąd blokuje otwarcie; ostrzeżenie wymaga uwagi operatora. Nie zmienia danych.
 */
export async function checkVoteScope(voteId: string) {
  const vote = await prisma.vote.findUnique({
    where: { id: voteId },
    select: { id: true, meetingId: true, status: true, orgUnitIds: true, scopeJoint: true, batchId: true, majorityBase: true, title: true },
  });
  if (!vote) return null;
  await ensureParticipantUnits(prisma, vote.meetingId);
  const [linked, participants, units] = await Promise.all([
    prisma.meetingOrgUnit.findMany({ where: { meetingId: vote.meetingId }, select: { orgUnitId: true } }),
    prisma.meetingParticipant.findMany({
      where: { meetingId: vote.meetingId },
      include: { attendance: true, units: { select: { orgUnitId: true, hasVotingRight: true } }, user: { select: { firstName: true, lastName: true } } },
    }),
    prisma.orgUnit.findMany({ where: { id: { in: vote.orgUnitIds } }, select: { id: true, name: true, shortName: true } }),
  ]);
  const scope = vote.orgUnitIds;
  const issues: ScopeIssue[] = [];
  const linkedIds = new Set(linked.map((l) => l.orgUnitId));
  for (const id of scope) {
    const u = units.find((x) => x.id === id);
    if (!u) issues.push({ level: "error", text: "Wybrana grupa nie istnieje." });
    else if (!linkedIds.has(id)) issues.push({ level: "error", text: `${u.name} nie jest przypisana do posiedzenia.` });
  }
  if (scope.length > 1 && !vote.scopeJoint)
    issues.push({ level: "error", text: "Kilka grup bez wspólnego rozstrzygnięcia: utwórz osobne głosowania komisji." });

  const eligible = participants.filter((p) => hasRightInScope(p, scope) && !p.excludedFromVoteIds.includes(vote.id));
  const excluded = participants.filter((p) => hasRightInScope(p, scope) && p.excludedFromVoteIds.includes(vote.id));
  const excludedOutside = participants.filter((p) => p.excludedFromVoteIds.includes(vote.id) && !hasRightInScope(p, scope));
  if (eligible.length === 0) issues.push({ level: "error", text: "Brak uprawnionych do głosowania." });
  // W partii komisji wyłączenie wpisuje się do wszystkich głosowań partii - osoba spoza danej komisji
  // nie jest tam niezgodnością.
  if (excludedOutside.length && !vote.batchId)
    issues.push({ level: "warning", text: `Wyłączenie dotyczy osób spoza uprawnionych: ${excludedOutside.map((p) => `${p.user.firstName} ${p.user.lastName}`).join(", ")}.` });
  if (scope.length > 0) {
    const noRight = participants.filter((p) => !p.hasVotingRight && (p.units ?? []).some((u) => u.hasVotingRight && scope.includes(u.orgUnitId)));
    if (noRight.length)
      issues.push({ level: "warning", text: `Prawo głosu w grupie, bez prawa głosu w posiedzeniu (nie głosują): ${noRight.map((p) => `${p.user.firstName} ${p.user.lastName}`).join(", ")}.` });
  }
  const present = eligible.filter((p) => p.attendance?.status === "PRESENT");
  return {
    voteId: vote.id,
    scopeLabel: scopeLabelOf(scope, units),
    eligible: eligible
      .map((p) => ({ userId: p.userId, name: `${p.user.lastName} ${p.user.firstName}`, present: p.attendance?.status === "PRESENT" }))
      .sort((a, b) => a.name.localeCompare(b.name, "pl")),
    excludedCount: excluded.length,
    presentCount: present.length,
    issues,
    canOpen: !issues.some((i) => i.level === "error"),
  };
}

/** Nazwa zakresu: „Komisja Budżetu” albo „Komisja Budżetu i Komisja Rewizyjna”. */
export function scopeLabelOf(scope: string[], units: { id: string; name: string }[]): string | null {
  if (scope.length === 0) return null;
  const names = scope.map((id) => units.find((u) => u.id === id)?.name).filter((x): x is string => !!x);
  if (names.length === 0) return null;
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} i ${names[names.length - 1]}`;
}
