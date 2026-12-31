import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireFeature } from "@/lib/features";
import { canManageMeeting } from "@/lib/canManage";

const schema = z.object({ open: z.boolean() });

/**
 * POST - otwarcie albo zamknięcie zapisów do pytań przed przygotowanym głosowaniem (opcja
 * preVoteQuestions). Kolejka to zwykła lista mówców rodzaju QUESTIONS (zapis, wycofanie,
 * kolejność, czas wystąpienia). Otwarte zapisy są w posiedzeniu naraz tylko jedne.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote questions", async () => {
    const session = await auth();
    await requireFeature("preVoteQuestions");
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const v = await prisma.vote.findUnique({ where: { id }, select: { meetingId: true, status: true } });
    if (!v) throw new HttpError(404, "Nie znaleziono głosowania.");
    if (!(await canManageMeeting(session, v.meetingId))) throw new HttpError(403, "Brak uprawnień.");
    const open = parsed.data.open;
    if (open && v.status !== "READY") throw new HttpError(409, "Zapisy do pytań można otworzyć tylko przed głosowaniem.");
    await prisma.$transaction(async (tx) => {
      if (open) await tx.speakerList.updateMany({ where: { meetingId: v.meetingId, kind: "QUESTIONS", questionsOpen: true, NOT: { voteId: id } }, data: { questionsOpen: false, selfSignupEnabled: false } });
      const list = await tx.speakerList.findFirst({ where: { kind: "QUESTIONS", voteId: id }, select: { id: true } });
      if (list) await tx.speakerList.update({ where: { id: list.id }, data: { questionsOpen: open, selfSignupEnabled: open } });
      else if (open) await tx.speakerList.create({ data: {
        meetingId: v.meetingId, kind: "QUESTIONS", voteId: id, questionsOpen: true, selfSignupEnabled: true,
        allowRegular: true, allowAdVocem: false, allowFormalMotion: false, visibleToParticipants: true,
      } });
    });
    publishToMeeting(v.meetingId, { type: "speakerlist.updated" });
    publishToMeeting(v.meetingId, { type: "meeting.updated" });
    return NextResponse.json({ ok: true });
  });
}
