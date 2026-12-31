import { voteFeatureGate } from "@/lib/voteFeatures";
import { recomputeIrrelevance } from "@/lib/irrelevance";
import { refreshResumptionDependents } from "@/lib/resumption";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { NextResponse } from "next/server";
import { HttpError, lockVoteRow } from "@/lib/booth";

import { z } from "zod";
import { validationError } from "@/lib/http";
import { baseOf, conflictResponse } from "@/lib/editVersion";
import { resolveWeightConfig, weightConfigSchema } from "@/lib/weightedVotes";

const patchSchema = z.object({
  title: z.string().min(1).max(5000).optional(),
  description: z.string().max(2000).nullable().optional(),
  contextLabel: z.string().max(500).nullable().optional(),
  // Punkt porządku obrad (null = bez przypisania) - przed rozpoczęciem i po zakończeniu, nie w trakcie.
  agendaItemId: z.string().max(64).nullable().optional(),
  // Pełna edycja PRZED otwarciem:
  type: z.enum(["STANDARD", "LIST", "QUORUM", "PACKAGE"]).optional(),
  visibility: z.enum(["OPEN", "SECRET"]).optional(),
  majorityKind: z.string().max(40).optional(),
  majorityBase: z.string().max(40).optional(),
  minSelections: z.number().int().optional(),
  maxSelections: z.number().int().optional(),
  requireAllPositions: z.boolean().optional(),
  firstVoteFinal: z.boolean().nullable().optional(),
  pinRequired: z.boolean().optional(),
  pinCode: z.string().max(10).nullable().optional(),
  // Tryb kotarkowy - wyłącznie przed otwarciem (nie można go zmienić w trakcie głosowania).
  boothMode: z.boolean().optional(),
  pollMode: z.boolean().optional(),
  options: z.array(z.object({ label: z.string().min(1).max(2000), description: z.string().max(1000).nullable().optional(), positionNumber: z.string().max(20).nullable().optional() })).max(1000).optional(),
  ...weightConfigSchema,
});

