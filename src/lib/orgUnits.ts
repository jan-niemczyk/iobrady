import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { syncParticipantUnits } from "@/lib/voteScope";

/** Grupy organizacyjne (organy, komisje, zespoły) - wspólne funkcje serwera. */

type Tx = Prisma.TransactionClient | typeof prisma;

/** Czy członkostwo obejmuje dzień `at` (puste granice okresu - bez ograniczenia z tej strony). */
function memberActiveAt(m: { validFrom: Date | null; validTo: Date | null }, at: Date): boolean {
  if (m.validFrom && m.validFrom.getTime() > at.getTime()) return false;
  if (m.validTo && endOfDay(m.validTo).getTime() < at.getTime()) return false;
  return true;
}

function endOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}

/**
 * Wczytuje skład grup do posiedzenia i zapisuje powiązanie posiedzenie-grupa.
 * - osoba należąca do kilku grup trafia do posiedzenia raz (deduplikacja po userId),
 * - prawo głosu nowej osoby: z jej członkostwa (domyślne prawo głosu); przy kilku grupach -
 *   prawo głosu, jeśli ma je domyślnie w którejkolwiek z nich,
 * - osoby już przypisane do posiedzenia zostają bez zmian (nie nadpisujemy ustalonych praw,
 *   gość nie dostaje prawa głosu przez połączenie składów),
 * - uwzględniane są wyłącznie członkostwa obejmujące termin posiedzenia.
 */
export async function applyOrgUnitsToMeeting(tx: Tx, meetingId: string, orgUnitIds: string[], at: Date) {
  const unique = [...new Set(orgUnitIds)];
  if (unique.length === 0) return { added: 0, skipped: 0, linked: 0 };
  const units = await tx.orgUnit.findMany({ where: { id: { in: unique } }, include: { members: { include: { user: { select: { active: true } } } } } });
  const existing = new Set((await tx.meetingParticipant.findMany({ where: { meetingId }, select: { userId: true } })).map((p) => p.userId));

  const voting = new Map<string, boolean>();
  for (const u of units) {
    for (const m of u.members) {
      if (!m.user.active || !memberActiveAt(m, at)) continue;
      voting.set(m.userId, (voting.get(m.userId) ?? false) || m.defaultVotingRight);
    }
  }
  const toAdd = [...voting.entries()].filter(([userId]) => !existing.has(userId));
  if (toAdd.length) {
    await tx.meetingParticipant.createMany({
      data: toAdd.map(([userId, hasVotingRight]) => ({ meetingId, userId, hasVotingRight })),
      skipDuplicates: true,
    });
  }
  let linked = 0;
  for (const u of units) {
    const r = await tx.meetingOrgUnit.createMany({ data: [{ meetingId, orgUnitId: u.id }], skipDuplicates: true });
    linked += r.count;
  }
  // Rozdz. 4: zastępcy miejsc z członkostw (bez nadpisywania przypisań ustalonych w posiedzeniu).
  const inMeeting = new Set([...existing, ...toAdd.map(([u]) => u)]);
  const taken = new Set((await tx.meetingParticipant.findMany({ where: { meetingId, deputyForUserId: { not: null } }, select: { userId: true, deputyForUserId: true } }))
    .flatMap((p) => [p.userId, p.deputyForUserId as string]));
  for (const u of units) {
    for (const m of u.members) {
      const target = m.deputyForUserId;
      if (!target || !m.user.active || !memberActiveAt(m, at) || !inMeeting.has(m.userId) || !inMeeting.has(target)) continue;
      if (taken.has(m.userId) || taken.has(target)) continue;
      await tx.meetingParticipant.updateMany({ where: { meetingId, userId: m.userId, deputyForUserId: null, isInvitedGuest: false }, data: { deputyForUserId: target } });
      taken.add(m.userId); taken.add(target);
    }
  }
  // Reprezentowany podmiot miejsca z członkostwa (bez nadpisania ustalonego w posiedzeniu).
  for (const u of units) for (const m of u.members) {
    if (!m.representedEntity || !inMeeting.has(m.userId) || !memberActiveAt(m, at)) continue;
    await tx.meetingParticipant.updateMany({ where: { meetingId, userId: m.userId, representedEntity: null }, data: { representedEntity: m.representedEntity } });
  }
  // Rozdz. 24: waga głosu z członkostwa (największa przy kilku grupach); waga ustalona w posiedzeniu
  // (inna niż domyślna 1) zostaje bez zmian.
  const weights = new Map<string, number>();
  for (const u of units) for (const m of u.members) {
    if (m.voteWeight === 1 || !inMeeting.has(m.userId) || !memberActiveAt(m, at)) continue;
    weights.set(m.userId, Math.max(weights.get(m.userId) ?? 1, m.voteWeight));
  }
  for (const [userId, voteWeight] of weights) {
    await tx.meetingParticipant.updateMany({ where: { meetingId, userId, voteWeight: 1 }, data: { voteWeight } });
  }
  // Przynależność i prawo głosu w każdej grupie (także osób, które już były w posiedzeniu).
  await syncParticipantUnits(tx, meetingId, units.map((u) => u.id));
  return { added: toAdd.length, skipped: voting.size - toAdd.length, linked };
}

