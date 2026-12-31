import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/booth";
import { audit } from "@/lib/audit";
import { organRulesFor } from "@/lib/seatsServer";
import { resolveSeats, seatGroups, SEAT_RESTRICTIONS, type SeatRestriction } from "@/lib/seats";
import { getOnlineGlobalIds, getOnlineUserIds } from "@/lib/events";
import { isEnabled } from "@/lib/features";

/**
 * Zarządzanie miejscem członka w posiedzeniu (etap 3/8): stały zastępca, upoważnienie na posiedzenie,
 * ręczny wybór reprezentanta i ograniczenia praw. Jedno miejsce - jedna osoba głosująca; bez cykli,
 * wzajemnych zastępstw, łańcuchów i osób przypiętych do dwóch miejsc. Zmiany w trakcie głosowania
 * obowiązują od następnego (migawka przy otwarciu). Historia: dziennik SEAT_CHANGED.
 */

export const RESTRICTION_KEYS = SEAT_RESTRICTIONS.map(([k]) => k);
export const GRANTOR_KINDS = ["MEMBER", "DEPUTY", "ENTITY"] as const;
export type GrantorKind = (typeof GRANTOR_KINDS)[number];
export const GRANTOR_LABEL: Record<GrantorKind, string> = { MEMBER: "członek", DEPUTY: "zastępca", ENTITY: "reprezentowany podmiot" };

const nameOf = (u: { firstName: string; lastName: string } | null | undefined) => (u ? `${u.firstName} ${u.lastName}` : "");

async function participants(meetingId: string) {
  return prisma.meetingParticipant.findMany({
    where: { meetingId },
    include: { attendance: true, user: { select: { firstName: true, lastName: true, email: true, role: true } } },
  });
}
type Row = Awaited<ReturnType<typeof participants>>[number];

/** Miejsce członka (wiersz właściciela) albo 400/404. */
function seatOwner(rows: Row[], memberUserId: string): Row {
  const m = rows.find((r) => r.userId === memberUserId);
  if (!m) throw new HttpError(404, "Nie znaleziono członka w posiedzeniu.");
  if (m.deputyForUserId || m.proxySeatUserId) throw new HttpError(409, "Wskazana osoba reprezentuje inne miejsce - nie jest właścicielem miejsca.");
  if (m.isInvitedGuest) throw new HttpError(400, "Gość nie ma miejsca członka.");
  return m;
}

async function openVoteId(meetingId: string) {
  return (await prisma.vote.findFirst({ where: { meetingId, status: "OPEN" }, select: { id: true } }))?.id ?? null;
}

async function log(meetingId: string, userId: string, description: string, metadata: Record<string, unknown>) {
  await audit({ action: "SEAT_CHANGED", description, meetingId, userId, metadata });
}

/** Po cofnięciu: osoba zostaje w posiedzeniu bez prawa głosu (zachowana rzeczywista obecność i historia). */
const REVOKED = { proxySeatUserId: null, proxyReplacesUserId: null, proxyGrantorKind: null, proxyGrantorUserId: null, hasVotingRight: false, isInvitedGuest: true, seatRestrictions: [] };

export async function requireSeatsModule() {
  if (!(await isEnabled("deputies"))) throw new HttpError(403, "Funkcja „Zastępstwa i upoważnienia” jest wyłączona.");
}

/** Walidacja stałego zastępcy w posiedzeniu (wywoływana z PATCH uczestnika). */
export async function validateDeputy(meetingId: string, deputyMpId: string, memberUserId: string) {
  const rows = await participants(meetingId);
  const d = rows.find((r) => r.id === deputyMpId);
  if (!d) throw new HttpError(404, "Not found");
  if (memberUserId === d.userId) throw new HttpError(400, "Osoba nie może zastępować samej siebie.");
  const m = rows.find((r) => r.userId === memberUserId);
  if (!m || m.isInvitedGuest) throw new HttpError(400, "Zastępować można członka tego posiedzenia.");
  if (m.deputyForUserId || m.proxySeatUserId) throw new HttpError(409, "Wskazana osoba sama jest zastępcą.");
  if (rows.some((r) => r.deputyForUserId === memberUserId && r.id !== deputyMpId)) throw new HttpError(409, "To miejsce ma już zastępcę.");
  if (rows.some((r) => (r.deputyForUserId === d.userId || r.proxySeatUserId === d.userId))) throw new HttpError(409, "Ta osoba ma własnego zastępcę.");
  if (d.proxySeatUserId) throw new HttpError(409, "Ta osoba jest upoważniona do innego miejsca.");
  if (d.isInvitedGuest) throw new HttpError(400, "Gość nie może być zastępcą.");
  const organ = await organRulesFor(meetingId);
  if (!organ.rules(memberUserId).allowDeputies) throw new HttpError(409, "Organ tego miejsca nie dopuszcza stałych zastępców.");
}

