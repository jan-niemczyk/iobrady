import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { viewOf, type SittingView } from "@/lib/sittingsView";

export * from "@/lib/sittingsView";

type Tx = Prisma.TransactionClient | typeof prisma;

/**
 * Części posiedzenia. Posiedzenie otwarte przed wprowadzeniem części (bez wpisów) ma jedną
 * część z godzin otwarcia i zamknięcia - zwracamy ją bez zapisu, żeby raporty działały jednakowo.
 */
export async function sittingsOf(meetingId: string, tx: Tx = prisma): Promise<SittingView[]> {
  const rows = await tx.meetingSitting.findMany({ where: { meetingId }, orderBy: { seq: "asc" } });
  if (rows.length) return rows.map(viewOf);
  const m = await tx.meeting.findUnique({ where: { id: meetingId }, select: { scheduledAt: true, location: true, openedAt: true, closedAt: true } });
  if (!m?.openedAt) return [];
  return [{ id: "", seq: 1, plannedAt: m.scheduledAt.toISOString(), location: m.location, startedAt: m.openedAt.toISOString(), endedAt: m.closedAt?.toISOString() ?? null, endKind: m.closedAt ? "CLOSED" : null, note: null }];
}

/** Zapisuje część 1 posiedzenia otwartego przed wprowadzeniem części (idempotentnie). */
export async function ensureSittings(tx: Tx, meetingId: string): Promise<void> {
  if (await tx.meetingSitting.count({ where: { meetingId } })) return;
  const m = await tx.meeting.findUnique({ where: { id: meetingId }, select: { scheduledAt: true, location: true, openedAt: true, closedAt: true } });
  if (!m?.openedAt) return;
  await tx.meetingSitting.create({ data: { meetingId, seq: 1, plannedAt: m.scheduledAt, location: m.location, startedAt: m.openedAt, endedAt: m.closedAt, endKind: m.closedAt ? "CLOSED" : null } });
}

