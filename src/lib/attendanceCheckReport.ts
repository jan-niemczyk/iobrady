import { prisma } from "@/lib/db";
import { comparePl } from "@/lib/sortPl";
import { formatPlDate } from "@/lib/meetingName";

/** Dane raportu jednego zamkniętego sprawdzenia obecności (bez decyzji o kworum). */
export async function checkReportData(meetingId: string, checkId: string | null) {
  let id = checkId;
  if (!id) {
    const last = await prisma.attendanceCheck.findFirst({ where: { meetingId, status: "CLOSED" }, orderBy: { closedAt: "desc" }, select: { id: true } });
    if (!last) return null;
    id = last.id;
  }
  const [check, meeting, settings] = await Promise.all([
    prisma.attendanceCheck.findUnique({ where: { id }, include: { entries: true } }),
    prisma.meeting.findUnique({ where: { id: meetingId }, select: { name: true, number: true, scheduledAt: true } }),
    prisma.settings.findUnique({ where: { id: "singleton" }, select: { groupsEnabled: true, organizationName: true } }),
  ]);
  if (!check || check.meetingId !== meetingId || !meeting) return null;
  const groupsEnabled = settings?.groupsEnabled === true;
  const kindLabel = check.kind === "QUORUM_VOTE" ? "Głosowanie kworum" : check.kind === "INCREMENTAL" ? "Korekta obecności" : "Sprawdzenie obecności";
  const byName = (a: { lastName: string; firstName: string }, b: { lastName: string; firstName: string }) => comparePl(a.lastName, b.lastName) || comparePl(a.firstName, b.firstName);
  const present = check.entries.filter((e) => e.present)
    .map((e) => ({ lastName: e.lastName, firstName: e.firstName, groupShort: groupsEnabled ? e.clubShort : null, markedAt: e.markedAt?.toISOString() ?? null }))
    .sort(byName);
  const absent = check.entries.filter((e) => !e.present)
    .map((e) => ({ lastName: e.lastName, firstName: e.firstName, groupShort: groupsEnabled ? e.clubShort : null }))
    .sort(byName);
  const when = check.closedAt ?? check.startedAt;
  return {
    checkId: id,
    organization: settings?.organizationName ?? "",
    meetingName: meeting.name,
    meetingNumber: meeting.number,
    dateText: formatPlDate(meeting.scheduledAt) ?? "",
    kindLabel,
    timeText: when.toLocaleString("pl-PL", { timeZone: "Europe/Warsaw", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }),
    presentCount: present.length,
    absentCount: absent.length,
    eligibleCount: check.entries.length,
    groupsEnabled,
    present,
    absent,
  };
}
