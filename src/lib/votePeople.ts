import { seatLabel } from "@/lib/seats";
/**
 * Klasyfikacja osób w jednym głosowaniu - wspólna dla protokołu i raportu głosowania.
 *
 * Źródłem jest migawka z chwili otwarcia (VoteRoster): skład, prawo głosu, wyłączenia, obecność
 * i klub. Późniejsze zmiany składu posiedzenia nie zmieniają historycznego zestawienia.
 * Głosowania bez migawki (starsze dane) korzystają z bieżących uczestników posiedzenia.
 *
 * Kategorie:
 * - EXCLUDED_MEETING: wykluczony z posiedzenia,
 * - EXCLUDED_VOTE: wyłączony z tego głosowania,
 * - ABSENT: nieobecny w chwili otwarcia i bez oddanego głosu,
 * - NOT_VOTED: obecny, nie oddał głosu,
 * - VOTED: oddał głos (treść głosu ustala wywołujący z kart jawnych; w tajnym jej nie ma).
 */
export type VotePersonCategory = "EXCLUDED_MEETING" | "EXCLUDED_VOTE" | "ABSENT" | "NOT_VOTED" | "VOTED";

export interface VotePerson {
  userId: string | null;
  lastName: string;
  firstName: string;
  club: string | null;
  category: VotePersonCategory;
}

interface RosterRow {
  userId: string | null;
  lastName: string;
  firstName: string;
  clubShort: string | null;
  hasVotingRight: boolean;
  present: boolean;
  excludedFromVote?: boolean;
  /** Rozdz. 4: zastępca głosujący z miejsca członka (ACTING) - w raporcie z nazwiskiem członka. */
  seatRole?: string | null;
  seatPartnerName?: string | null;
  /** Etap 3: DEPUTY albo PROXY (zastępstwo albo upoważnienie). */
  seatKind?: string | null;
}

interface ParticipantRow {
  userId: string;
  hasVotingRight: boolean;
  excludedFromMeeting: boolean;
  excludedFromVoteIds: string[];
  attendance?: { status: string } | null;
  user: { firstName: string; lastName: string; group?: { name: string; shortName: string | null } | null };
}

export function classifyVotePeople(input: {
  voteId: string;
  isQuorum: boolean;
  /** Tajne: bez informacji o reprezentacji miejsca (etap 3/8). */
  secret?: boolean;
  roster: RosterRow[];
  participants: ParticipantRow[];
  /** Kto oddał głos: jawne - karty, tajne - anonimowe znaczniki. */
  votedUserIds: Set<string>;
}): VotePerson[] {
  const { voteId, isQuorum, roster, participants, votedUserIds, secret } = input;
  const byUser = new Map(participants.map((p) => [p.userId, p]));
  const clubOf = (p: ParticipantRow) => p.user.group ? (p.user.group.shortName ?? p.user.group.name) : null;
  const voted = (userId: string | null) => !!userId && votedUserIds.has(userId);
  const out: VotePerson[] = [];

  if (roster.length > 0) {
    // Migawka bez nikogo obecnego (głosowanie otwarte przed potwierdzeniem obecności) nie mówi nic
    // o obecności - wtedy bieżąca obecność uczestnika.
    const rosterHasPresence = isQuorum || roster.some((r) => r.present);
    const inRoster = new Set<string>();
    for (const r of roster) {
      if (r.userId) inRoster.add(r.userId);
      const mp = r.userId ? byUser.get(r.userId) : undefined;
      // Starsze migawki nie mają excludedFromVote: wyłączenie odczytujemy z uczestnika.
      const excluded = r.excludedFromVote === true
        || (!r.hasVotingRight && !!mp && mp.hasVotingRight && mp.excludedFromVoteIds.includes(voteId));
      if (!r.hasVotingRight && !excluded) continue; // bez prawa głosu - poza składem głosującym
      const label = r.seatRole === "ACTING" && !secret ? seatLabel(r.seatKind, r.seatPartnerName) : null;
      const firstName = label ? `${r.firstName} (${label})` : r.firstName;
      const base = { userId: r.userId, lastName: r.lastName, firstName, club: r.clubShort ?? null };
      if (excluded) { out.push({ ...base, category: "EXCLUDED_VOTE" }); continue; }
      const present = isQuorum
        ? voted(r.userId)
        : voted(r.userId) || (rosterHasPresence ? r.present : mp?.attendance?.status === "PRESENT");
      out.push({ ...base, category: voted(r.userId) ? "VOTED" : present ? "NOT_VOTED" : "ABSENT" });
    }
    // Wykluczeni z posiedzenia nie trafiają do migawki.
    for (const p of participants) {
      if (p.hasVotingRight && p.excludedFromMeeting && !inRoster.has(p.userId)) {
        out.push({ userId: p.userId, lastName: p.user.lastName, firstName: p.user.firstName, club: clubOf(p), category: "EXCLUDED_MEETING" });
      }
    }
    return out;
  }

  for (const p of participants) {
    if (!p.hasVotingRight) continue;
    const base = { userId: p.userId, lastName: p.user.lastName, firstName: p.user.firstName, club: clubOf(p) };
    if (p.excludedFromMeeting) { out.push({ ...base, category: "EXCLUDED_MEETING" }); continue; }
    if (p.excludedFromVoteIds.includes(voteId)) { out.push({ ...base, category: "EXCLUDED_VOTE" }); continue; }
    const present = isQuorum ? voted(p.userId) : voted(p.userId) || p.attendance?.status === "PRESENT";
    out.push({ ...base, category: voted(p.userId) ? "VOTED" : present ? "NOT_VOTED" : "ABSENT" });
  }
  return out;
}
