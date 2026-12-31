/**
 * Miejsce członka organu (rozdz. 4, etap 3/8; docs/MODULY.md - „Zastępstwa i upoważnienia”).
 *
 * Miejsce należy do członka. Do miejsca mogą być przypięte najwyżej dwie inne osoby:
 * - stały zastępca (MeetingParticipant.deputyForUserId = członek),
 * - osoba upoważniona na to posiedzenie (proxySeatUserId = członek; proxyReplacesUserId - członek
 *   albo jego zastępca, proxyGrantorKind/UserId - kto upoważnił).
 * Z miejsca głosuje najwyżej jedna osoba. Reprezentanta ustala się przy otwarciu głosowania
 * (migawka VoteRoster), więc zmiana w trakcie obowiązuje od następnego głosowania.
 *
 * Kolejność: ręczny wybór operatora (seatActiveUserId na wierszu członka) ma pierwszeństwo.
 * Bez niego - członek; przy dopuszczonej automatyce, gdy członek jest formalnie nieobecny co najmniej
 * N minut: obecny zastępca, potem obecny upoważniony (gdy organ dopuszcza automatykę upoważnień).
 * Logowanie, powrót i rozłączenie urządzenia nie zmieniają reprezentacji.
 */
export type SeatRole = "ACTING" | "REPLACED" | "IDLE";
export type SeatKind = "MEMBER" | "DEPUTY" | "PROXY";
export type SeatRestriction = "VOTE" | "DISCUSSION" | "MOTIONS" | "AMENDMENTS" | "MATERIALS";
export const SEAT_RESTRICTIONS: [SeatRestriction, string][] = [
  ["VOTE", "głosowanie"], ["DISCUSSION", "dyskusja"], ["MOTIONS", "wnioski"], ["AMENDMENTS", "poprawki"], ["MATERIALS", "materiały"],
];

export interface SeatPerson {
  userId: string;
  deputyForUserId: string | null;
  proxySeatUserId?: string | null;
  seatActiveUserId?: string | null;
  seatRestrictions?: string[];
  hasVotingRight: boolean;
  excludedFromMeeting: boolean;
  isInvitedGuest?: boolean;
  attendance?: { status: string; confirmedAt?: Date | string | null } | null;
  user?: { firstName: string; lastName: string };
}

export interface SeatInfo {
  role: SeatRole;
  /** Druga strona: dla ACTING i IDLE - członek (właściciel miejsca), dla REPLACED - osoba działająca. */
  partnerUserId: string;
  ownerUserId: string;
  kind: SeatKind;
  reason?: "MANUAL" | "AUTO";
}

/** Zasady organu dla miejsca członka. */
export interface SeatOrganRules { allowDeputies: boolean; allowProxies: boolean; proxyAuto: boolean }
export const DEFAULT_ORGAN_RULES: SeatOrganRules = { allowDeputies: true, allowProxies: false, proxyAuto: false };

export interface SeatGroup<P> { member: P; deputy: P | null; proxy: P | null }

/** Miejsca z przypiętymi osobami. Przypięcie bez członka w posiedzeniu, łańcuch lub drugi zastępca - pomijane. */
export function seatGroups<P extends SeatPerson>(people: P[]): SeatGroup<P>[] {
  const byUser = new Map(people.map((p) => [p.userId, p]));
  const isAttached = (p: P) => !!p.deputyForUserId || !!p.proxySeatUserId;
  const groups = new Map<string, SeatGroup<P>>();
  const get = (m: P) => groups.get(m.userId) ?? (groups.set(m.userId, { member: m, deputy: null, proxy: null }), groups.get(m.userId)!);
  for (const d of people) {
    if (!d.deputyForUserId || d.deputyForUserId === d.userId || d.proxySeatUserId) continue;
    const m = byUser.get(d.deputyForUserId);
    if (!m || isAttached(m)) continue;
    const g = get(m);
    if (!g.deputy) g.deputy = d;
  }
  for (const x of people) {
    if (!x.proxySeatUserId || x.proxySeatUserId === x.userId || x.deputyForUserId) continue;
    const m = byUser.get(x.proxySeatUserId);
    if (!m || isAttached(m)) continue;
    const g = get(m);
    if (!g.proxy) g.proxy = x;
  }
  return [...groups.values()];
}