/**
 * PATCH - edycja głosowania.
 * Nazwa/opis/kontekst - dozwolone zawsze (także po zamknięciu: literówki w protokole).
 * Pełna edycja (typ, opcje, PIN, pakiet, większość) - tylko PRZED otwarciem (status READY).
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR")
    return new NextResponse("Unauthorized", { status: 401 });

  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return validationError(parsed.error);

  const vote = await prisma.vote.findUnique({ where: { id }, include: { options: true } });
  if (!vote) return new NextResponse("Not found", { status: 404 });

  // Konflikt zapisu: ktoś inny zmienił pozycję po wczytaniu formularza - bez nadpisywania.
  const base = baseOf(body);
  if (base && vote.updatedAt.getTime() !== base.getTime()) return conflictResponse();
  const d = parsed.data;
  const wantsWeights = d.weighted !== undefined || d.quorumByWeight !== undefined || d.majorityByWeight !== undefined || d.splitVoting !== undefined;
  const wc = resolveWeightConfig(d.type ?? vote.type, vote, d);
  if (!wc.ok) return new NextResponse(wc.error, { status: 400 });
  const fg = await voteFeatureGate({ ...d, ...(wantsWeights ? wc.data : {}) }); if (fg) return fg;
  const data: Record<string, unknown> = {};
  if (d.title !== undefined) data.title = d.title;
  if (d.description !== undefined) data.description = d.description;
  if (d.contextLabel !== undefined) data.contextLabel = d.contextLabel;
  if (d.agendaItemId !== undefined && d.agendaItemId !== vote.agendaItemId) {
    if (vote.status === "OPEN")
      return new NextResponse("Punktu nie można zmienić w trakcie głosowania.", { status: 400 });
    if (d.agendaItemId) {
      const item = await prisma.agendaItem.findFirst({ where: { id: d.agendaItemId, meetingId: vote.meetingId }, select: { id: true } });
      if (!item) return new NextResponse("Wybrany punkt nie należy do tego posiedzenia.", { status: 400 });
    }
    data.agendaItemId = d.agendaItemId;
    // Głosowanie bez punktu = ad hoc (np. wniosek formalny); z punktem - bez kontekstu ad hoc.
    data.adHoc = d.agendaItemId === null;
    if (d.agendaItemId) data.contextLabel = null;
  }

  // Pola strukturalne wolno zmieniać tylko przed otwarciem głosowania.
  const structuralKeys = ["type", "visibility", "majorityKind", "majorityBase", "minSelections", "maxSelections", "requireAllPositions", "pinRequired", "pinCode", "options", "boothMode", "pollMode", "weighted", "quorumByWeight", "majorityByWeight", "splitVoting"] as const;
  const wantsStructural = structuralKeys.some((k) => d[k] !== undefined);
  if (wantsStructural) {
    if (vote.status !== "READY") {
      return new NextResponse("Pełna edycja jest możliwa tylko przed rozpoczęciem głosowania.", { status: 400 });
    }
    if (d.type !== undefined) data.type = d.type;
    if (d.visibility !== undefined) data.visibility = d.visibility;
    // Wagi: zmiana typu na inny niż za/przeciw/wstrzymuję się wyłącza głosowanie ważone.
    if (wantsWeights || d.type !== undefined) Object.assign(data, wc.data);
    if (d.majorityKind !== undefined) data.majorityKind = d.majorityKind;
    if (d.majorityBase !== undefined) data.majorityBase = d.majorityBase;
    if (d.minSelections !== undefined) data.minSelections = d.minSelections;
    if (d.maxSelections !== undefined) data.maxSelections = d.maxSelections;
    if (d.requireAllPositions !== undefined) data.requireAllPositions = d.requireAllPositions;
    if (d.firstVoteFinal !== undefined) data.firstVoteFinal = d.firstVoteFinal;
    if (d.pinRequired !== undefined) data.pinRequired = d.pinRequired;
    if (d.pinCode !== undefined) data.pinCode = d.pinRequired ? d.pinCode : null;
    // Tryb kotarkowy tylko dla tajnego (bez kworum); zmiana typu/jawności na niepasującą go wyłącza.
    const nextVisibility = d.visibility ?? vote.visibility;
    const nextType = d.type ?? vote.type;
    const boothFits = nextVisibility === "SECRET" && nextType !== "QUORUM";
    if (d.boothMode && !boothFits)
      return new NextResponse("Tryb kotarkowy jest dostępny tylko dla głosowania tajnego (bez kworum).", { status: 400 });
    if (d.boothMode !== undefined) data.boothMode = d.boothMode && boothFits;
    // Ankieta tylko dla listy; zmiana typu ją wyłącza.
    if (d.pollMode !== undefined) data.pollMode = d.pollMode && nextType === "LIST";
    else if (nextType !== "LIST" && vote.pollMode) data.pollMode = false;
    if ((d.pollMode ?? vote.pollMode) && nextType === "LIST" && vote.seriesId && (await prisma.voteSeries.findUnique({ where: { id: vote.seriesId }, select: { kind: true } }))?.kind === "ELECTION")
      return new NextResponse("Tura wyborów nie może być ankietą.", { status: 400 });
    else if (!boothFits && vote.boothMode) data.boothMode = false;
  }

  if (Object.keys(data).length === 0 && d.options === undefined) return NextResponse.json({ ok: true });

  try {
  await prisma.$transaction(async (tx) => {
    // H-01: zmiana konfiguracji i otwarcie głosowania pod tą samą blokadą wiersza - edycja
    // struktury nie wejdzie po otwarciu (status sprawdzany ponownie w transakcji).
    await lockVoteRow(tx, id);
    const cur = await tx.vote.findUnique({ where: { id }, select: { status: true } });
    if (!cur) throw new HttpError(404, "Not found");
    if (wantsStructural && cur.status !== "READY")
      throw new HttpError(409, "Głosowanie zostało już otwarte - pełna edycja nie jest możliwa.");
    if (d.agendaItemId !== undefined && cur.status === "OPEN")
      throw new HttpError(409, "Punktu nie można zmienić w trakcie głosowania.");
    if (Object.keys(data).length > 0) await tx.vote.update({ where: { id }, data });
    // Korekta opisu przeprowadzonego głosowania: poprzedni i nowy tekst w historii.
    if (cur.status !== "READY" && cur.status !== "DRAFT") {
      const keys = ["title", "description", "contextLabel"] as const;
      const changed = keys.filter((k) => k in data && (data[k] ?? null) !== (vote[k] ?? null));
      if (changed.length) {
        const actor = await tx.user.findUnique({ where: { id: session.user.id }, select: { firstName: true, lastName: true } });
        await tx.voteCorrection.create({ data: {
          voteId: id, kind: "DESCRIPTION", userId: session.user.id, userName: actor ? `${actor.firstName} ${actor.lastName}`.trim() : null,
          before: Object.fromEntries(changed.map((k) => [k, vote[k] ?? null])),
          after: Object.fromEntries(changed.map((k) => [k, (data[k] as string | null) ?? null])),
        } });
      }
    }
    // Wymiana opcji (lista/pakiet) - usuń stare, utwórz nowe.
    if (d.options !== undefined && vote.status === "READY") {
      await tx.voteOption.deleteMany({ where: { voteId: id } });
      if (d.options.length > 0) {
        await tx.voteOption.createMany({
          data: d.options.map((o, i) => ({ voteId: id, label: o.label, description: o.description ?? null, positionNumber: o.positionNumber ?? null, order: i })),
        });
      }
    }
  });
  } catch (e) {
    if (e instanceof HttpError) return new NextResponse(e.message, { status: e.status });
    throw e;
  }

  await audit({
    action: "VOTE_UPDATED",
    description: `Zmieniono głosowanie${vote.number != null ? ` nr ${vote.number}` : ""}: ${d.title ?? vote.title}`,
    meetingId: vote.meetingId,
    userId: session.user.id,
    metadata: { voteId: id, structural: wantsStructural },
  });

  publishToMeeting(vote.meetingId, { type: "meeting.updated" });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR")
    return new NextResponse("Unauthorized", { status: 401 });

  const { id } = await ctx.params;
  const vote = await prisma.vote.findUnique({ where: { id } });
  if (!vote) return new NextResponse("Not found", { status: 404 });

  if (vote.status === "OPEN")
    return new NextResponse("Nie można usunąć trwającego głosowania - najpierw je zamknij lub przerwij.", { status: 400 });

  // H-01: usunięcie pod blokadą - nie usuwamy głosowania otwartego równolegle.
  try {
    await prisma.$transaction(async (tx) => {
      await lockVoteRow(tx, id);
      const cur = await tx.vote.findUnique({ where: { id }, select: { status: true } });
      if (!cur) throw new HttpError(404, "Not found");
      if (cur.status === "OPEN") throw new HttpError(409, "Głosowanie zostało właśnie otwarte - najpierw je zamknij lub przerwij.");
      // Historia reasumpcji: źródła nie usuwa się, dopóki ma reasumpcję albo ponowienie.
      if (await tx.vote.count({ where: { sourceVoteId: id } })) throw new HttpError(409, "Głosowanie ma reasumpcję lub ponowienie - nie można go usunąć.");
      // Projekt wskazujący usuwaną reasumpcję wraca do głosowania źródłowego (odświeżane niżej).
      if (vote.sourceKind === "RESUMPTION" && vote.sourceVoteId)
        await tx.resolutionDraft.updateMany({ where: { finalVoteId: id }, data: { finalVoteId: vote.sourceVoteId } });
      await tx.vote.delete({ where: { id } });
    });
  } catch (e) {
    if (e instanceof HttpError) return new NextResponse(e.message, { status: e.status });
    throw e;
  }

  await audit({
    action: "VOTE_DELETED",
    description: `Usunięto głosowanie nr ${vote.number ?? "?"}: ${vote.title}`,
    meetingId: vote.meetingId,
    userId: session.user.id,
    metadata: { voteId: id, title: vote.title, number: vote.number },
  });
  await recomputeIrrelevance(prisma, vote.meetingId, session.user.id);
  // Usunięta reasumpcja przestaje zmieniać wynik stosowany w zależnościach.
  if (vote.sourceKind === "RESUMPTION" && vote.sourceVoteId) await refreshResumptionDependents(prisma, vote.sourceVoteId, session.user.id);

  publishToMeeting(vote.meetingId, { type: "meeting.updated" });
  return NextResponse.json({ ok: true });
}
