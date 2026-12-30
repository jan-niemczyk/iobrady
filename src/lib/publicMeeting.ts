import { prisma } from "@/lib/db";
import { formatMajority } from "@/lib/majority";
import { optionDecisionFor } from "@/lib/resultAudience";
import type { MajorityBase, MajorityKind, VoteStatus } from "@prisma/client";

/**
 * Dane publicznego widoku posiedzenia (/public/[meetingId]) - wyłącznie treści udostępnione publicznie:
 * porządek obrad (bez pozycji ukrytych na prezentacji), publiczne załączniki, głosowania zakończone
 * (oraz informacja o trwającym głosowaniu - bez żadnych liczników).
 *
 * Zasady:
 * - wyniki i rozstrzygnięcie z wartości zapisanych przy zamknięciu (logika większości i kworum systemu),
 * - wykaz imienny tylko w raporcie PDF (ten sam generator co w panelu),
 * - do przeglądarki nie trafiają identyfikatory kont ani dane operatora.
 */

export interface PublicOptionResult {
  label: string;
  positionNumber?: string | null;
  /** Lista: głosy za kandydaturą. */
  count?: number;
  /** Pakiet: wyniki pozycji. */
  yes?: number; no?: number; abstain?: number;
  passed?: boolean | null;
}

/** Punkt porządku obrad głosowania (osobne pole - nie doklejamy go do przedmiotu głosowania). */
export interface PublicVoteItem {
  id: string;
  /** Numer punktu; null dla pozycji bez numeru. */
  number: string | null;
  title: string;
  isSubItem: boolean;
}

export interface PublicVoteSummary {
  id: string;
  number: number | null;
  /** Przedmiot głosowania (zapisana treść głosowania). */
  title: string;
  /** Organ, który głosował (głosowanie komisji). */
  scopeLabel: string | null;
  description: string | null;
  agendaItemId: string | null;
  item: PublicVoteItem | null;
  /** Głosowanie bez punktu: własny opis kontekstu z ustawień głosowania. */
  contextLabel: string | null;
  status: VoteStatus;
  type: "STANDARD" | "LIST" | "QUORUM" | "PACKAGE";
  secret: boolean;
  booth: boolean;
  time: string | null; // ISO zakończenia (albo rozpoczęcia)
  /** Wynik do listy i nagłówka (null, gdy głosowanie nie zakończone). */
  result: {
    cast: number; present: number | null; eligible: number | null;
    yes?: number; no?: number; abstain?: number;
    options?: PublicOptionResult[];
  } | null;
  /** Wynik sprawdzenia kworum („Kworum potwierdzone” / „Brak kworum”); ocena wniosku nie jest publiczna. */
  decision: { label: string; positive: boolean } | null;
  majority: string | null;
}

export interface PublicVoteDetail extends PublicVoteSummary {
  prev: { id: string; number: number | null } | null;
  next: { id: string; number: number | null } | null;
}

export interface PublicAgendaItem {
  id: string;
  number: string;
  unnumbered: boolean;
  isSubItem: boolean;
  title: string;
  /** Status punktu (zakończony - także oznaczony ręcznie, bez godzin przebiegu). */
  status: string;
  presenter: string | null;
  committee: string | null;
  attachments: { id: string; fileName: string; sizeBytes: number }[];
}

export interface PublicMeeting {
  id: string;
  organization: string;
  logoUrl: string | null;
  name: string;
  number: string;
  scheduledAt: string;
  location: string | null;
  status: string;
  active: boolean;
  agenda: PublicAgendaItem[];
  meetingAttachments: { id: string; fileName: string; sizeBytes: number }[];
  votes: PublicVoteSummary[];
}

// Publicznie wyłącznie głosowania przeprowadzone (i informacja o trwającym). Pozycje przygotowane,
// pominięte, przerwane i bezprzedmiotowe zostają w widokach operatora - bez liczników i przyczyn.
const SHOWN_STATUSES: VoteStatus[] = ["OPEN", "CLOSED"];

type VoteRow = Awaited<ReturnType<typeof loadVotes>>[number];

function loadVotes(meetingId: string, voteId?: string) {
  return prisma.vote.findMany({
    where: { meetingId, status: { in: SHOWN_STATUSES }, ...(voteId ? { id: voteId } : {}) },
    orderBy: [{ number: "asc" }, { openedAt: "asc" }],
    include: { options: { orderBy: { order: "asc" } } },
  });
}

function decisionOf(v: VoteRow): PublicVoteSummary["decision"] {
  if (v.status !== "CLOSED") return null;
  if (v.type === "QUORUM") {
    // Rozstrzygnięcie głosowania kworum zapisane przy zamknięciu (resultPassed = wynik liczenia).
    const met = v.resultPassed ?? v.resultQuorumMet;
    return met == null ? null : { label: met ? "Kworum potwierdzone" : "Brak kworum", positive: met };
  }
  // Ocena wniosku i pozycji pakietu - wyłącznie panel operatora i ekran przewodniczącego.
  return null;
}

type ItemRow = { id: string; number: string; unnumbered: boolean; isSubItem: boolean; title: string };

function itemOf(items: Map<string, ItemRow>, id: string | null): PublicVoteItem | null {
  const a = id ? items.get(id) : undefined;
  if (!a) return null;
  return { id: a.id, number: a.unnumbered || !a.number?.trim() ? null : a.number.trim(), title: a.title, isSubItem: a.isSubItem };
}