export interface ProxyInput {
  memberUserId: string;
  person: { userId: string } | { firstName: string; lastName: string; email: string };
  replacesUserId?: string | null;
  grantorKind: GrantorKind;
  restrictions?: SeatRestriction[];
}

/** Upoważnienie na posiedzenie: dodanie albo zmiana (jedno na miejsce). Zwraca hasło nowej osoby (jednorazowo). */
export async function setProxy(meetingId: string, input: ProxyInput, actorId: string, createUser: (p: { firstName: string; lastName: string; email: string }) => Promise<{ id: string; password: string }>) {
  await requireSeatsModule();
  const rows = await participants(meetingId);
  const m = seatOwner(rows, input.memberUserId);
  const organ = await organRulesFor(meetingId);
  if (!organ.rules(m.userId).allowProxies) throw new HttpError(409, "Organ tego miejsca nie dopuszcza upoważnień.");
  if (!organ.grantors(m.userId).includes(input.grantorKind)) throw new HttpError(409, `Organ nie dopuszcza upoważnienia udzielanego przez: ${GRANTOR_LABEL[input.grantorKind]}.`);
  const deputy = rows.find((r) => r.deputyForUserId === m.userId) ?? null;
  const replaces = input.replacesUserId ?? m.userId;
  if (replaces !== m.userId && replaces !== deputy?.userId) throw new HttpError(400, "Upoważniony zastępuje członka albo jego stałego zastępcę.");
  if (input.grantorKind === "DEPUTY" && !deputy) throw new HttpError(400, "Miejsce nie ma stałego zastępcy.");
  if (input.grantorKind === "ENTITY" && !m.representedEntity?.trim()) throw new HttpError(400, "Miejsce nie ma reprezentowanego podmiotu.");
  const grantorUserId = input.grantorKind === "MEMBER" ? m.userId : input.grantorKind === "DEPUTY" ? deputy!.userId : null;

  let password: string | null = null;
  let userId: string;
  if ("userId" in input.person) {
    userId = input.person.userId;
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { active: true, role: true } });
    if (!u || !u.active) throw new HttpError(404, "Nie znaleziono aktywnego konta.");
  } else {
    const exists = await prisma.user.findUnique({ where: { email: input.person.email.toLowerCase() }, select: { id: true } });
    if (exists) throw new HttpError(409, "Konto z tym adresem e-mail już istnieje - wybierz istniejącą osobę.");
    const created = await createUser(input.person);
    userId = created.id; password = created.password;
  }
  if (userId === m.userId || userId === deputy?.userId) throw new HttpError(409, "Członek i jego zastępca nie mogą być upoważnieni do własnego miejsca.");
  const current = rows.find((r) => r.proxySeatUserId === m.userId) ?? null;
  const existing = rows.find((r) => r.userId === userId);
  if (existing && existing.id !== current?.id) {
    // Bez łańcuchów i dwóch miejsc: osoba nie może być członkiem z miejscem, zastępcą ani upoważnionym gdzie indziej.
    if (existing.deputyForUserId || existing.proxySeatUserId) throw new HttpError(409, "Ta osoba reprezentuje już inne miejsce.");
    if (!existing.isInvitedGuest && (existing.hasVotingRight || rows.some((r) => r.deputyForUserId === userId || r.proxySeatUserId === userId)))
      throw new HttpError(409, "Ta osoba ma własne miejsce w tym posiedzeniu.");
  }
  const restrictions = [...new Set(input.restrictions ?? [])];
  const data = {
    proxySeatUserId: m.userId, proxyReplacesUserId: replaces, proxyGrantorKind: input.grantorKind, proxyGrantorUserId: grantorUserId,
    seatRestrictions: restrictions, hasVotingRight: !restrictions.includes("VOTE"), isInvitedGuest: false, isChairperson: false,
  };
  await prisma.$transaction(async (tx) => {
    if (current && current.userId !== userId) {
      await tx.meetingParticipant.update({ where: { id: current.id }, data: REVOKED });
      if (m.seatActiveUserId === current.userId) await tx.meetingParticipant.update({ where: { id: m.id }, data: { seatActiveUserId: null } });
    }
    if (existing) await tx.meetingParticipant.update({ where: { id: existing.id }, data });
    else await tx.meetingParticipant.create({ data: { meetingId, userId, ...data } });
  });
  const who = await prisma.user.findUnique({ where: { id: userId }, select: { firstName: true, lastName: true } });
  await log(meetingId, actorId, `${current ? "Zmieniono" : "Dodano"} upoważnienie: ${nameOf(who)} - miejsce ${nameOf(m.user)}`, {
    member: m.userId, proxy: userId, replaces, grantorKind: input.grantorKind, grantor: grantorUserId, restrictions, previous: current?.userId ?? null,
  });
  return { userId, password, fromNextVote: !!(await openVoteId(meetingId)) };
}

