import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { audit } from "@/lib/audit";
import { NextResponse } from "next/server";
import { discussionKey, groupOfItem, jointGroups, listWhere } from "@/lib/jointDiscussion";
import { releaseItemMessages } from "@/lib/chairMessages";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;

  const item = await prisma.agendaItem.findUnique({ where: { id }, include: { meeting: true } });
  if (!item) return new NextResponse("Not found", { status: 404 });
  if (item.meeting.status === "PAUSED") return new NextResponse("Posiedzenie jest odroczone. Rozpocznij kolejną część, aby wrócić do obrad.", { status: 409 });
  if (item.status === "WITHDRAWN") return new NextResponse("Punkt zdjęto z porządku obrad. Przywróć go, aby rozpocząć.", { status: 409 });

  // Jeśli aktualny "current" istnieje i to nie jest ten sam punkt - ZAMYKAMY go (COMPLETED).
  // Operator może świadomie ZAWIESIĆ punkt osobnym przyciskiem (endpoint /pause).
  await prisma.$transaction(async (tx) => {
    if (item.meeting.currentAgendaItemId && item.meeting.currentAgendaItemId !== item.id) {
      await tx.agendaItem.update({
        where: { id: item.meeting.currentAgendaItemId },
        data: { status: "COMPLETED", completedAt: new Date() },
      });
    }
    await tx.agendaItem.update({
      where: { id: item.id },
      data: {
        status: "CURRENT",
        startedAt: item.startedAt ?? new Date(),
        // Jeśli był COMPLETED, czyścimy completedAt (operator ponownie otwiera)
        completedAt: null,
        manuallyCompleted: false,
      },
    });
    await tx.meeting.update({
      where: { id: item.meetingId },
      data: { currentAgendaItemId: item.id, status: "IN_PROGRESS" },
    });

    // Zegar dyskusji w trybie "na punkt" (PER_AGENDA_ITEM, domyślny) zeruje się przy zmianie punktu
    // - łączny czas i pule klubów liczone są od nowa. Tryb "całe posiedzenie" sumuje dalej.
    // Dyskusja łączna: przejście między punktami jednej grupy nie zeruje wspólnego licznika.
    const prev = item.meeting.currentAgendaItemId
      ? await tx.agendaItem.findUnique({ where: { id: item.meeting.currentAgendaItemId }, select: { id: true, discussionLeadId: true, separateDiscussion: true } })
      : null;
    const sameDiscussion = !!prev && discussionKey(prev) === discussionKey(item);
    if (item.meeting.currentAgendaItemId !== item.id && !sameDiscussion && item.meeting.discussionClockScope === "PER_AGENDA_ITEM") {
      await tx.meeting.update({
        where: { id: item.meetingId },
        data: { discussionElapsedSec: 0, discussionRunningSince: null },
      });
      await tx.clubClock.updateMany({ where: { meetingId: item.meetingId }, data: { elapsedSec: 0 } });
    }

    // Auto-otwieranie listy mówców dla tego punktu (gdy operator włączył opcję w ustawieniach posiedzenia).
    if (item.meeting.autoOpenSpeakerList) {
      const existing = await tx.speakerList.findUnique({ where: listWhere(item) });
      if (existing) {
        await tx.speakerList.update({
          where: { id: existing.id },
          data: { selfSignupEnabled: true, visibleToParticipants: true },
        });
      } else {
        await tx.speakerList.create({
          data: {
            meetingId: item.meetingId,
            ...listWhere(item),
            defaultTimeLimitSec: item.speechLimitSec ?? null, // planowany limit punktu
            selfSignupEnabled: true,
            visibleToParticipants: true,
            allowRegular: (item.meeting as { speakerDefaultRegular?: boolean }).speakerDefaultRegular ?? true,
            allowAdVocem: (item.meeting as { speakerDefaultAdVocem?: boolean }).speakerDefaultAdVocem ?? true,
            allowFormalMotion: (item.meeting as { speakerDefaultFormalMotion?: boolean }).speakerDefaultFormalMotion ?? true,
          },
        });
      }
    }
  });

  // Komunikaty do prowadzącego przygotowane do punktu (lub do punktów jego dyskusji łącznej).
  const g = groupOfItem(await jointGroups(prisma, item.meetingId), item.id);
  await releaseItemMessages(g ? g.items.map((i) => i.id) : [item.id]);

  await audit({
    action: "AGENDA_ITEM_STARTED",
    description: `Rozpoczęto punkt ${item.number}: ${item.title}`,
    meetingId: item.meetingId,
    userId: session.user.id,
  });

  publishToMeeting(item.meetingId, { type: "agenda.changed" });
  return NextResponse.json({ ok: true });
}
