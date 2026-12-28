import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { NextResponse } from "next/server";
import { z } from "zod";
import { validationError } from "@/lib/http";

/**
 * PATCH /api/meetings/[id]/display
 *
 * Operator steruje treścią widoku prezentacyjnego (ekran sali).
 *
 * displayMode = "AUTO"            - widok automatyczny (follow current state)
 *             = "DEFAULT"         - pokaż ekran domyślny (nazwa posiedzenia)
 *             = "PINNED_AGENDA"   - wyświetl konkretny punkt agendy (displayPinnedAgendaItemId)
 *             = "PINNED_VOTE"     - wyświetl wyniki konkretnego głosowania (displayPinnedVoteId)
 *             = "MESSAGE"         - wyświetl tekst (displayCustomMessage)
 *             = "BLANK"           - pusty ekran (np. przerwa)
 *             = "SPEAKER_LIST"    - wyświetl listę mówców aktualnego punktu
 */
const schema = z.object({
  displayMode: z.enum([
    "AUTO", "DEFAULT", "PINNED_AGENDA", "PINNED_VOTE", "MESSAGE", "BREAK", "BLANK", "SPEAKER_LIST", "FORMAL_MOTIONS", "ATTENDANCE", "AGENDA_LIST",
  ]).optional(),
  displayPinnedVoteId: z.string().max(64).nullable().optional(),
  displayPinnedAgendaItemId: z.string().max(64).nullable().optional(),
  displayCustomMessage: z.string().max(5000).nullable().optional(),
  // Przerwa z licznikiem: ISO datetime wznowienia lub null
  breakUntil: z.string().datetime().nullable().optional(),
  displayMessageOnOverlay: z.boolean().optional(),
  displayMessageObsStyle: z.boolean().optional(),
  displayShowCastCount: z.boolean().optional(),
  displayShowByName: z.boolean().optional(),
  displayShowIndividualVotes: z.boolean().optional(),
  /** Sterowanie wynikami listy kandydatów na prezentacji */
  displayCandidatePage: z.number().int().min(0).optional(),
  displayCandidateSort: z.enum(["VOTES", "ALPHA"]).optional(),
  /** Tryb „pokaż PIN": id głosowania (lub null, by wyłączyć) */
  displayPinVoteId: z.string().max(64).nullable().optional(),
  /** Plansza reprezentacyjna - wyłącznie tryb wyświetlania (nie dotyka głosowań ani obrad) */
  displayBoardVisible: z.boolean().optional(),
  /** Plansza obrazkowa (rozdz. 18.1): id albo null (ukryj, powrót do bieżącego widoku) */
  displaySlideId: z.string().max(64).nullable().optional(),
  /** Plan sali (rozdz. 18.2): użycie i parametry prezentacji; nie dotyka głosowania. */
  displayRoomPlan: z.boolean().optional(),
  displayPlanTiles: z.enum(["AUTO", "LEFT", "TOP"]).optional(),
  displayPlanScale: z.number().int().min(40).max(100).optional(),
  displayPlanDot: z.number().int().min(20).max(100).optional(),
  displayPlanNumbers: z.boolean().optional(),
  displayPlanTables: z.boolean().optional(),
  /** Zdejmij konkretne głosowanie z widoku automatycznego */
  dismissLastVoteId: z.string().max(64).nullable().optional(),
});

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;

  const body = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(body);
  if (!parsed.success) return validationError(parsed.error);

  const data: Record<string, unknown> = { displayUpdatedAt: new Date() };
  for (const k of ["displayMode", "displayPinnedVoteId", "displayPinnedAgendaItemId", "displayCustomMessage", "displayMessageOnOverlay", "displayMessageObsStyle", "displayShowCastCount", "displayShowByName", "displayShowIndividualVotes", "displayCandidatePage", "displayCandidateSort", "displayPinVoteId", "displayBoardVisible", "displayRoomPlan", "displayPlanTiles", "displayPlanScale", "displayPlanDot", "displayPlanNumbers", "displayPlanTables"] as const) {
    if (parsed.data[k] !== undefined) data[k] = parsed.data[k];
  }
  // Tablica imienna wymaga licznika oddanych głosów: wyłączenie licznika wyłącza tablicę,
  // a tablicy nie da się włączyć przy wyłączonym liczniku.
  if (parsed.data.displayShowCastCount === false) data.displayShowByName = false;
  if (parsed.data.displayShowByName === true && parsed.data.displayShowCastCount !== true) {
    const cur = await prisma.meeting.findUnique({ where: { id }, select: { displayShowCastCount: true } });
    if (!cur?.displayShowCastCount) return new NextResponse("Tablica imienna wymaga włączonego licznika oddanych głosów.", { status: 409 });
  }
  // Plansza reprezentacyjna jest jednym z trybów na liście: wybranie innego trybu ją zdejmuje.
  if (parsed.data.displayMode !== undefined && parsed.data.displayBoardVisible === undefined) data.displayBoardVisible = false;
  // Plansza obrazkowa tak samo: inny tryb albo plansza reprezentacyjna ją zdejmuje.
  if (parsed.data.displaySlideId !== undefined) {
    if (parsed.data.displaySlideId && !(await prisma.displaySlide.findUnique({ where: { id: parsed.data.displaySlideId }, select: { id: true } })))
      return new NextResponse("Nie znaleziono planszy.", { status: 400 });
    data.displaySlideId = parsed.data.displaySlideId;
    if (parsed.data.displaySlideId) data.displayBoardVisible = false;
  } else if (parsed.data.displayMode !== undefined || parsed.data.displayBoardVisible === true) data.displaySlideId = null;
  if (parsed.data.breakUntil !== undefined) {
    data.breakUntil = parsed.data.breakUntil ? new Date(parsed.data.breakUntil) : null;
  }
  if (parsed.data.dismissLastVoteId !== undefined) {
    // dodajemy ID do listy ukrytych (jeśli null - resetujemy listę)
    if (parsed.data.dismissLastVoteId === null) {
      data.displayDismissedVoteIds = [];
    } else {
      const current = await prisma.meeting.findUnique({
        where: { id }, select: { displayDismissedVoteIds: true },
      });
      const set = new Set(current?.displayDismissedVoteIds ?? []);
      set.add(parsed.data.dismissLastVoteId);
      data.displayDismissedVoteIds = Array.from(set);
    }
  }

  // Powrót do trybu AUTO: chowamy głosowanie, które właśnie było na ekranie - niezależnie od tego,
  // czy było przypięte ręcznie, czy pokazane automatycznie jako "ostatnie zamknięte".
  if (parsed.data.displayMode === "AUTO") {
    const current = await prisma.meeting.findUnique({
      where: { id },
      select: { displayDismissedVoteIds: true, displayPinnedVoteId: true },
    });
    const set = new Set(current?.displayDismissedVoteIds ?? []);
    // 1) ręcznie przypięte głosowanie
    if (current?.displayPinnedVoteId) set.add(current.displayPinnedVoteId);
    // 2) automatycznie pokazywane ostatnie zamknięte głosowanie (jeszcze nieukryte)
    const lastClosed = await prisma.vote.findFirst({
      where: { meetingId: id, status: "CLOSED", id: { notIn: Array.from(set) } },
      orderBy: { closedAt: "desc" },
      select: { id: true },
    });
    if (lastClosed) set.add(lastClosed.id);
    data.displayDismissedVoteIds = Array.from(set);
    data.displayPinnedVoteId = null;
    data.displayPinnedAgendaItemId = null;
  }

  const m = await prisma.meeting.update({
    where: { id },
    data,
    select: {
      displayMode: true, displayPinnedVoteId: true, displayPinnedAgendaItemId: true,
      displayCustomMessage: true, displayShowCastCount: true,
    },
  });

  publishToMeeting(id, { type: "display.changed" });
  return NextResponse.json({ ok: true, display: m });
}
