import { featureGate } from "@/lib/features";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { audit } from "@/lib/audit";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { jointLabel, listWhere } from "@/lib/jointDiscussion";

/**
 * Dyskusja łączna (rozdz. 8). POST łączy punkty: wspólna lista mówców (jointLeadId = pierwszy punkt
 * w porządku obrad). Zgłoszenia z dotychczasowych list punktów i grup trafiają na nią bez usuwania
 * i bez zmiany rodzaju (każda lista we własnej kolejności, w porządku punktów).
 * PATCH { itemId, separate } - osobna dyskusja w jednym punkcie grupy (własna lista) albo powrót
 * do wspólnej. DELETE rozłącza grupę; zgłoszenia wspólnej listy trafiają na listę pierwszego punktu.
 */
const postSchema = z.object({ itemIds: z.array(z.string().max(64)).min(2).max(50) });
const deleteSchema = z.object({ leadId: z.string().max(64) });
const patchSchema = z.object({ itemId: z.string().max(64), separate: z.boolean() });

type Tx = Prisma.TransactionClient;
type Entry = { id: string; entryType: string };
const ENTRIES = { entries: { orderBy: { order: "asc" as const }, select: { id: true, entryType: true } } };

/** Przenosi zgłoszenia na listę docelową, numerując je w zakresach rodzajów jak przy zapisie. */
async function moveEntries(tx: Tx, targetId: string, ordered: Entry[]) {
  // Dwuetapowo (unikalność speakerListId+order): najpierw poza zakresem, potem właściwe numery
  // (wnioski formalne -2000, ad vocem -1000, zwykłe od 1).
  for (const [k, e] of ordered.entries()) await tx.speakerListEntry.update({ where: { id: e.id }, data: { speakerListId: targetId, order: 100000 + k } });
  const counter: Record<string, number> = { FORMAL_MOTION: -2000, AD_VOCEM: -1000, REGULAR: 0 };
  for (const e of ordered) {
    counter[e.entryType] = (counter[e.entryType] ?? 0) + 1;
    await tx.speakerListEntry.update({ where: { id: e.id }, data: { order: counter[e.entryType] } });
  }
}

/** Rozwiązuje grupę: wspólna lista przechodzi na listę pierwszego punktu (albo się z nią łączy). */
async function dissolve(tx: Tx, meetingId: string, leadId: string) {
  const joint = await tx.speakerList.findUnique({ where: { jointLeadId: leadId }, include: ENTRIES });
  if (joint) {
    const own = await tx.speakerList.findUnique({ where: { agendaItemId: leadId }, include: ENTRIES });
    if (!own) await tx.speakerList.update({ where: { id: joint.id }, data: { jointLeadId: null, agendaItemId: leadId } });
    else {
      await moveEntries(tx, own.id, [...joint.entries, ...own.entries]);
      await tx.speakerList.delete({ where: { id: joint.id } });
    }
  }
  await tx.agendaItem.updateMany({ where: { meetingId, discussionLeadId: leadId }, data: { discussionLeadId: null, separateDiscussion: false } });
}

async function operator() {
  const session = await auth();
  return session && session.user.role === "OPERATOR" ? session : null;
}

