import { requireFeature } from "@/lib/features";
import { blockVotes, writeBlockOrder } from "@/lib/voteBlocks";
const seriesFeature = (kind: string) => (kind === "ELECTION" ? "elections" : "voteBlocks") as "elections" | "voteBlocks";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { seriesElection } from "@/lib/voteSeries";

const patchSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  seats: z.number().int().min(1).max(500).optional(),
  advanceRule: z.enum(["ALL", "DROP_LAST", "TOP"]).optional(),
  advanceTop: z.number().int().min(1).max(500).nullable().optional(),
  withdrawn: z.array(z.string().max(1000)).max(500).optional(),
  /** Pełny nowy skład i kolejność serii. Przeprowadzone głosowania zostają na swoich miejscach. */
  voteIds: z.array(z.string().max(64)).min(1).max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  /** Blok w trakcie prowadzenia: świadome włączenie zmiany kolejności. */
  reorderUnlocked: z.boolean().optional(),
  /** Kolejność, którą edytował operator - inna na serwerze oznacza zmianę innej osoby (bez nadpisania). */
  baseIds: z.array(z.string().max(64)).max(200).optional(),
});

/** GET - stan wyborów (wybrani, pozostałe miejsca, propozycja kolejnej tury). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote series get", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const s = await prisma.voteSeries.findUnique({ where: { id } });
    if (!s) throw new HttpError(404, "Nie znaleziono serii.");
    return NextResponse.json({ series: s, election: await seriesElection(prisma, id) });
  });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote series patch", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const d = parsed.data;
    const s = await prisma.voteSeries.findUnique({ where: { id }, include: { votes: { orderBy: { seriesPos: "asc" }, select: { id: true, status: true, type: true } } } });
    if (!s) throw new HttpError(404, "Nie znaleziono serii.");
    await requireFeature(seriesFeature(s.kind));

    await prisma.$transaction(async (tx) => {
      if (s.kind === "SERIES" && d.reorderUnlocked !== undefined) { await tx.voteSeries.update({ where: { id }, data: { reorderUnlocked: d.reorderUnlocked } }); s.reorderUnlocked = d.reorderUnlocked; }
      if (d.voteIds && s.kind === "SERIES") {
        if (d.baseIds) {
          const now = (await blockVotes(tx, id)).map((v) => v.id);
          if (now.length !== d.baseIds.length || now.some((x, i) => x !== d.baseIds![i])) throw new HttpError(409, "Skład lub kolejność bloku zmieniła w międzyczasie inna osoba - zamknij okno i otwórz je ponownie.");
        }
        await writeBlockOrder(tx, s, d.voteIds);
      }
      else if (d.voteIds) {
        if (new Set(d.voteIds).size !== d.voteIds.length) throw new HttpError(400, "Głosowanie występuje w serii dwa razy.");
        const oldIds = s.votes.map((v) => v.id);
        const fixed = s.votes.filter((v) => v.status !== "READY" && v.status !== "DRAFT").map((v) => v.id);
        if (fixed.some((x) => d.voteIds!.indexOf(x) !== oldIds.indexOf(x)))
          throw new HttpError(409, "Przeprowadzone głosowania zostają w serii w dotychczasowej kolejności.");
        const added = d.voteIds.filter((x) => !s.votes.some((v) => v.id === x));
        if (added.length) {
          const vs = await tx.vote.findMany({ where: { id: { in: added }, meetingId: s.meetingId }, select: { id: true, status: true, seriesId: true, type: true, pollMode: true } });
          if (vs.length !== added.length) throw new HttpError(400, "Nie znaleziono głosowania w tym posiedzeniu.");
          if (vs.some((v) => v.seriesId)) throw new HttpError(409, "Głosowanie należy już do innej serii.");
          if (vs.some((v) => v.status !== "READY")) throw new HttpError(409, "Do serii dodaje się przygotowane głosowania.");
          if (s.kind === "ELECTION" && vs.some((v) => v.type !== "LIST" || v.pollMode)) throw new HttpError(400, "Wybory prowadzi się głosowaniem na listę kandydatów.");
        }
        const removed = s.votes.filter((v) => !d.voteIds!.includes(v.id)).map((v) => v.id);
        if (removed.length) await tx.vote.updateMany({ where: { id: { in: removed } }, data: { seriesId: null, seriesPos: null, roundKind: null } });
        for (const [i, vid] of d.voteIds.entries()) await tx.vote.update({ where: { id: vid }, data: { seriesId: id, seriesPos: i + 1 } });
      }
      const data = { title: d.title, description: s.kind === "SERIES" && d.description !== undefined ? (d.description?.trim() || null) : undefined, seats: s.kind === "ELECTION" ? d.seats : undefined, advanceRule: d.advanceRule, advanceTop: d.advanceTop, withdrawn: d.withdrawn };
      await tx.voteSeries.update({ where: { id }, data });
      await audit({ action: "VOTE_SERIES_CHANGED", description: `Zmieniono ${s.kind === "ELECTION" ? "wybory" : "serię głosowań"} „${d.title ?? s.title}”`, meetingId: s.meetingId, userId: session.user.id, metadata: { seriesId: id, changes: d } }, tx);
    });
    publishToMeeting(s.meetingId, { type: "meeting.updated" });
    return NextResponse.json({ ok: true });
  });
}

/** DELETE - rozwiązuje serię; głosowania zostają jako zwykłe. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote series delete", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const s = await prisma.voteSeries.findUnique({ where: { id } });
    if (!s) throw new HttpError(404, "Nie znaleziono serii.");
    await requireFeature(seriesFeature(s.kind));
    await prisma.$transaction(async (tx) => {
      await tx.vote.updateMany({ where: { seriesId: id }, data: { seriesId: null, seriesPos: null } });
      await tx.voteSeries.delete({ where: { id } });
      await audit({ action: "VOTE_SERIES_CHANGED", description: `Rozwiązano ${s.kind === "ELECTION" ? "wybory" : "serię głosowań"} „${s.title}”`, meetingId: s.meetingId, userId: session.user.id, metadata: { seriesId: id } }, tx);
    });
    publishToMeeting(s.meetingId, { type: "meeting.updated" });
    return NextResponse.json({ ok: true });
  });
}
