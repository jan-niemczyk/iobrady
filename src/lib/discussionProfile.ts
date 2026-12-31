import type { DiscussionProfile, Prisma, SpeakerEntryType } from "@prisma/client";
import { prisma } from "@/lib/db";

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Profile dyskusji (rozdz. 9). Profil punktu ma pierwszeństwo przed profilem posiedzenia,
 * a ten przed profilem grupy posiedzenia. Brak profilu - dotychczasowe limity (ustawienia,
 * limit punktu, przełącznik "bez limitu"). Wnioski formalne nie podlegają profilowi.
 */
export async function profileForList(db: Db, list: { meetingId: string; agendaItemId: string | null; jointLeadId: string | null; kind: string }): Promise<DiscussionProfile | null> {
  // Wnioski formalne i pytania przed głosowaniem nie podlegają profilowi dyskusji.
  if (list.kind === "FORMAL_MOTIONS" || list.kind === "QUESTIONS") return null;
  const itemId = list.agendaItemId ?? list.jointLeadId;
  if (itemId) {
    const it = await db.agendaItem.findUnique({ where: { id: itemId }, select: { discussionProfileId: true } });
    if (it?.discussionProfileId) {
      const p = await db.discussionProfile.findFirst({ where: { id: it.discussionProfileId, active: true } });
      if (p) return p;
    }
  }
  const m = await db.meeting.findUnique({ where: { id: list.meetingId }, select: { discussionProfileId: true, orgUnits: { select: { orgUnit: { select: { discussionProfileId: true } } } } } });
  if (m?.discussionProfileId) {
    const p = await db.discussionProfile.findFirst({ where: { id: m.discussionProfileId, active: true } });
    if (p) return p;
  }
  for (const u of m?.orgUnits ?? []) {
    if (!u.orgUnit.discussionProfileId) continue;
    const p = await db.discussionProfile.findFirst({ where: { id: u.orgUnit.discussionProfileId, active: true } });
    if (p) return p;
  }
  return null;
}

type E = {
  id: string; userId: string | null; guestId: string | null; speakerName: string | null; speakerClubShort: string | null;
  entryType: SpeakerEntryType; status: string; startedAt: Date | null; consumedSec: number | null;
};
const personKey = (e: { userId: string | null; guestId: string | null; speakerName: string | null }) => e.userId ? `u:${e.userId}` : e.guestId ? `g:${e.guestId}` : `n:${e.speakerName ?? ""}`;
const usedSec = (e: E, now: number) => e.status === "FINISHED" ? (e.consumedSec ?? 0) : e.status === "SPEAKING" && e.startedAt ? Math.max(0, Math.floor((now - e.startedAt.getTime()) / 1000)) : 0;

export interface PersonStat { key: string; name: string; club: string | null; guest: boolean; regular: number; adVocem: number; usedSec: number; remainingSec: number | null }
export interface DiscussionStats {
  profile: { id: string; name: string; enforcement: "WARN" | "BLOCK" } | null;
  usedSec: number;
  budgetSec: number | null;
  remainingSec: number | null;
  people: PersonStat[];
  clubs: { club: string; usedSec: number; budgetSec: number | null; remainingSec: number | null }[];
}

/** Wykorzystany i pozostały czas, liczba wystąpień osób i klubów na liście (bez wycofanych). */
export function statsOf(profile: DiscussionProfile | null, entries: E[], now = Date.now()): DiscussionStats {
  const counted = entries.filter((e) => e.status !== "WITHDRAWN" && e.entryType !== "FORMAL_MOTION");
  const timeCounted = (e: E) => e.entryType === "REGULAR" || !!profile?.adVocemShared;
  const people = new Map<string, PersonStat>();
  const clubs = new Map<string, number>();
  let used = 0;
  for (const e of counted) {
    const k = personKey(e);
    const p = people.get(k) ?? { key: k, name: e.speakerName ?? "", club: e.speakerClubShort, guest: !e.userId, regular: 0, adVocem: 0, usedSec: 0, remainingSec: null };
    if (e.entryType === "REGULAR") p.regular++; else p.adVocem++;
    const u = usedSec(e, now);
    if (timeCounted(e)) p.usedSec += u;
    people.set(k, p);
    used += u;
    if (e.speakerClubShort && (!profile || profile.guestsCounted || e.userId)) clubs.set(e.speakerClubShort, (clubs.get(e.speakerClubShort) ?? 0) + u);
  }
  for (const p of people.values()) p.remainingSec = profile?.personTotalSec != null && (!p.guest || profile.guestsCounted) ? Math.max(0, profile.personTotalSec - p.usedSec) : null;
  const budget = profile?.discussionBudgetSec ?? null;
  return {
    profile: profile ? { id: profile.id, name: profile.name, enforcement: profile.enforcement === "BLOCK" ? "BLOCK" : "WARN" } : null,
    usedSec: used, budgetSec: budget, remainingSec: budget != null ? Math.max(0, budget - used) : null,
    people: [...people.values()],
    clubs: [...clubs.entries()].map(([club, u]) => ({ club, usedSec: u, budgetSec: profile?.clubBudgetSec ?? null, remainingSec: profile?.clubBudgetSec != null ? Math.max(0, profile.clubBudgetSec - u) : null })),
  };
}