/**
 * Różnice między bieżącym składem grup a składem posiedzenia (świadoma aktualizacja przyszłych
 * posiedzeń). Nie zmienia danych.
 */
export async function orgUnitDiff(meetingId: string) {
  const meeting = await prisma.meeting.findUnique({
    where: { id: meetingId },
    select: {
      scheduledAt: true, status: true,
      orgUnits: { select: { orgUnit: { select: { id: true, name: true, members: { include: { user: { select: { id: true, firstName: true, lastName: true, active: true } } } } } } } },
      participants: { select: { id: true, userId: true, hasVotingRight: true, isInvitedGuest: true, proxySeatUserId: true, user: { select: { firstName: true, lastName: true } } } },
    },
  });
  if (!meeting) return null;
  const inGroups = new Map<string, { userId: string; name: string; units: string[]; votingRight: boolean }>();
  for (const { orgUnit } of meeting.orgUnits) {
    for (const m of orgUnit.members) {
      if (!m.user.active || !memberActiveAt(m, meeting.scheduledAt)) continue;
      const cur = inGroups.get(m.userId) ?? { userId: m.userId, name: `${m.user.lastName} ${m.user.firstName}`, units: [], votingRight: false };
      cur.units.push(orgUnit.name);
      cur.votingRight = cur.votingRight || m.defaultVotingRight;
      inGroups.set(m.userId, cur);
    }
  }
  const assigned = new Set(meeting.participants.map((p) => p.userId));
  const missing = [...inGroups.values()].filter((g) => !assigned.has(g.userId));
  const extra = meeting.participants
    // Upoważnieni na posiedzenie są poza stałym składem z założenia - nie są „nadmiarowi”.
    .filter((p) => !inGroups.has(p.userId) && !p.isInvitedGuest && !p.proxySeatUserId)
    .map((p) => ({ participantId: p.id, userId: p.userId, name: `${p.user.lastName} ${p.user.firstName}` }));
  return { status: meeting.status, units: meeting.orgUnits.map((o) => ({ id: o.orgUnit.id, name: o.orgUnit.name })), missing, extra };
}

/**
 * Funkcja osoby na danym posiedzeniu: funkcja z członkostwa w grupie przypisanej do posiedzenia
 * (obejmującego termin posiedzenia), a gdy jej brak - funkcja ogólna z konta (User.functionTitle).
 * Przy posiedzeniu wspólnym kilku grup różne funkcje łączone są przecinkiem.
 */
export async function meetingFunctionTitle(tx: Tx, meetingId: string, userId: string): Promise<string | null> {
  const [meeting, user] = await Promise.all([
    tx.meeting.findUnique({
      where: { id: meetingId },
      select: { scheduledAt: true, orgUnits: { select: { orgUnit: { select: { members: { where: { userId, functionName: { not: null } }, select: { functionName: true, validFrom: true, validTo: true } } } } } } },
    }),
    tx.user.findUnique({ where: { id: userId }, select: { functionTitle: true } }),
  ]);
  const at = meeting?.scheduledAt ?? new Date();
  const fromUnits = [...new Set((meeting?.orgUnits ?? []).flatMap((o) => o.orgUnit.members).filter((m) => memberActiveAt(m, at)).map((m) => m.functionName!.trim()).filter(Boolean))];
  return fromUnits.length ? fromUnits.join(", ") : (user?.functionTitle?.trim() || null);
}
