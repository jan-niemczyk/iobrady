import { prisma } from "@/lib/db";

/**
 * Możliwi odbiorcy komunikatów do prowadzącego (rozdz. 10): osoby, które w aplikacji już pełnią
 * funkcję prowadzącego posiedzenie (isChairperson) albo przewodniczącego komisji (funkcja w grupie
 * posiedzenia). Nie nadaje żadnych nowych uprawnień.
 */
export async function chairCandidates(meetingId: string) {
  const parts = await prisma.meetingParticipant.findMany({
    where: { meetingId, excludedFromMeeting: false },
    select: {
      userId: true, isChairperson: true,
      user: { select: { firstName: true, lastName: true } },
      units: { select: { functionName: true, orgUnit: { select: { name: true } } } },
    },
  });
  const out: { userId: string; name: string; role: string }[] = [];
  for (const p of parts) {
    const roles: string[] = [];
    if (p.isChairperson) roles.push("prowadzący");
    for (const u of p.units) if (u.functionName && /przewodnicz/i.test(u.functionName)) roles.push(`${u.functionName}, ${u.orgUnit.name}`);
    if (roles.length) out.push({ userId: p.userId, name: `${p.user.firstName} ${p.user.lastName}`, role: roles.join("; ") });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "pl"));
}

/** Zwolnienie komunikatów przygotowanych do punktów (po rozpoczęciu punktu lub jego grupy). */
export async function releaseItemMessages(itemIds: string[]) {
  if (!itemIds.length) return;
  await prisma.chairMessage.updateMany({ where: { agendaItemId: { in: itemIds }, releasedAt: null }, data: { releasedAt: new Date() } });
}
