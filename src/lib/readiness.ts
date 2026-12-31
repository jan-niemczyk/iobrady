import fs from "fs/promises";
import path from "path";
import { prisma } from "@/lib/db";
import { ATTACHMENTS_DIR } from "@/lib/attachments";
import { checkVoteScope } from "@/lib/voteScope";
import { getOnlineGlobalIds, getOnlineUserIds } from "@/lib/events";

/**
 * Rozdz. 21: gotowość posiedzenia. Zbiera niekompletne konfiguracje głosowań, niezgodności grup,
 * brakujące materiały, konta i stan połączeń uczestników. Niczego nie zmienia.
 * Połączenie to stan techniczny - nie jest obecnością w posiedzeniu.
 */
export type ReadinessLevel = "error" | "warning";
export interface ReadinessIssue { area: "Głosowania" | "Materiały" | "Skład" | "Połączenia"; level: ReadinessLevel; text: string; href?: string }
export interface Readiness { issues: ReadinessIssue[]; counts: { votes: number; items: number; participants: number; voters: number; connected: number } }

export async function meetingReadiness(meetingId: string): Promise<Readiness | null> {
  const meeting = await prisma.meeting.findUnique({
    where: { id: meetingId },
    select: {
      id: true, status: true,
      agenda: { orderBy: { order: "asc" }, select: { id: true, number: true, title: true, unnumbered: true, resolutionDraftId: true } },
      votes: { where: { status: { in: ["DRAFT", "READY"] } }, orderBy: { createdAt: "asc" }, select: { id: true, title: true, status: true, type: true, _count: { select: { options: true } } } },
      attachments: { select: { id: true, fileName: true, storedName: true, agendaItemId: true, visibleToParticipants: true } },
      participants: { select: { userId: true, hasVotingRight: true, isInvitedGuest: true, isChairperson: true, excludedFromMeeting: true, user: { select: { firstName: true, lastName: true, active: true } } } },
    },
  });
  if (!meeting) return null;
  const issues: ReadinessIssue[] = [];
  const panel = `/meetings/${meetingId}`;
  const itemLabel = (a: { number: string; title: string; unnumbered: boolean }) => (a.unnumbered || !a.number ? a.title : `pkt ${a.number}. ${a.title}`);

  // Głosowania przygotowane: zakres grup i uprawnieni (ta sama kontrola co przed otwarciem).
  for (const v of meeting.votes) {
    if (v.status === "DRAFT") { issues.push({ area: "Głosowania", level: "warning", text: `„${v.title}”: szkic, nie jest przygotowane do uruchomienia.`, href: panel }); continue; }
    if ((v.type === "LIST" || v.type === "PACKAGE") && v._count.options === 0)
      issues.push({ area: "Głosowania", level: "error", text: `„${v.title}”: brak ${v.type === "LIST" ? "kandydatur" : "pozycji pakietu"}.`, href: panel });
    const c = await checkVoteScope(v.id);
    for (const i of c?.issues ?? []) issues.push({ area: "Głosowania", level: i.level, text: `„${v.title}”: ${i.text}`, href: panel });
  }

  // Materiały: punkt z projektem uchwały bez materiału dla uczestników; plik zapisany, ale niedostępny na dysku.
  if (!meeting.agenda.length) issues.push({ area: "Materiały", level: "warning", text: "Porządek obrad jest pusty.", href: `${panel}/agenda` });
  for (const a of meeting.agenda) {
    if (a.resolutionDraftId && !meeting.attachments.some((f) => f.agendaItemId === a.id && f.visibleToParticipants))
      issues.push({ area: "Materiały", level: "warning", text: `${itemLabel(a)}: projekt uchwały bez materiału dla uczestników.`, href: `${panel}/agenda` });
  }
  const missing = (await Promise.all(meeting.attachments.map(async (f) => ((await fs.stat(path.join(ATTACHMENTS_DIR, f.storedName)).catch(() => null)) ? null : f)))).filter((f): f is NonNullable<typeof f> => !!f);
  for (const f of missing) issues.push({ area: "Materiały", level: "error", text: `Brak pliku na serwerze: ${f.fileName}.`, href: `${panel}/agenda` });

  // Skład: uprawnieni, prowadzący, konta.
  const members = meeting.participants.filter((p) => !p.excludedFromMeeting);
  const voters = members.filter((p) => p.hasVotingRight && !p.isInvitedGuest);
  if (!voters.length) issues.push({ area: "Skład", level: "error", text: "Brak uczestników z prawem głosu.", href: `${panel}/participants` });
  if (!members.some((p) => p.isChairperson)) issues.push({ area: "Skład", level: "warning", text: "Nie wskazano przewodniczącego posiedzenia.", href: `${panel}/participants` });
  const inactive = members.filter((p) => !p.user.active);
  if (inactive.length) issues.push({ area: "Skład", level: "error", text: `Konto nieaktywne: ${inactive.map((p) => `${p.user.firstName} ${p.user.lastName}`).join(", ")}.`, href: "/participants" });

  // Połączenia: kto z uprawnionych nie ma teraz połączenia z aplikacją (nie oznacza nieobecności).
  const online = new Set([...getOnlineUserIds(meetingId), ...getOnlineGlobalIds()]);
  const offline = voters.filter((p) => !online.has(p.userId));
  if (offline.length)
    issues.push({ area: "Połączenia", level: "warning", text: `Bez połączenia z aplikacją (${offline.length}): ${offline.map((p) => `${p.user.lastName} ${p.user.firstName}`).sort((a, b) => a.localeCompare(b, "pl")).join(", ")}.` });

  return {
    issues,
    counts: { votes: meeting.votes.length, items: meeting.agenda.length, participants: members.length, voters: voters.length, connected: voters.length - offline.length },
  };
}
