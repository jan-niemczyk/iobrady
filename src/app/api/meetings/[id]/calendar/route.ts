import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { sittingsOf } from "@/lib/sittings";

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
 * GET - terminy posiedzenia w formacie iCalendar: każda część (rozdz. 5) jako osobne wydarzenie
 * o stałym UID, więc ponowny import aktualizuje kalendarz po odroczeniu lub zmianie terminu.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const m = await prisma.meeting.findUnique({ where: { id }, select: { id: true, number: true, name: true, scheduledAt: true, location: true, status: true } });
  if (!m) return new NextResponse("Not found", { status: 404 });
  if (session.user.role !== "OPERATOR") {
    const p = await prisma.meetingParticipant.findFirst({ where: { meetingId: id, userId: session.user.id }, select: { id: true } });
    if (!p) return new NextResponse("Not found", { status: 404 });
  }
  const sits = await sittingsOf(id);
  const rows = sits.length ? sits : [{ seq: 1, plannedAt: m.scheduledAt.toISOString(), startedAt: null, endedAt: null, location: m.location, endKind: null }];
  const now = new Date();
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//iOBRADY//PL", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  for (const s of rows) {
    const start = s.startedAt ?? s.plannedAt;
    if (!start) continue;
    const b = new Date(start);
    const e = s.endedAt ? new Date(s.endedAt) : new Date(b.getTime() + 3 * 3600_000);
    const title = `${m.number ? `${m.number} - ` : ""}${m.name}${rows.length > 1 ? ` (część ${s.seq})` : ""}`;
    lines.push("BEGIN:VEVENT", `UID:${m.id}-${s.seq}@iobrady`, `DTSTAMP:${stamp(now)}`, `SEQUENCE:${Math.floor(now.getTime() / 60000) % 2147483647}`,
      `DTSTART:${stamp(b)}`, `DTEND:${stamp(e)}`, fold(`SUMMARY:${esc(title)}`));
    const loc = s.location ?? m.location;
    if (loc) lines.push(fold(`LOCATION:${esc(loc)}`));
    if (m.status === "CANCELLED") lines.push("STATUS:CANCELLED");
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return new NextResponse(lines.join("\r\n") + "\r\n", {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="posiedzenie-${(m.number || m.id).replace(/[^\p{L}\p{N}_-]+/gu, "-")}.ics"`,
      "Cache-Control": "no-store",
    },
  });
}
