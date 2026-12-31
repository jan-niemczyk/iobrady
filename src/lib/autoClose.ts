import { prisma } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { publishToMeeting } from "@/lib/events";
import { HttpError } from "@/lib/booth";
import { safeErrorText } from "@/lib/logSafe";

type Db = typeof prisma | Prisma.TransactionClient;

/**
 * Zbiór wymaganych do automatycznego zamknięcia: uprawnieni z migawki otwarcia (zamrożona
 * reprezentacja miejsc, zakres grup, wyłączenia z tego głosowania), którzy są TERAZ obecni
 * i nie zostali wykluczeni z posiedzenia. Osoba, która wyszła z sali, nie wstrzymuje zamknięcia.
 * Pusty zbiór nie uruchamia zamknięcia. Głosowanie kworum nie zamyka się automatycznie.
 */
export async function autoCloseCondition(db: Db, voteId: string): Promise<{ required: number; voted: number; met: boolean }> {
  const vote = await db.vote.findUnique({
    where: { id: voteId },
    select: {
      meetingId: true, type: true, status: true,
      roster: { where: { hasVotingRight: true }, select: { userId: true } },
      ballots: { select: { userId: true } },
      secretMarkers: { select: { userId: true } },
    },
  });
  if (!vote || vote.status !== "OPEN" || vote.type === "QUORUM") return { required: 0, voted: 0, met: false };
  const rosterIds = vote.roster.map((r) => r.userId).filter(Boolean) as string[];
  const present = await db.meetingParticipant.findMany({
    where: { meetingId: vote.meetingId, userId: { in: rosterIds }, excludedFromMeeting: false, attendance: { status: "PRESENT" } },
    select: { userId: true, excludedFromVoteIds: true },
  });
  const required = present.filter((p) => !p.excludedFromVoteIds.includes(voteId)).map((p) => p.userId);
  const votedSet = new Set<string>();
  for (const b of vote.ballots) if (b.userId) votedSet.add(b.userId);
  for (const m of vote.secretMarkers) votedSet.add(m.userId);
  const voted = required.filter((u) => votedSet.has(u)).length;
  return { required: required.length, voted, met: required.length > 0 && voted === required.length };
}

const running = new Set<string>();

/**
 * Ocena automatycznego zamknięcia jednego głosowania (po głosie, zmianie obecności, przełączeniu
 * w posiedzeniu i cyklicznie z harmonogramu). Opóźnienie (Settings.autoCloseDelaySec, domyślnie 0)
 * liczone od chwili spełnienia warunku i zapisane w bazie (Vote.autoCloseAt), więc odliczanie trwa
 * bez przeglądarki operatora i po restarcie. Warunek sprawdzany ponownie w transakcji zamknięcia;
 * gdy przestał zachodzić, odliczanie jest anulowane. Zwraca true, gdy głosowanie zostało zamknięte.
 */
export async function evaluateAutoClose(voteId: string): Promise<boolean> {
  if (running.has(voteId)) return false;
  running.add(voteId);
  try {
    const vote = await prisma.vote.findUnique({
      where: { id: voteId },
      select: { id: true, status: true, type: true, meetingId: true, autoCloseAt: true, meeting: { select: { autoCloseVotes: true } } },
    });
    if (!vote || vote.status !== "OPEN") return false;
    const enabled = vote.meeting.autoCloseVotes && vote.type !== "QUORUM";
    const cond = enabled ? await autoCloseCondition(prisma, voteId) : { met: false };
    if (!cond.met) {
      if (vote.autoCloseAt) {
        const r = await prisma.vote.updateMany({ where: { id: voteId, status: "OPEN", autoCloseAt: { not: null } }, data: { autoCloseAt: null } });
        if (r.count) publishToMeeting(vote.meetingId, { type: "vote.autoclose", voteId });
      }
      return false;
    }
    const now = Date.now();
    if (!vote.autoCloseAt) {
      const s = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { autoCloseDelaySec: true } });
      const delay = Math.max(0, s?.autoCloseDelaySec ?? 0);
      if (delay > 0) {
        const r = await prisma.vote.updateMany({ where: { id: voteId, status: "OPEN", autoCloseAt: null }, data: { autoCloseAt: new Date(now + delay * 1000) } });
        if (r.count) publishToMeeting(vote.meetingId, { type: "vote.autoclose", voteId });
        return false;
      }
    } else if (vote.autoCloseAt.getTime() > now) {
      return false;
    }
    const { closeVoteNow } = await import("@/lib/closeVote");
    try {
      await closeVoteNow(voteId, null, { auto: true });
      return true;
    } catch (e) {
      // Równoległe zamknięcie, przerwanie albo warunek, który przestał zachodzić - bez drugiego zakończenia.
      if (e instanceof HttpError) return false;
      throw e;
    }
  } finally {
    running.delete(voteId);
  }
}

/** Wszystkie otwarte głosowania posiedzenia (np. po zmianie obecności). */
export async function evaluateAutoCloseForMeeting(meetingId: string): Promise<void> {
  const open = await prisma.vote.findMany({ where: { meetingId, status: "OPEN" }, select: { id: true } });
  for (const v of open) await evaluateAutoClose(v.id).catch((e) => console.error(`[głosowanie] automatyczne zamknięcie nieudane: ${safeErrorText(e)}`));
}

let started = false;

/** Harmonogram serwera: co sekundę głosowania z włączonym przełącznikiem albo z trwającym odliczaniem. */
export function scheduleAutoClose(): void {
  if (started) return;
  started = true;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const votes = await prisma.vote.findMany({
        where: { status: "OPEN", OR: [{ autoCloseAt: { not: null } }, { meeting: { autoCloseVotes: true } }] },
        select: { id: true },
      });
      for (const v of votes) await evaluateAutoClose(v.id);
    } catch (e) {
      console.error(`[głosowanie] harmonogram automatycznego zamknięcia: ${safeErrorText(e)}`);
    } finally {
      busy = false;
    }
  };
  setInterval(tick, 1000).unref?.();
}