function summaryOf(v: VoteRow, items: Map<string, ItemRow>): PublicVoteSummary {
  const closed = v.status === "CLOSED";
  const secret = v.visibility === "SECRET";
  let result: PublicVoteSummary["result"] = null;
  if (closed) {
    result = {
      cast: v.resultCastCount ?? 0,
      present: v.resultPresentCount ?? null,
      eligible: v.resultEligibleCount ?? null,
    };
    if (v.type === "STANDARD") {
      result.yes = v.resultYes ?? 0; result.no = v.resultNo ?? 0; result.abstain = v.resultAbstain ?? 0;
    } else if (v.type === "LIST") {
      result.options = v.options.map((o) => ({ label: o.label, count: o.resultCount ?? 0, passed: o.resultPassed ?? null }));
    } else if (v.type === "PACKAGE") {
      result.options = v.options.map((o, i) => ({
        label: o.label, positionNumber: o.positionNumber ?? String(i + 1),
        yes: (secret ? o.secretYes : o.resultYes) ?? 0,
        no: (secret ? o.secretNo : o.resultNo) ?? 0,
        abstain: (secret ? o.secretAbstain : o.resultAbstain) ?? 0,
        passed: optionDecisionFor("PACKAGE", o, "OTHER"),
      }));
    }
  }
  return {
    id: v.id,
    number: v.number,
    title: v.title,
    scopeLabel: v.scopeLabel ?? null,
    description: v.description,
    agendaItemId: v.agendaItemId,
    item: itemOf(items, v.agendaItemId),
    contextLabel: v.agendaItemId ? null : (v.contextLabel?.trim() || null),
    status: v.status,
    type: v.type as PublicVoteSummary["type"],
    secret,
    booth: v.boothMode,
    time: (v.closedAt ?? v.openedAt)?.toISOString() ?? null,
    result,
    decision: decisionOf(v),
    majority: v.type === "QUORUM" ? null : formatMajority(v.majorityKind as MajorityKind, v.majorityBase as MajorityBase),
  };
}

/** Posiedzenie z publicznym dostępem albo null (nie istnieje lub nie udostępnione - bez rozróżnienia). */
export async function loadPublicMeeting(meetingId: string): Promise<PublicMeeting | null> {
  const [meeting, settings] = await Promise.all([
    prisma.meeting.findUnique({
      where: { id: meetingId },
      include: {
        agenda: { orderBy: { order: "asc" } },
        attachments: { where: { visibleToPublic: true }, orderBy: { createdAt: "asc" }, select: { id: true, fileName: true, sizeBytes: true, agendaItemId: true } },
      },
    }),
    prisma.settings.findUnique({ where: { id: "singleton" } }),
  ]);
  if (!meeting || !meeting.publicEnabled) return null;

  const items = new Map<string, ItemRow>(meeting.agenda.map((a) => [a.id, a]));
  const votes = (await loadVotes(meetingId)).map((v) => summaryOf(v, items));
  const attByItem = new Map<string, PublicAgendaItem["attachments"]>();
  const meetingAttachments: PublicMeeting["meetingAttachments"] = [];
  for (const a of meeting.attachments) {
    const item = { id: a.id, fileName: a.fileName, sizeBytes: a.sizeBytes };
    if (a.agendaItemId) attByItem.set(a.agendaItemId, [...(attByItem.get(a.agendaItemId) ?? []), item]);
    else meetingAttachments.push(item);
  }

  return {
    id: meeting.id,
    organization: settings?.organizationName ?? "",
    logoUrl: settings?.presentationLogoUrl ?? null,
    name: meeting.name,
    number: meeting.number,
    scheduledAt: meeting.scheduledAt.toISOString(),
    location: meeting.location ?? null,
    status: meeting.status,
    active: meeting.status === "OPEN" || meeting.status === "IN_PROGRESS" || meeting.status === "PAUSED",
    // Porządek bez pozycji ukrytych na prezentacji; kontekst głosowań - ze wszystkich punktów.
    agenda: meeting.agenda.filter((a) => !a.hiddenFromDisplay).map((a) => ({
      id: a.id, number: a.number, unnumbered: a.unnumbered, isSubItem: a.isSubItem, title: a.title, status: a.status,
      presenter: a.presenter, committee: a.committee,
      attachments: attByItem.get(a.id) ?? [],
    })),
    meetingAttachments,
    votes,
  };
}

/** Szczegóły jednego głosowania posiedzenia z publicznym dostępem (null - brak dostępu / nie istnieje). */
export async function loadPublicVote(meetingId: string, voteId: string): Promise<PublicVoteDetail | null> {
  const meeting = await prisma.meeting.findUnique({
    where: { id: meetingId },
    select: { publicEnabled: true, agenda: { select: { id: true, number: true, unnumbered: true, isSubItem: true, title: true } } },
  });
  if (!meeting?.publicEnabled) return null;
  const all = await loadVotes(meetingId);
  const idx = all.findIndex((x) => x.id === voteId);
  if (idx < 0) return null;
  const v = all[idx];
  const items = new Map<string, ItemRow>(meeting.agenda.map((a) => [a.id, a]));
  const summary = summaryOf(v, items);
  const nav = {
    prev: idx > 0 ? { id: all[idx - 1].id, number: all[idx - 1].number } : null,
    next: idx < all.length - 1 ? { id: all[idx + 1].id, number: all[idx + 1].number } : null,
  };

  return { ...summary, ...nav };
}
