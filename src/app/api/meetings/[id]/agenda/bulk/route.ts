import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { applyOrder, ORDER_PROTECTED } from "@/lib/agendaNumbering";
import { moveTo } from "@/lib/agendaOrder";

const schema = z.object({
  ids: z.array(z.string().max(64)).min(1).max(500),
  action: z.enum(["move", "presenter", "proposer", "committee", "hide", "show", "withdraw", "restore", "delete", "votes"]),
  /** move: za punktem (null = na początek). */
  afterId: z.string().max(64).nullable().optional(),
  value: z.string().trim().max(300).nullable().optional(),
  /** withdraw: podstawa i opcjonalne głosowanie, w którym zdecydowano o zdjęciu. */
  note: z.string().trim().max(1000).nullable().optional(),
  voteId: z.string().max(64).nullable().optional(),
  /** votes: przygotowane głosowanie dla każdego punktu; tytuł z {tytuł} zastępowanym tytułem punktu. */
  vote: z.object({
    title: z.string().trim().min(1).max(500),
    visibility: z.enum(["OPEN", "SECRET"]).default("OPEN"),
    majorityKind: z.enum(["SIMPLE", "ABSOLUTE", "QUALIFIED_TWO_THIRDS", "QUALIFIED_THREE_FIFTHS"]).default("SIMPLE"),
    majorityBase: z.enum(["OF_VOTERS", "OF_PRESENT", "OF_FULL_BODY"]).default("OF_VOTERS"),
  }).optional(),
});

const LABEL: Record<string, string> = { move: "przeniesiono", presenter: "przypisano referenta", proposer: "przypisano wnioskodawcę", committee: "przypisano komisję", hide: "ukryto na ekranie", show: "pokazano na ekranie", withdraw: "zdjęto z porządku", restore: "przywrócono do porządku", delete: "usunięto", votes: "dodano przygotowane głosowania" };

/** POST - operacja na wielu punktach porządku. Zaznaczenie pozostaje po stronie przeglądarki. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("agenda bulk", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const d = parsed.data;
    const meeting = await prisma.meeting.findUnique({ where: { id }, select: { status: true } });
    if (!meeting) throw new HttpError(404, "Nie znaleziono posiedzenia.");
    const items = await prisma.agendaItem.findMany({ where: { meetingId: id, id: { in: d.ids } }, orderBy: { order: "asc" }, include: { votes: { select: { status: true } } } });
    if (items.length !== new Set(d.ids).size) throw new HttpError(404, "Część punktów nie należy do posiedzenia.");
    const nums = items.map((i) => i.number || i.title.slice(0, 30)).join(", ");

    await prisma.$transaction(async (tx) => {
      switch (d.action) {
        case "move": {
          if (ORDER_PROTECTED.has(meeting.status)) throw new HttpError(409, "Obrady trwają: zmień kolejność w trybie edycji i zatwierdź ją.");
          const all = await tx.agendaItem.findMany({ where: { meetingId: id }, orderBy: { order: "asc" }, select: { id: true, isSubItem: true } });
          const next = moveTo(all, d.ids, d.afterId ?? null);
          if (next[0]?.isSubItem && !all[0]?.isSubItem) throw new HttpError(400, "Podpunkt nie może rozpoczynać porządku.");
          await applyOrder(tx, id, next.map((x) => x.id));
          break;
        }
        case "presenter": case "proposer": case "committee":
          await tx.agendaItem.updateMany({ where: { id: { in: d.ids } }, data: { [d.action]: d.value || null } });
          break;
        case "hide": case "show":
          await tx.agendaItem.updateMany({ where: { id: { in: d.ids } }, data: { hiddenFromDisplay: d.action === "hide" } });
          break;
        case "withdraw": {
          const bad = items.find((i) => i.status === "CURRENT" || i.status === "COMPLETED" || i.votes.some((v) => v.status === "OPEN" || v.status === "CLOSED"));
          if (bad) throw new HttpError(409, `Punktu ${bad.number || bad.title} nie można zdjąć: jest rozpatrywany, zakończony albo ma przeprowadzone głosowanie.`);
          if (d.voteId) {
            const v = await tx.vote.findFirst({ where: { id: d.voteId, meetingId: id, status: "CLOSED" }, select: { id: true } });
            if (!v) throw new HttpError(400, "Wskaż zamknięte głosowanie tego posiedzenia.");
          }
          await tx.agendaItem.updateMany({ where: { id: { in: d.ids } }, data: { status: "WITHDRAWN", withdrawnAt: new Date(), withdrawnNote: d.note || null, withdrawnVoteId: d.voteId || null } });
          // Przygotowane głosowania zdjętego punktu nie są usuwane, ale nie mogą zostać otwarte.
          await tx.vote.updateMany({ where: { agendaItemId: { in: d.ids }, status: { in: ["DRAFT", "READY"] } }, data: { status: "CANCELLED" } });
          break;
        }
        case "restore":
          await tx.agendaItem.updateMany({ where: { id: { in: d.ids }, status: "WITHDRAWN" }, data: { status: "PENDING", withdrawnAt: null, withdrawnNote: null, withdrawnVoteId: null } });
          break;
        case "delete": {
          // Usuwa się wyłącznie punkt roboczy; punkt z przebiegiem obrad można jedynie zdjąć z porządku.
          const bad = items.find((i) => i.status !== "PENDING" || i.startedAt || i.manuallyCompleted || i.votes.some((v) => v.status !== "DRAFT" && v.status !== "READY" && v.status !== "CANCELLED"));
          if (bad) throw new HttpError(409, `Punkt ${bad.number || bad.title} ma przebieg obrad. Zdejmij go z porządku zamiast usuwać.`);
          await tx.vote.deleteMany({ where: { agendaItemId: { in: d.ids }, status: { in: ["DRAFT", "READY", "CANCELLED"] } } });
          await tx.agendaItem.deleteMany({ where: { id: { in: d.ids } } });
          const rest = await tx.agendaItem.findMany({ where: { meetingId: id }, orderBy: { order: "asc" }, select: { id: true } });
          await applyOrder(tx, id, rest.map((x) => x.id));
          break;
        }
        case "votes": {
          if (!d.vote) throw new HttpError(400, "Podaj tytuł głosowania.");
          for (const it of items) {
            if (it.status === "WITHDRAWN") continue;
            await tx.vote.create({ data: { meetingId: id, agendaItemId: it.id, title: d.vote.title.replace(/\{tytuł\}/g, it.title).slice(0, 1000), type: "STANDARD", visibility: d.vote.visibility, majorityKind: d.vote.majorityKind, majorityBase: d.vote.majorityBase, status: "READY" } });
          }
          break;
        }
      }
      await audit({ action: "AGENDA_CHANGED", description: `Punkty ${nums}: ${LABEL[d.action]}${d.value ? ` (${d.value})` : ""}${d.note ? `; podstawa: ${d.note}` : ""}`, meetingId: id, userId: session.user.id, metadata: { kind: d.action, ids: d.ids, value: d.value ?? null, voteId: d.voteId ?? null } }, tx);
    }, { timeout: 30000 });
    publishToMeeting(id, { type: "agenda.changed" });
    publishToMeeting(id, { type: "meeting.updated" });
    return NextResponse.json({ ok: true });
  });
}
