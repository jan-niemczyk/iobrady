import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { audit } from "@/lib/audit";
import { NextResponse } from "next/server";
import { z } from "zod";
import { jointLabel } from "@/lib/jointDiscussion";

/**
 * Dyskusja łączna (rozdz. 8). POST łączy punkty: prowadzącym jest pierwszy w porządku obrad,
 * zgłoszenia z list połączonych punktów trafiają na jego listę bez usuwania i bez zmiany rodzaju
 * (najpierw lista prowadzącego, potem kolejne punkty, każda we własnej kolejności).
 * DELETE rozłącza grupę; zgłoszenia zostają na liście punktu prowadzącego.
 */
const postSchema = z.object({ itemIds: z.array(z.string().max(64)).min(2).max(50) });
const deleteSchema = z.object({ leadId: z.string().max(64) });

async function operator() {
  const session = await auth();
  return session && session.user.role === "OPERATOR" ? session : null;
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await operator();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id: meetingId } = await ctx.params;
  const parsed = postSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return new NextResponse("Wybierz co najmniej dwa punkty.", { status: 400 });
  const ids = [...new Set(parsed.data.itemIds)];
  if (ids.length < 2) return new NextResponse("Wybierz co najmniej dwa punkty.", { status: 400 });

  const items = await prisma.agendaItem.findMany({ where: { meetingId, id: { in: ids } }, orderBy: { order: "asc" } });
  if (items.length !== ids.length) return new NextResponse("Punkt nie należy do posiedzenia.", { status: 400 });
  if (items.some((i) => i.status === "COMPLETED" || i.status === "SKIPPED"))
    return new NextResponse("Nie można połączyć punktu zakończonego lub pominiętego.", { status: 400 });

  const lead = items[0];
  const label = jointLabel(items.filter((i) => !i.unnumbered).map((i) => i.number));
  await prisma.$transaction(async (tx) => {
    // Punkty były w innych grupach: rozłącz tamte grupy (ich członkowie wracają do własnych list).
    const leadIdsTouched = new Set(items.map((i) => i.discussionLeadId).filter((x): x is string => !!x));
    for (const i of items) leadIdsTouched.add(i.id);
    await tx.agendaItem.updateMany({ where: { meetingId, discussionLeadId: { in: [...leadIdsTouched] }, id: { notIn: ids } }, data: { discussionLeadId: null } });

    const lists = await tx.speakerList.findMany({
      where: { agendaItemId: { in: ids } },
      include: { entries: { orderBy: { order: "asc" }, select: { id: true, entryType: true } } },
    });
    const byItem = new Map(lists.map((l) => [l.agendaItemId as string, l]));
    let target = byItem.get(lead.id);
    if (!target) {
      const tmpl = lists[0];
      target = await tx.speakerList.create({
        data: {
          meetingId, agendaItemId: lead.id,
          selfSignupEnabled: tmpl?.selfSignupEnabled ?? false,
          visibleToParticipants: tmpl?.visibleToParticipants ?? true,
          allowRegular: tmpl?.allowRegular ?? true, allowAdVocem: tmpl?.allowAdVocem ?? true, allowFormalMotion: tmpl?.allowFormalMotion ?? true,
          defaultTimeLimitSec: tmpl?.defaultTimeLimitSec ?? lead.speechLimitSec ?? null,
        },
        include: { entries: { orderBy: { order: "asc" }, select: { id: true, entryType: true } } },
      });
    }
    const ordered: { id: string; entryType: string }[] = [...target.entries];
    for (const it of items.slice(1)) {
      const l = byItem.get(it.id);
      if (l) ordered.push(...l.entries);
    }
    // Numeracja dwuetapowa (unikalność speakerListId+order): najpierw poza zakresem, potem w
    // zakresach rodzajów jak przy zapisie (wnioski formalne -2000, ad vocem -1000, zwykłe od 1).
    for (const [k, e] of ordered.entries()) await tx.speakerListEntry.update({ where: { id: e.id }, data: { speakerListId: target.id, order: 100000 + k } });
    const counter: Record<string, number> = { FORMAL_MOTION: -2000, AD_VOCEM: -1000, REGULAR: 0 };
    for (const e of ordered) {
      counter[e.entryType] = (counter[e.entryType] ?? 0) + 1;
      await tx.speakerListEntry.update({ where: { id: e.id }, data: { order: counter[e.entryType] } });
    }
    const emptied = lists.filter((l) => l.id !== target.id).map((l) => l.id);
    if (emptied.length) await tx.speakerList.deleteMany({ where: { id: { in: emptied } } });

    await tx.agendaItem.update({ where: { id: lead.id }, data: { discussionLeadId: null } });
    await tx.agendaItem.updateMany({ where: { id: { in: ids.filter((x) => x !== lead.id) } }, data: { discussionLeadId: lead.id } });
  });

  await audit({ action: "JOINT_DISCUSSION_CREATED", description: `Dyskusja łączna: ${label}`, meetingId, userId: session.user.id, metadata: { leadId: lead.id, itemIds: ids } });
  publishToMeeting(meetingId, { type: "meeting.updated" });
  publishToMeeting(meetingId, { type: "speakerlist.updated" });
  publishToMeeting(meetingId, { type: "display.changed" });
  return NextResponse.json({ ok: true, leadId: lead.id, label });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await operator();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id: meetingId } = await ctx.params;
  const parsed = deleteSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return new NextResponse("Bad request", { status: 400 });
  const r = await prisma.agendaItem.updateMany({ where: { meetingId, discussionLeadId: parsed.data.leadId }, data: { discussionLeadId: null } });
  await audit({ action: "JOINT_DISCUSSION_REMOVED", description: "Rozłączono dyskusję łączną", meetingId, userId: session.user.id, metadata: { leadId: parsed.data.leadId, items: r.count } });
  publishToMeeting(meetingId, { type: "meeting.updated" });
  publishToMeeting(meetingId, { type: "speakerlist.updated" });
  publishToMeeting(meetingId, { type: "display.changed" });
  return NextResponse.json({ ok: true });
}