function notifyAll(meetingId: string) {
  publishToMeeting(meetingId, { type: "meeting.updated" });
  publishToMeeting(meetingId, { type: "speakerlist.updated" });
  publishToMeeting(meetingId, { type: "display.changed" });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("POST", "jointDiscussion"); if (gate) return gate;
  const session = await operator();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id: meetingId } = await ctx.params;
  const parsed = postSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return new NextResponse("Wybierz co najmniej dwa punkty.", { status: 400 });
  const ids = [...new Set(parsed.data.itemIds)];
  if (ids.length < 2) return new NextResponse("Wybierz co najmniej dwa punkty.", { status: 400 });

  const items = await prisma.agendaItem.findMany({ where: { meetingId, id: { in: ids } }, orderBy: { order: "asc" } });
  if (items.length !== ids.length) return new NextResponse("Punkt nie należy do posiedzenia.", { status: 400 });
  if (items.some((i) => i.status === "COMPLETED" || i.status === "SKIPPED" || i.status === "WITHDRAWN"))
    return new NextResponse("Nie można połączyć punktu zakończonego lub pominiętego.", { status: 400 });

  const lead = items[0];
  const label = jointLabel(items.filter((i) => !i.unnumbered).map((i) => i.number));
  await prisma.$transaction(async (tx) => {
    // Kolejność zgłoszeń: dla każdego punktu (w porządku obrad) najpierw lista jego dotychczasowej
    // grupy (raz), potem jego własna lista.
    const oldLeads = [...new Set(items.map((i) => i.discussionLeadId).filter((x): x is string => !!x))];
    const oldJoint = await tx.speakerList.findMany({ where: { jointLeadId: { in: oldLeads } }, include: ENTRIES });
    const own = await tx.speakerList.findMany({ where: { agendaItemId: { in: ids } }, include: ENTRIES });
    const sources: (typeof own)[number][] = [];
    for (const it of items) {
      const j = it.discussionLeadId ? oldJoint.find((l) => l.jointLeadId === it.discussionLeadId) : undefined;
      if (j && !sources.includes(j)) sources.push(j);
      const o = own.find((l) => l.agendaItemId === it.id);
      if (o) sources.push(o);
    }
    // Pozostali członkowie dawnych grup wracają do własnych list.
    await tx.agendaItem.updateMany({ where: { meetingId, discussionLeadId: { in: oldLeads }, id: { notIn: ids } }, data: { discussionLeadId: null, separateDiscussion: false } });

    const tmpl = sources[0];
    const target = await tx.speakerList.create({
      data: {
        meetingId, jointLeadId: `tmp-${lead.id}`,
        selfSignupEnabled: sources.some((l) => l.selfSignupEnabled),
        visibleToParticipants: tmpl?.visibleToParticipants ?? true,
        allowRegular: tmpl?.allowRegular ?? true, allowAdVocem: tmpl?.allowAdVocem ?? true, allowFormalMotion: tmpl?.allowFormalMotion ?? true,
        defaultTimeLimitSec: tmpl?.defaultTimeLimitSec ?? lead.speechLimitSec ?? null,
      },
    });
    await moveEntries(tx, target.id, sources.flatMap((l) => l.entries));
    if (sources.length) await tx.speakerList.deleteMany({ where: { id: { in: sources.map((l) => l.id) } } });
    await tx.speakerList.update({ where: { id: target.id }, data: { jointLeadId: lead.id } });
    await tx.agendaItem.updateMany({ where: { id: { in: ids } }, data: { discussionLeadId: lead.id, separateDiscussion: false } });
  });

  await audit({ action: "JOINT_DISCUSSION_CREATED", description: `Dyskusja łączna: ${label}`, meetingId, userId: session.user.id, metadata: { leadId: lead.id, itemIds: ids } });
  notifyAll(meetingId);
  return NextResponse.json({ ok: true, leadId: lead.id, label });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("PATCH", "jointDiscussion"); if (gate) return gate;
  const session = await operator();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id: meetingId } = await ctx.params;
  const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return new NextResponse("Bad request", { status: 400 });
  const item = await prisma.agendaItem.findFirst({ where: { id: parsed.data.itemId, meetingId } });
  if (!item || !item.discussionLeadId) return new NextResponse("Punkt nie należy do dyskusji łącznej.", { status: 400 });
  const speaking = await prisma.speakerListEntry.findFirst({ where: { list: listWhere(item), status: "SPEAKING" }, select: { id: true } });
  if (speaking) return new NextResponse("Trwa wystąpienie - zakończ je przed zmianą dyskusji.", { status: 409 });
  await prisma.agendaItem.update({ where: { id: item.id }, data: { separateDiscussion: parsed.data.separate } });
  await audit({
    action: "JOINT_DISCUSSION_CHANGED",
    description: `${parsed.data.separate ? "Osobna dyskusja" : "Powrót do dyskusji łącznej"} w punkcie ${item.unnumbered ? item.title : item.number}`,
    meetingId, userId: session.user.id, metadata: { agendaItemId: item.id, separate: parsed.data.separate },
  });
  notifyAll(meetingId);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("DELETE", "jointDiscussion"); if (gate) return gate;
  const session = await operator();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id: meetingId } = await ctx.params;
  const parsed = deleteSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return new NextResponse("Bad request", { status: 400 });
  await prisma.$transaction((tx) => dissolve(tx, meetingId, parsed.data.leadId));
  await audit({ action: "JOINT_DISCUSSION_REMOVED", description: "Rozłączono dyskusję łączną", meetingId, userId: session.user.id, metadata: { leadId: parsed.data.leadId } });
  notifyAll(meetingId);
  return NextResponse.json({ ok: true });
}
