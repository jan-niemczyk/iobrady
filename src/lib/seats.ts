/**
 * Rozdz. 4: członek i zastępca przypisani do jednego miejsca.
 *
 * Miejsce = członek posiedzenia, któremu przypisano zastępcę (MeetingParticipant.deputyForUserId).
 * Z miejsca głosuje najwyżej jedna osoba: reprezentanta ustala się przy otwarciu głosowania
 * (migawka VoteRoster), więc zmiana w trakcie głosowania obowiązuje od następnego.
 *
 * Reprezentuje zastępca, gdy:
 * - członek przekazał mu głos (seatHandover), albo
 * - zasady przewidują automatyczne zastępstwo (deputyAutoMinutes), członek jest formalnie
 *   nieobecny lub rozłączony co najmniej tyle minut, a zastępca jest obecny i uprawniony.
 * W pozostałych przypadkach reprezentuje członek. Krótkie rozłączenie nie zmienia obecności.
 */
export type SeatRole = "ACTING" | "REPLACED" | "IDLE";

export interface SeatPerson {
  userId: string;
  deputyForUserId: string | null;
  seatHandover: boolean;
  hasVotingRight: boolean;
  excludedFromMeeting: boolean;
  isInvitedGuest?: boolean;
  attendance?: { status: string; confirmedAt?: Date | string | null } | null;
  user?: { firstName: string; lastName: string };
}

export interface SeatInfo {
  role: SeatRole;
  partnerUserId: string;
  /** Powód zastępstwa (do raportu i panelu). */
  reason?: "HANDOVER" | "AUTO";
}

/** Pary członek-zastępca obecne w posiedzeniu (zastępca bez członka w posiedzeniu jest pomijany). */
export function seatPairs<P extends SeatPerson>(people: P[]): { member: P; deputy: P }[] {
  const byUser = new Map(people.map((p) => [p.userId, p]));
  const out: { member: P; deputy: P }[] = [];
  const taken = new Set<string>();
  for (const d of people) {
    if (!d.deputyForUserId || d.deputyForUserId === d.userId) continue;
    const m = byUser.get(d.deputyForUserId);
    if (!m || m.deputyForUserId || taken.has(m.userId)) continue;
    taken.add(m.userId);
    out.push({ member: m, deputy: d });
  }
  return out;
}

const eligibleNow = (p: SeatPerson) => p.hasVotingRight && !p.excludedFromMeeting && !p.isInvitedGuest && p.attendance?.status === "PRESENT";

export function resolveSeats<P extends SeatPerson>(
  people: P[],
  opts: { autoMinutes: number | null; lastSeen: (userId: string) => number | null; now?: number; handover?: boolean },
): Map<string, SeatInfo> {
  const now = opts.now ?? Date.now();
  const out = new Map<string, SeatInfo>();
  for (const { member: m, deputy: d } of seatPairs(people)) {
    // handover=false (moduł zastępstw wyłączony): głos zawsze przy członku, zastępca bez głosu.
    let reason: SeatInfo["reason"] | null = d.seatHandover && opts.handover !== false ? "HANDOVER" : null;
    if (!reason && opts.autoMinutes != null && eligibleNow(d)) {
      const limit = opts.autoMinutes * 60_000;
      const absentSince = m.attendance?.status === "PRESENT" ? null
        : m.attendance?.confirmedAt ? new Date(m.attendance.confirmedAt).getTime() : 0;
      const seen = opts.lastSeen(m.userId);
      const absentLong = absentSince !== null && now - absentSince >= limit;
      const disconnectedLong = m.attendance?.status === "PRESENT" && seen !== null && now - seen >= limit;
      if (absentLong || disconnectedLong) reason = "AUTO";
    }
    if (reason) {
      out.set(d.userId, { role: "ACTING", partnerUserId: m.userId, reason });
      out.set(m.userId, { role: "REPLACED", partnerUserId: d.userId, reason });
    } else {
      out.set(d.userId, { role: "IDLE", partnerUserId: m.userId });
    }
  }
  return out;
}

/** Osoba, która w danej chwili reprezentuje miejsce członka (do panelu). */
export function representativeOf(memberUserId: string, seats: Map<string, SeatInfo>): string {
  const s = seats.get(memberUserId);
  return s?.role === "REPLACED" ? s.partnerUserId : memberUserId;
}

/** Czy osoba liczy się do składu i kworum (miejsce liczone raz: bez zastąpionego członka i zastępcy bez zastępstwa). */
export function countsForSeat(userId: string, seats: Map<string, SeatInfo>): boolean {
  const r = seats.get(userId)?.role;
  return r !== "REPLACED" && r !== "IDLE";
}