export interface ProfileDecision {
  /** Limit wystąpienia z profilu (s); null - bez limitu z profilu. */
  limitSec: number | null;
  /** Która to wypowiedź osoby tego rodzaju. */
  ordinal: number;
  /** Przekroczone limity profilu (puste - w limicie). */
  violations: string[];
}

const fmt = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

/**
 * Limit i ocena nowego zgłoszenia (albo wystąpienia rozpoczynanego, `excludeId` - jego wpis).
 * Limit wystąpienia: czas pierwszej/drugiej/kolejnej wypowiedzi albo ad vocem, przycięty do
 * pozostałego czasu osoby, klubu i dyskusji.
 */
export function decide(profile: DiscussionProfile, entries: E[], who: { userId: string | null; guestId: string | null; speakerName: string | null; club: string | null }, entryType: SpeakerEntryType, excludeId?: string, now = Date.now()): ProfileDecision {
  const others = entries.filter((e) => e.id !== excludeId);
  const st = statsOf(profile, others, now);
  const k = personKey(who);
  const me = st.people.find((p) => p.key === k);
  const guest = !who.userId;
  const exempt = guest && !profile.guestsCounted;
  const regular = me?.regular ?? 0, adVocem = me?.adVocem ?? 0;
  const shared = profile.adVocemShared;
  const ordinal = entryType === "REGULAR" ? regular + 1 + (shared ? adVocem : 0) : shared ? regular + adVocem + 1 : adVocem + 1;
  let limit: number | null = entryType === "AD_VOCEM"
    ? (profile.adVocemSec ?? null)
    : ordinal === 1 ? profile.firstSec ?? null : ordinal === 2 ? profile.secondSec ?? profile.nextSec ?? profile.firstSec ?? null : profile.nextSec ?? profile.secondSec ?? profile.firstSec ?? null;
  const violations: string[] = [];
  if (!exempt) {
    if (entryType === "REGULAR" || shared) {
      const max = profile.maxRegular;
      const n = shared ? regular + adVocem : regular;
      if (max != null && n >= max) violations.push(`limit zgłoszeń osoby (${max}) wykorzystany`);
    }
    if (entryType === "AD_VOCEM" && !shared && profile.maxAdVocem != null && adVocem >= profile.maxAdVocem) violations.push(`limit ad vocem osoby (${profile.maxAdVocem}) wykorzystany`);
    const timeApplies = entryType === "REGULAR" || shared;
    if (timeApplies && me?.remainingSec != null) {
      if (me.remainingSec <= 0) violations.push(`łączny czas osoby (${fmt(profile.personTotalSec!)}) wykorzystany`);
      else limit = limit == null ? me.remainingSec : Math.min(limit, me.remainingSec);
    } else if (timeApplies && profile.personTotalSec != null && !me) limit = limit == null ? profile.personTotalSec : Math.min(limit, profile.personTotalSec);
    const club = who.club ? st.clubs.find((c) => c.club === who.club) : null;
    const clubRemaining = who.club && profile.clubBudgetSec != null ? (club?.remainingSec ?? profile.clubBudgetSec) : null;
    if (clubRemaining != null) {
      if (clubRemaining <= 0) violations.push(`czas klubu ${who.club} (${fmt(profile.clubBudgetSec!)}) wykorzystany`);
      else limit = limit == null ? clubRemaining : Math.min(limit, clubRemaining);
    }
  }
  if (st.remainingSec != null) {
    if (st.remainingSec <= 0) violations.push(`czas dyskusji (${fmt(profile.discussionBudgetSec!)}) wykorzystany`);
    else limit = limit == null ? st.remainingSec : Math.min(limit, st.remainingSec);
  }
  return { limitSec: limit, ordinal, violations };
}

/** Wpisy listy w kształcie potrzebnym do obliczeń. */
export async function listEntries(db: Db, listId: string): Promise<E[]> {
  return db.speakerListEntry.findMany({
    where: { speakerListId: listId },
    select: { id: true, userId: true, guestId: true, speakerName: true, speakerClubShort: true, entryType: true, status: true, startedAt: true, consumedSec: true },
  });
}

/** Statystyki listy dla prowadzącego (profil, wykorzystany i pozostały czas, liczba wystąpień). */
export async function listStats(db: Db, list: { id: string; meetingId: string; agendaItemId: string | null; jointLeadId: string | null; kind: string }): Promise<DiscussionStats | null> {
  const profile = await profileForList(db, list);
  if (!profile) return null;
  return statsOf(profile, await listEntries(db, list.id));
}
