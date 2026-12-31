import { auth } from "@/lib/auth";
import { isRehearsal } from "@/lib/rehearsal";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { audit } from "@/lib/audit";
import { NextResponse } from "next/server";
import { z } from "zod";
import { validationError } from "@/lib/http";

const schema = z.object({
  number: z.string().max(20).optional().default(""),
  title: z.string().min(1).max(5000),
  description: z.string().max(2000).optional().nullable(),
  presenter: z.string().max(200).optional().nullable(),
  committee: z.string().max(300).optional().nullable(),
  proposer: z.string().max(300).optional().nullable(),
  isSubItem: z.boolean().optional(),
  unnumbered: z.boolean().optional(),
  speechLimitSec: z.number().int().min(0).max(36000).nullable().optional(),
  resolutionDraftId: z.string().max(64).nullable().optional(),
  discussionProfileId: z.string().max(64).nullable().optional(),
  /** jeśli podane - wstaw za tym punktem; w przeciwnym razie dodaj na końcu */
  insertAfterOrder: z.number().int().optional().nullable(),
}).refine((d) => d.unnumbered || (d.number && d.number.trim().length > 0), {
  message: "Numer jest wymagany dla numerowanego punktu",
  path: ["number"],
});

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR")
    return new NextResponse("Unauthorized", { status: 401 });

  const { id: meetingId } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(body);
  if (!parsed.success) return validationError(parsed.error);

  const d = parsed.data;
  // Próba posiedzenia: punkt bez powiązania z projektem uchwały (rejestry bez zmian).
  if (d.resolutionDraftId && (await isRehearsal(meetingId))) d.resolutionDraftId = null;

  const last = await prisma.agendaItem.findFirst({
    where: { meetingId },
    orderBy: { order: "desc" },
  });
  const nextOrder = d.insertAfterOrder == null
    ? (last?.order ?? 0) + 1
    : d.insertAfterOrder + 1;

  await prisma.$transaction(async (tx) => {
    // jeśli wstawiamy w środku - przesuń pozostałe pozycje
    if (d.insertAfterOrder != null) {
      // pojedynczo i malejąco - masowe order + 1 łamało unikalny indeks (meetingId, order)
      const later = await tx.agendaItem.findMany({
        where: { meetingId, order: { gte: nextOrder } },
        orderBy: { order: "desc" },
        select: { id: true, order: true },
      });
      for (const it of later) {
        await tx.agendaItem.update({ where: { id: it.id }, data: { order: it.order + 1 } });
      }
    }
    await tx.agendaItem.create({
      data: {
        meetingId,
        order: nextOrder,
        number: d.unnumbered ? "" : d.number,
        title: d.title,
        description: d.description ?? null,
        presenter: d.presenter ?? null,
        committee: d.committee ?? null,
        proposer: d.proposer ?? null,
        isSubItem: d.isSubItem ?? false,
        unnumbered: d.unnumbered ?? false,
        speechLimitSec: d.speechLimitSec ?? null,
        discussionProfileId: d.discussionProfileId && (await tx.discussionProfile.findUnique({ where: { id: d.discussionProfileId }, select: { id: true } })) ? d.discussionProfileId : null,
        resolutionDraftId: d.resolutionDraftId && (await tx.resolutionDraft.findUnique({ where: { id: d.resolutionDraftId }, select: { id: true } })) ? d.resolutionDraftId : null,
      },
    });
  });

  await audit({
    action: "AGENDA_ITEM_STARTED",
    description: `Dodano punkt ${d.number}: ${d.title}`,
    meetingId, userId: session.user.id,
    metadata: { kind: "added" },
  });

  publishToMeeting(meetingId, { type: "agenda.changed" });
  return NextResponse.json({ ok: true });
}