/** Cofnięcie upoważnienia: osoba przestaje reprezentować miejsce (konto zostaje). */
export async function revokeProxy(meetingId: string, memberUserId: string, actorId: string) {
  const rows = await participants(meetingId);
  const m = seatOwner(rows, memberUserId);
  const current = rows.find((r) => r.proxySeatUserId === m.userId);
  if (!current) throw new HttpError(404, "To miejsce nie ma upoważnienia.");
  await prisma.$transaction(async (tx) => {
    await tx.meetingParticipant.update({ where: { id: current.id }, data: REVOKED });
    if (m.seatActiveUserId === current.userId) await tx.meetingParticipant.update({ where: { id: m.id }, data: { seatActiveUserId: null } });
  });
  await log(meetingId, actorId, `Cofnięto upoważnienie: ${nameOf(current.user)} - miejsce ${nameOf(m.user)}`, { member: m.userId, proxy: current.userId });
  return { fromNextVote: !!(await openVoteId(meetingId)) };
}

/** Ręczny wybór reprezentanta (null - automatycznie). Potwierdza operator w interfejsie, bez uzasadnienia. */
export async function setActive(meetingId: string, memberUserId: string, activeUserId: string | null, actorId: string) {
  const rows = await participants(meetingId);
  const m = seatOwner(rows, memberUserId);
  if (activeUserId && activeUserId !== m.userId) {
    await requireSeatsModule();
    const p = rows.find((r) => r.userId === activeUserId && (r.deputyForUserId === m.userId || r.proxySeatUserId === m.userId));
    if (!p) throw new HttpError(400, "Reprezentantem może być członek, jego zastępca albo osoba upoważniona do tego miejsca.");
    const organ = (await organRulesFor(meetingId)).rules(m.userId);
    if (p.deputyForUserId && !organ.allowDeputies) throw new HttpError(409, "Organ nie dopuszcza stałych zastępców.");
    if (p.proxySeatUserId && !organ.allowProxies) throw new HttpError(409, "Organ nie dopuszcza upoważnień.");
    if (!p.hasVotingRight || p.excludedFromMeeting || p.seatRestrictions.includes("VOTE")) throw new HttpError(409, "Ta osoba nie ma prawa głosu w tym posiedzeniu.");
  }
  await prisma.meetingParticipant.update({ where: { id: m.id }, data: { seatActiveUserId: activeUserId } });
  const who = activeUserId ? rows.find((r) => r.userId === activeUserId) : null;
  await log(meetingId, actorId, activeUserId === null ? `Reprezentacja automatyczna - miejsce ${nameOf(m.user)}`
    : `Głos z miejsca ${nameOf(m.user)}: ${nameOf(who?.user)}`, { member: m.userId, active: activeUserId });
  return { fromNextVote: !!(await openVoteId(meetingId)) };
}

