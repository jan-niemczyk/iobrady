import { auth } from "@/lib/auth";
import { isRehearsal } from "@/lib/rehearsal";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { NextResponse } from "next/server";
import { HttpError } from "@/lib/booth";
import { lockMeetingRow } from "@/lib/meetingLock";
import { evaluateAutoCloseForMeeting } from "@/lib/autoClose";
import { z } from "zod";
import { validationError } from "@/lib/http";
import { safeErrorText } from "@/lib/logSafe";

const schema = z.object({
  name: z.string().min(1).max(500).optional(),
  displayNameOverride: z.string().max(500).nullable().optional(),
  number: z.string().min(1).max(50).optional(),
  description: z.string().max(2000).nullable().optional(),
  scheduledAt: z.string().datetime().optional(),
  meetingType: z.string().max(100).nullable().optional(),
  location: z.string().max(300).nullable().optional(),
  nameInflected: z.string().max(500).nullable().optional(),
  locationInflected: z.string().max(300).nullable().optional(),
  quorumRule: z.enum(["MORE_THAN_HALF", "AT_LEAST_HALF", "PERCENTAGE", "COUNT", "CUSTOM"]).optional(),
  quorumValue: z.number().nullable().optional(),
  autoOpenSpeakerList: z.boolean().optional(),
  displaySummaryAfterClose: z.boolean().optional(),
  agendaAutoDisplayMode: z.enum(["FULL", "SINGLE"]).optional(),
  allowFormalMotionsAnytime: z.boolean().optional(),
  attendanceSelfCheckEnabled: z.boolean().optional(),
  speakerDefaultRegular: z.boolean().optional(),
  autoCloseVotes: z.boolean().optional(),
  speakerDefaultAdVocem: z.boolean().optional(),
  speakerDefaultFormalMotion: z.boolean().optional(),
  publicEnabled: z.boolean().optional(),
  /** Profil dyskusji posiedzenia (rozdz. 9); null - profil grupy albo bez profilu. */
  discussionProfileId: z.string().max(64).nullable().optional(),
});

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR")
    return new NextResponse("Unauthorized", { status: 401 });

  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(body);
  if (!parsed.success) return validationError(parsed.error);

  const data: Record<string, unknown> = {};
  if (parsed.data.name !== undefined) data.name = parsed.data.name;
  if (parsed.data.displayNameOverride !== undefined) data.displayNameOverride = parsed.data.displayNameOverride;
  if (parsed.data.number !== undefined) data.number = parsed.data.number;
  if (parsed.data.description !== undefined) data.description = parsed.data.description;
  if (parsed.data.scheduledAt !== undefined) data.scheduledAt = new Date(parsed.data.scheduledAt);
  if (parsed.data.meetingType !== undefined) data.meetingType = parsed.data.meetingType;
  if (parsed.data.location !== undefined) data.location = parsed.data.location?.trim() || null;
  if (parsed.data.nameInflected !== undefined) data.nameInflected = parsed.data.nameInflected?.trim() || null;
  if (parsed.data.locationInflected !== undefined) data.locationInflected = parsed.data.locationInflected?.trim() || null;
  if (parsed.data.quorumRule !== undefined) data.quorumRule = parsed.data.quorumRule;
  if (parsed.data.quorumValue !== undefined) data.quorumValue = parsed.data.quorumValue;
  if (parsed.data.autoOpenSpeakerList !== undefined) data.autoOpenSpeakerList = parsed.data.autoOpenSpeakerList;
  if (parsed.data.displaySummaryAfterClose !== undefined) data.displaySummaryAfterClose = parsed.data.displaySummaryAfterClose;
  if (parsed.data.agendaAutoDisplayMode !== undefined) data.agendaAutoDisplayMode = parsed.data.agendaAutoDisplayMode;
  if (parsed.data.allowFormalMotionsAnytime !== undefined) data.allowFormalMotionsAnytime = parsed.data.allowFormalMotionsAnytime;
  if (parsed.data.attendanceSelfCheckEnabled !== undefined) data.attendanceSelfCheckEnabled = parsed.data.attendanceSelfCheckEnabled;
  if (parsed.data.speakerDefaultRegular !== undefined) data.speakerDefaultRegular = parsed.data.speakerDefaultRegular;
  if (parsed.data.speakerDefaultAdVocem !== undefined) data.speakerDefaultAdVocem = parsed.data.speakerDefaultAdVocem;
  if (parsed.data.speakerDefaultFormalMotion !== undefined) data.speakerDefaultFormalMotion = parsed.data.speakerDefaultFormalMotion;
  if (parsed.data.publicEnabled !== undefined) {
    if (parsed.data.publicEnabled && (await isRehearsal(id))) return new NextResponse("Próba posiedzenia nie ma widoku publicznego.", { status: 409 });
    data.publicEnabled = parsed.data.publicEnabled;
  }
  if (parsed.data.autoCloseVotes !== undefined) data.autoCloseVotes = parsed.data.autoCloseVotes;
  if (parsed.data.discussionProfileId !== undefined) {
    if (parsed.data.discussionProfileId && !(await prisma.discussionProfile.findUnique({ where: { id: parsed.data.discussionProfileId }, select: { id: true } })))
      return new NextResponse("Nie znaleziono profilu dyskusji.", { status: 400 });
    data.discussionProfileId = parsed.data.discussionProfileId;
  }

  await prisma.meeting.update({ where: { id }, data });

  await audit({
    action: "MEETING_UPDATED",
    description: "Zmieniono dane posiedzenia",
    meetingId: id,
    userId: session.user.id,
    metadata: parsed.data,
  });

  publishToMeeting(id, { type: "meeting.updated" });

  // Włączenie automatycznego zamykania w trakcie głosowania: jeśli wszyscy już zagłosowali - zamknij teraz.
  // Wyłączenie: trwające odliczanie jest anulowane. Dotyczy wszystkich otwartych głosowań (partia komisji).
  if (parsed.data.autoCloseVotes !== undefined) {
    await evaluateAutoCloseForMeeting(id).catch((e) => console.error(`[głosowanie] automatyczne zamknięcie nieudane: ${safeErrorText(e)}`));
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR")
    return new NextResponse("Unauthorized", { status: 401 });

  const { id } = await ctx.params;
  const m = await prisma.meeting.findUnique({ where: { id } });
  if (!m) return new NextResponse("Not found", { status: 404 });

  if (m.status === "OPEN" || m.status === "IN_PROGRESS" || m.status === "PAUSED")
    return new NextResponse("Nie można usunąć trwającego posiedzenia - najpierw je zamknij.", { status: 400 });

  // H-01: pod blokadą wiersza posiedzenia (ta sama co przy otwieraniu głosowań i zmianach stanu)
  // ponownie sprawdzamy stan i brak otwartego głosowania.
  try {
    await prisma.$transaction(async (tx) => {
      await lockMeetingRow(tx, id);
      const cur = await tx.meeting.findUnique({ where: { id }, select: { status: true } });
      if (!cur) throw new HttpError(404, "Not found");
      if (cur.status === "OPEN" || cur.status === "IN_PROGRESS" || cur.status === "PAUSED")
        throw new HttpError(409, "Posiedzenie zostało właśnie otwarte - nie można go usunąć.");
      if (await tx.vote.count({ where: { meetingId: id, status: "OPEN" } }))
        throw new HttpError(409, "Trwa głosowanie - nie można usunąć posiedzenia.");
      await tx.meeting.delete({ where: { id } });
    });
  } catch (e) {
    if (e instanceof HttpError) return new NextResponse(e.message, { status: e.status });
    throw e;
  }

  await audit({
    action: "MEETING_DELETED",
    description: `Usunięto posiedzenie ${m.number}: ${m.name}`,
    userId: session.user.id,
    metadata: { meetingId: id, number: m.number, name: m.name },
  });

  return NextResponse.json({ ok: true });
}
