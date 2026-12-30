import { requireFeature } from "@/lib/features";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { lockMeetingRow } from "@/lib/meetingLock";
import { nextSeriesPos, seriesElection } from "@/lib/voteSeries";

const schema = z.object({
  title: z.string().trim().min(1, "Podaj tytuł tury.").max(500),
  candidates: z.array(z.string().trim().min(1).max(1000)).min(1, "Podaj co najmniej jednego kandydata.").max(200),
  maxSelections: z.number().int().min(1).max(200),
  minSelections: z.number().int().min(0).max(200).optional(),
});

/**
 * Przygotowanie kolejnej tury wyborów (rozdz. 15) z ustawieniami poprzedniej: głosowanie
 * w stanie "przygotowane". Otwarcie, z kontrolą konfiguracji, pozostaje czynnością prowadzącego.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote series next round", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const d = parsed.data;
    if (new Set(d.candidates.map((c) => c.toLocaleLowerCase("pl"))).size !== d.candidates.length) throw new HttpError(400, "Kandydat występuje na liście dwa razy.");
    if (d.maxSelections > d.candidates.length) throw new HttpError(400, "Liczba głosów do oddania przekracza liczbę kandydatów.");
    const s = await prisma.voteSeries.findUnique({ where: { id }, include: { meeting: { select: { status: true } } } });
    if (!s || s.kind !== "ELECTION") throw new HttpError(404, "Nie znaleziono wyborów.");
    await requireFeature("elections");
    if (["CLOSED", "ARCHIVED", "CANCELLED"].includes(s.meeting.status)) throw new HttpError(409, "Posiedzenie jest zakończone.");

    const created = await prisma.$transaction(async (tx) => {
      await lockMeetingRow(tx, s.meetingId);
      const st = await seriesElection(tx, id);
      if (!st) throw new HttpError(404, "Nie znaleziono wyborów.");
      if (st.proposal.kind === "DONE") throw new HttpError(409, "Wszystkie miejsca są obsadzone.");
      if (st.proposal.kind === "WAIT") throw new HttpError(409, "Poprzednia tura nie jest zakończona albo kolejna jest już przygotowana.");
      if (d.maxSelections > st.remainingSeats) throw new HttpError(400, `Do obsadzenia pozostało ${st.remainingSeats} miejsc.`);
      const elected = new Set(st.elected.map((x) => x.toLocaleLowerCase("pl")));
      if (d.candidates.some((c) => elected.has(c.toLocaleLowerCase("pl")))) throw new HttpError(400, "Na liście jest osoba już wybrana.");
      const tpl = await tx.vote.findFirst({ where: { seriesId: id, status: "CLOSED", type: "LIST" }, orderBy: { seriesPos: "desc" } });
      if (!tpl) throw new HttpError(409, "Brak zakończonej tury.");
      const pos = await nextSeriesPos(tx, id);
      const v = await tx.vote.create({
        data: {
          meetingId: s.meetingId, agendaItemId: tpl.agendaItemId, adHoc: tpl.adHoc, contextLabel: tpl.contextLabel,
          orgUnitIds: tpl.orgUnitIds, scopeJoint: tpl.scopeJoint,
          title: d.title, description: tpl.description, type: "LIST", visibility: tpl.visibility,
          majority: tpl.majority, majorityKind: tpl.majorityKind, majorityBase: tpl.majorityBase,
          minSelections: Math.min(d.minSelections ?? Math.min(tpl.minSelections ?? 1, d.maxSelections), d.maxSelections),
          maxSelections: d.maxSelections,
          pinRequired: tpl.pinRequired, pinCode: tpl.pinRequired ? tpl.pinCode : null,
          firstVoteFinal: tpl.firstVoteFinal, exclusionsReduceBase: tpl.exclusionsReduceBase, boothMode: tpl.boothMode,
          status: "READY", seriesId: id, seriesPos: pos, roundKind: st.proposal.kind === "RUNOFF" ? "RUNOFF" : null,
          options: { create: d.candidates.map((label, i) => ({ order: i + 1, label, positionNumber: String(i + 1) })) },
        },
      });
      await audit({ action: "VOTE_CREATED", description: `Przygotowano ${st.proposal.kind === "RUNOFF" ? "dogrywkę" : "kolejną turę"} wyborów „${s.title}”: ${d.title}`, meetingId: s.meetingId, userId: session.user.id, metadata: { seriesId: id, voteId: v.id, candidates: d.candidates } }, tx);
      return v;
    });
    publishToMeeting(s.meetingId, { type: "meeting.updated" });
    return NextResponse.json({ ok: true, voteId: created.id });
  });
}