/** Zgodność wsteczna: pary członek-zastępca. */
export function seatPairs<P extends SeatPerson>(people: P[]): { member: P; deputy: P }[] {
  return seatGroups(people).filter((g) => g.deputy).map((g) => ({ member: g.member, deputy: g.deputy! }));
}

const presentNow = (p: SeatPerson) => p.attendance?.status === "PRESENT";
const canActNow = (p: SeatPerson) => p.hasVotingRight && !p.excludedFromMeeting && !p.isInvitedGuest && presentNow(p)
  && !(p.seatRestrictions ?? []).includes("VOTE");

export function resolveSeats<P extends SeatPerson>(
  people: P[],
  opts: { autoMinutes: number | null; now?: number; handover?: boolean; organ?: (memberUserId: string) => SeatOrganRules; lastSeen?: unknown },
): Map<string, SeatInfo> {
  const now = opts.now ?? Date.now();
  const out = new Map<string, SeatInfo>();
  for (const g of seatGroups(people)) {
    const m = g.member;
    const rules = opts.organ?.(m.userId) ?? DEFAULT_ORGAN_RULES;
    const moduleOn = opts.handover !== false;
    // Osoby, które mogą reprezentować miejsce (organ dopuszcza, moduł włączony).
    const deputy = moduleOn && rules.allowDeputies ? g.deputy : null;
    const proxy = moduleOn && rules.allowProxies ? g.proxy : null;
    let actor: P = m;
    let reason: SeatInfo["reason"];
    const manual = m.seatActiveUserId;
    if (moduleOn && manual && manual !== m.userId && (manual === deputy?.userId || manual === proxy?.userId)) {
      actor = manual === deputy?.userId ? deputy! : proxy!;
      reason = "MANUAL";
    } else if (moduleOn && !manual) {
      const absentSince = presentNow(m) ? null : m.attendance?.confirmedAt ? new Date(m.attendance.confirmedAt).getTime() : 0;
      const limit = (opts.autoMinutes ?? 0) * 60_000;
      const absentLong = absentSince !== null && now - absentSince >= limit;
      if (absentLong && opts.autoMinutes != null && deputy && canActNow(deputy)) { actor = deputy; reason = "AUTO"; }
      else if (absentLong && rules.proxyAuto && proxy && canActNow(proxy)) { actor = proxy; reason = "AUTO"; }
    }
    if (actor !== m) {
      out.set(m.userId, { role: "REPLACED", partnerUserId: actor.userId, ownerUserId: m.userId, kind: "MEMBER", reason });
      out.set(actor.userId, { role: "ACTING", partnerUserId: m.userId, ownerUserId: m.userId, kind: actor === g.deputy ? "DEPUTY" : "PROXY", reason });
    }
    for (const p of [g.deputy, g.proxy]) {
      if (p && p !== actor) out.set(p.userId, { role: "IDLE", partnerUserId: m.userId, ownerUserId: m.userId, kind: p === g.deputy ? "DEPUTY" : "PROXY" });
    }
  }
  return out;
}

/** Osoba, która w danej chwili reprezentuje miejsce członka (do panelu). */
export function representativeOf(memberUserId: string, seats: Map<string, SeatInfo>): string {
  const s = seats.get(memberUserId);
  return s?.role === "REPLACED" ? s.partnerUserId : memberUserId;
}

/** Czy osoba liczy się do składu i kworum (miejsce liczone raz: bez zastąpionego członka i osób bez reprezentacji). */
export function countsForSeat(userId: string, seats: Map<string, SeatInfo>): boolean {
  const r = seats.get(userId)?.role;
  return r !== "REPLACED" && r !== "IDLE";
}

/** Czy osoba jest przypięta do cudzego miejsca (zastępca lub upoważniony) - nie jest osobnym miejscem. */
export const isSeatAttached = (p: { deputyForUserId?: string | null; proxySeatUserId?: string | null }) => !!p.deputyForUserId || !!p.proxySeatUserId;

/** Etykieta reprezentacji do raportów jawnych: „Imię (w zastępstwie: X)” / „(z upoważnienia: X)”. */
export function seatLabel(kind: string | null | undefined, ownerName: string | null | undefined): string | null {
  if (!ownerName) return null;
  return kind === "PROXY" ? `z upoważnienia: ${ownerName}` : `w zastępstwie: ${ownerName}`;
}
