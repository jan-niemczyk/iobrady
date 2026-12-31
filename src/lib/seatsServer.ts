import { prisma } from "@/lib/db";
import { isEnabled } from "@/lib/features";
import { DEFAULT_ORGAN_RULES, resolveSeats, type SeatOrganRules, type SeatPerson } from "@/lib/seats";

type Db = Pick<typeof prisma, "meetingParticipant" | "meetingOrgUnit" | "orgUnit">;

const merge = (rows: SeatOrganRules[]): SeatOrganRules => rows.length === 0 ? DEFAULT_ORGAN_RULES : {
  allowDeputies: rows.some((r) => r.allowDeputies),
  allowProxies: rows.some((r) => r.allowProxies),
  proxyAuto: rows.some((r) => r.allowProxies && r.proxyAuto),
};

/**
 * Zasady organu dla miejsc posiedzenia: z grup członka w posiedzeniu, a gdy ich brak - z grup
 * posiedzenia; bez grup - domyślne (stali zastępcy tak, upoważnienia nie). Wystarczy, że
 * dopuszcza jeden z organów miejsca.
 */
export async function organRulesFor(meetingId: string, db: Db = prisma) {
  const unitCfg = { allowDeputies: true, allowProxies: true, proxyAuto: true, proxyGrantors: true, id: true } as const;
  const [links, mine] = await Promise.all([
    db.meetingOrgUnit.findMany({ where: { meetingId }, select: { orgUnit: { select: unitCfg } } }),
    db.meetingParticipant.findMany({ where: { meetingId }, select: { userId: true, units: { select: { orgUnit: { select: unitCfg } } } } }),
  ]);
  const meetingRules = merge(links.map((l) => l.orgUnit));
  const meetingGrantors = [...new Set(links.flatMap((l) => l.orgUnit.proxyGrantors))];
  const byUser = new Map(mine.map((p) => [p.userId, p.units.map((u) => u.orgUnit)]));
  const unitsOf = (userId: string) => byUser.get(userId) ?? [];
  return {
    rules: (memberUserId: string): SeatOrganRules => { const u = unitsOf(memberUserId); return u.length ? merge(u) : meetingRules; },
    grantors: (memberUserId: string): string[] => {
      const u = unitsOf(memberUserId);
      if (u.length) return [...new Set(u.filter((x) => x.allowProxies).flatMap((x) => x.proxyGrantors))];
      return links.length ? meetingGrantors : ["MEMBER"];
    },
  };
}

/**
 * Zasady miejsc posiedzenia. Moduł „Zastępstwa i upoważnienia” wyłączony: głos zostaje przy
 * członku, zastępca i upoważniony nie zyskują prawa głosu (skład się nie rozszerza).
 * Trwające głosowanie ma migawkę składu z chwili otwarcia.
 */
export async function seatRules(meetingId?: string) {
  const on = await isEnabled("deputies");
  const s = on ? await prisma.settings.findUnique({ where: { id: "singleton" }, select: { deputyAutoMinutes: true } }) : null;
  const organ = on && meetingId ? (await organRulesFor(meetingId)).rules : undefined;
  return { autoMinutes: on ? (s?.deputyAutoMinutes ?? null) : null, handover: on, organ };
}

/** Bieżące miejsca posiedzenia (jedna logika dla panelu, kworum, otwarcia głosowania i raportów). */
export async function currentSeats(people: (SeatPerson & { meetingId?: string })[]) {
  if (!people.some((p) => p.deputyForUserId || p.proxySeatUserId)) return new Map<string, never>() as ReturnType<typeof resolveSeats>;
  return resolveSeats(people, await seatRules(people[0]?.meetingId));
}
