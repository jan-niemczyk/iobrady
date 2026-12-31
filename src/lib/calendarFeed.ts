import { prisma } from "@/lib/db";
import { MeetingStatus, type Prisma } from "@prisma/client";
import { sittingsOf } from "@/lib/sittings";

export type FeedScope = "ALL" | "ORG_UNIT" | "MINE";
export const FEED_SCOPES: FeedScope[] = ["ALL", "ORG_UNIT", "MINE"];

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
/** Zawijanie linii ICS do 75 oktetów (RFC 5545). */
function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > 74) { out.push(cur); cur = " " + ch; } else cur += ch;
  }
  out.push(cur);
  return out.join("\r\n");
}

/**
 * Posiedzenia widoczne w subskrypcji - zawsze w granicach dostępu właściciela adresu:
 * operator widzi wszystkie, uczestnik swoje oraz posiedzenia opublikowane publicznie.
 * Projekty posiedzeń nie trafiają do kalendarza.
 */
export async function feedMeetings(user: { id: string; role: string }, scope: FeedScope, orgUnitId: string | null) {
  const since = new Date(Date.now() - 400 * 86400_000);
  const and: Prisma.MeetingWhereInput[] = [{ status: { not: MeetingStatus.DRAFT } }, { scheduledAt: { gte: since } }];
  if (user.role !== "OPERATOR") {
    and.push(scope === "MINE"
      ? { participants: { some: { userId: user.id } } }
      : { OR: [{ participants: { some: { userId: user.id } } }, { publicEnabled: true }] });
  } else if (scope === "MINE") and.push({ participants: { some: { userId: user.id } } });
  if (scope === "ORG_UNIT") and.push(orgUnitId ? { orgUnits: { some: { orgUnitId } } } : { id: "__none__" });
  return prisma.meeting.findMany({
    where: { AND: [...and, { isRehearsal: false }] },
    select: { id: true, number: true, name: true, scheduledAt: true, location: true, status: true, updatedAt: true },
    orderBy: { scheduledAt: "asc" },
    take: 1000,
  });
}

/**
 * Kalendarz iCalendar do subskrypcji. Każda część posiedzenia (kontynuacja) to osobne wydarzenie
 * o stałym UID, więc klient kalendarza aktualizuje termin, miejsce i odwołanie bez duplikatów.
 */
export async function buildFeedIcs(name: string, meetings: Awaited<ReturnType<typeof feedMeetings>>): Promise<string> {
  const now = new Date();
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//iOBRADY//PL", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    fold(`X-WR-CALNAME:${esc(name)}`), "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"];
  for (const m of meetings) {
    const sits = await sittingsOf(m.id);
    const rows = sits.length ? sits : [{ seq: 1, plannedAt: m.scheduledAt.toISOString(), startedAt: null, endedAt: null, location: m.location }];
    for (const s of rows) {
      const start = s.startedAt ?? s.plannedAt;
      if (!start) continue;
      const b = new Date(start);
      const e = s.endedAt ? new Date(s.endedAt) : new Date(b.getTime() + 3 * 3600_000);
      const title = `${m.number ? `${m.number} - ` : ""}${m.name}${rows.length > 1 ? ` (część ${s.seq})` : ""}`;
      lines.push("BEGIN:VEVENT", `UID:${m.id}-${s.seq}@iobrady`, `DTSTAMP:${stamp(now)}`, `LAST-MODIFIED:${stamp(m.updatedAt)}`,
        `DTSTART:${stamp(b)}`, `DTEND:${stamp(e)}`, fold(`SUMMARY:${esc(title)}`));
      const loc = s.location ?? m.location;
      if (loc) lines.push(fold(`LOCATION:${esc(loc)}`));
      lines.push(m.status === MeetingStatus.CANCELLED ? "STATUS:CANCELLED" : "STATUS:CONFIRMED");
      lines.push("END:VEVENT");
    }
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}