/** Ograniczenia praw zastępcy albo upoważnionego (domyślnie pełne prawa zastępowanej osoby). */
export async function setRestrictions(meetingId: string, userId: string, restrictions: SeatRestriction[], actorId: string) {
  const rows = await participants(meetingId);
  const p = rows.find((r) => r.userId === userId);
  if (!p || !(p.deputyForUserId || p.proxySeatUserId)) throw new HttpError(400, "Ograniczenia dotyczą zastępcy albo osoby upoważnionej.");
  const list = [...new Set(restrictions)];
  await prisma.meetingParticipant.update({ where: { id: p.id }, data: { seatRestrictions: list, ...(p.proxySeatUserId ? { hasVotingRight: !list.includes("VOTE") } : {}) } });
  const owner = rows.find((r) => r.userId === (p.deputyForUserId ?? p.proxySeatUserId));
  if (owner?.seatActiveUserId === userId && list.includes("VOTE")) await prisma.meetingParticipant.update({ where: { id: owner.id }, data: { seatActiveUserId: null } });
  await log(meetingId, actorId, `Prawa: ${nameOf(p.user)} - ${list.length ? `bez: ${list.map((k) => SEAT_RESTRICTIONS.find(([x]) => x === k)?.[1]).join(", ")}` : "pełne"}`, { userId, restrictions: list });
  return { fromNextVote: !!(await openVoteId(meetingId)) };
}

export async function setEntity(meetingId: string, memberUserId: string, entity: string | null, actorId: string) {
  const rows = await participants(meetingId);
  const m = seatOwner(rows, memberUserId);
  await prisma.meetingParticipant.update({ where: { id: m.id }, data: { representedEntity: entity?.trim() || null } });
  await log(meetingId, actorId, `Reprezentowany podmiot miejsca ${nameOf(m.user)}: ${entity?.trim() || "brak"}`, { member: m.userId, entity: entity?.trim() || null });
}

/** Przegląd miejsc posiedzenia do rozwijanego wiersza „Zastępstwa i upoważnienia”. */
export async function seatsOverview(meetingId: string) {
  const rows = await participants(meetingId);
  const organ = await organRulesFor(meetingId);
  const on = await isEnabled("deputies");
  const s = on ? await prisma.settings.findUnique({ where: { id: "singleton" }, select: { deputyAutoMinutes: true } }) : null;
  const seats = resolveSeats(rows, { autoMinutes: on ? (s?.deputyAutoMinutes ?? null) : null, handover: on, organ: organ.rules });
  const groups = new Map(seatGroups(rows).map((g) => [g.member.userId, g]));
  const online = new Set([...getOnlineUserIds(meetingId), ...getOnlineGlobalIds()]);
  const person = (r: Row | null | undefined) => r ? {
    userId: r.userId, name: nameOf(r.user), present: r.attendance?.status === "PRESENT",
    connected: online.has(r.userId), restrictions: r.seatRestrictions, hasVotingRight: r.hasVotingRight, excluded: r.excludedFromMeeting,
  } : null;
  const members = rows.filter((r) => !r.deputyForUserId && !r.proxySeatUserId && !r.isInvitedGuest);
  const history = await prisma.auditLog.findMany({ where: { meetingId, action: "SEAT_CHANGED" }, orderBy: { createdAt: "desc" }, take: 200, include: { user: { select: { firstName: true, lastName: true } } } });
  return {
    enabled: on,
    seats: members.map((m) => {
      const g = groups.get(m.userId);
      const proxy = g?.proxy ?? null;
      const rules = organ.rules(m.userId);
      const actor = seats.get(m.userId)?.role === "REPLACED" ? seats.get(m.userId)!.partnerUserId : m.userId;
      return {
        member: person(m),
        representedEntity: m.representedEntity,
        deputy: person(g?.deputy ?? null),
        proxy: proxy ? {
          ...person(proxy)!,
          replacesUserId: proxy.proxyReplacesUserId, grantorKind: proxy.proxyGrantorKind, grantorUserId: proxy.proxyGrantorUserId,
          grantorName: proxy.proxyGrantorKind === "ENTITY" ? (m.representedEntity ?? "") : nameOf(rows.find((r) => r.userId === proxy.proxyGrantorUserId)?.user),
          replacesName: nameOf(rows.find((r) => r.userId === proxy.proxyReplacesUserId)?.user),
        } : null,
        manualUserId: m.seatActiveUserId,
        actingUserId: actor,
        actingReason: seats.get(actor)?.reason ?? null,
        rules: { ...rules, grantors: organ.grantors(m.userId) },
      };
    }),
    history: history.map((h) => {
      const md = (h.metadata ?? {}) as { member?: string; userId?: string };
      const member = md.member ?? rows.find((r) => r.userId === md.userId)?.deputyForUserId ?? rows.find((r) => r.userId === md.userId)?.proxySeatUserId ?? null;
      return { at: h.createdAt.toISOString(), description: h.description, by: nameOf(h.user), member };
    }),
  };
}
