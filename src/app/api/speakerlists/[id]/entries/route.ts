import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { publishToMeeting } from "@/lib/events";
import { defaultLimitFor, listLimitEnabled, newEntryLimitFields } from "@/lib/speechLimit";
import { NextResponse } from "next/server";
import { z } from "zod";
import { serverError } from "@/lib/http";
import { canManageMeeting } from "@/lib/canManage";
import { meetingFunctionTitle } from "@/lib/orgUnits";
import { decide, listEntries, profileForList } from "@/lib/discussionProfile";
import { audit } from "@/lib/audit";
import type { SpeakerEntryType, SpeakerListKind } from "@prisma/client";

const schema = z.object({
  /** opcjonalne - operator może zapisać innego uczestnika; bez tego = zapisuje siebie */
  userId: z.string().max(64).optional(),
  /** opcjonalne - operator może zapisać gościa z katalogu (bez konta) */
  guestId: z.string().max(64).optional(),
  /** indywidualny limit - jeśli pominięty, użyje defaultTimeLimitSec listy */
  timeLimitSec: z.number().int().min(0).max(4 * 3600).nullable().optional(),
  /** typ zgłoszenia: REGULAR (default) / FORMAL_MOTION / AD_VOCEM */
  entryType: z.enum(["REGULAR", "FORMAL_MOTION", "AD_VOCEM"]).optional().default("REGULAR"),
  /** zgłoszenie z priorytetem - dozwolone tylko dla osób z prawem (hasPriorityRight) */
  priority: z.boolean().optional().default(false),
  /** prowadzący świadomie dopuszcza wypowiedź ponad limit profilu dyskusji (rozdz. 9) */
  override: z.boolean().optional().default(false),
});

/**
 * Profil dyskusji (rozdz. 9): limit wystąpienia i ocena zgłoszenia. W trybie blokowania
 * zgłoszenie ponad limit wymaga świadomego dopuszczenia przez prowadzącego (override).
 */
async function profileCheck(list: { id: string; meetingId: string; agendaItemId: string | null; jointLeadId: string | null; kind: SpeakerListKind },
  who: { userId: string | null; guestId: string | null; speakerName: string | null; club: string | null }, entryType: SpeakerEntryType, manager: boolean, override: boolean) {
  const profile = await profileForList(prisma, list);
  if (!profile || entryType === "FORMAL_MOTION") return { ok: true as const, fields: {} };
  const d = decide(profile, await listEntries(prisma, list.id), who, entryType);
  if (d.violations.length && profile.enforcement === "BLOCK" && !(manager && override)) {
    return { ok: false as const, response: NextResponse.json({
      error: `Zgłoszenie ponad limit (${profile.name}): ${d.violations.join("; ")}.${manager ? "" : " Prowadzący może dopuścić wypowiedź."}`,
      violations: d.violations, canOverride: manager,
    }, { status: 409 }) };
  }
  return { ok: true as const, profile, decision: d, overridden: d.violations.length > 0 && override && manager, fields: {
    ordinal: d.ordinal,
    limitWarning: d.violations.length ? d.violations.join("; ") : null,
  } };
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    return await handlePost(req, ctx);
  } catch (e: unknown) {
    return serverError("speakerlists/entries", e, "Błąd serwera podczas zapisu do listy.");
  }
}

async function handlePost(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });

  const { id: listId } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(body);
  if (!parsed.success) return new NextResponse("Bad request", { status: 400 });

  const list = await prisma.speakerList.findUnique({ where: { id: listId } });
  if (!list) return new NextResponse("Not found", { status: 404 });
  // IA-05: limit czasu wystąpienia ustala tylko prowadzący; przy samodzielnym zapisie
  // obowiązuje limit listy wyliczony na serwerze (pole od uczestnika jest pomijane).
  if (parsed.data.timeLimitSec !== undefined && !(await canManageMeeting(session, list.meetingId)))
    parsed.data.timeLimitSec = undefined;

  // ── GOŚĆ (bez konta) - tylko operator ──────────────────────────────
  if (parsed.data.guestId) {
    if (session.user.role !== "OPERATOR")
      return new NextResponse("Tylko operator może dodać gościa", { status: 403 });
    const guest = await prisma.guest.findUnique({ where: { id: parsed.data.guestId } });
    if (!guest) return new NextResponse("Nie znaleziono gościa", { status: 404 });

    const typeOrderBase = parsed.data.entryType === "FORMAL_MOTION" ? -2000
      : parsed.data.entryType === "AD_VOCEM" ? -1000 : 0;
    const lastInType = await prisma.speakerListEntry.findFirst({
      where: { speakerListId: listId, entryType: parsed.data.entryType },
      orderBy: { order: "desc" },
    });
    const nextOrder = lastInType ? lastInType.order + 1 : typeOrderBase + 1;
    const pc = await profileCheck(list, { userId: null, guestId: guest.id, speakerName: `${guest.firstName} ${guest.lastName}`, club: guest.clubShort ?? null }, parsed.data.entryType, true, parsed.data.override);
    if (!pc.ok) return pc.response;
    const gLimit = parsed.data.timeLimitSec ?? pc.decision?.limitSec ?? (await defaultLimitFor(list, parsed.data.entryType));

    const entry = await prisma.speakerListEntry.create({
      data: {
        ...pc.fields,
        limitSource: parsed.data.timeLimitSec == null && pc.decision?.limitSec != null ? "PROFILE" : null,
        overrideById: pc.overridden ? session.user.id : null,
        speakerListId: listId,
        guestId: guest.id,
        speakerName: `${guest.firstName} ${guest.lastName}`,
        speakerClubShort: guest.clubShort ?? null,
        speakerRole: guest.role ?? null,
        order: nextOrder,
        entryType: parsed.data.entryType,
        ...newEntryLimitFields(await listLimitEnabled(list), gLimit),
        status: "WAITING",
      },
    });
    if (pc.overridden) await audit({ action: "DISCUSSION_LIMIT_OVERRIDE", description: `Dopuszczono wypowiedź ponad limit: ${entry.speakerName} (${pc.fields.limitWarning})`, meetingId: list.meetingId, userId: session.user.id, metadata: { entryId: entry.id } });
    publishToMeeting(list.meetingId, { type: "speakerlist.updated" });
    return NextResponse.json({ ok: true, entryId: entry.id });
  }

  // ── UCZESTNIK Z KONTEM ─────────────────────────────────────────────
  let targetUserId: string;
  if (session.user.role === "OPERATOR") {
    targetUserId = parsed.data.userId ?? session.user.id;
  } else {
    if (!list.selfSignupEnabled)
      return new NextResponse("Samodzielne zapisy nie są włączone", { status: 403 });
    // Sprawdź, czy dany typ zgłoszenia jest w ogóle dozwolony
    const t = parsed.data.entryType;
    if (t === "REGULAR" && !list.allowRegular)
      return new NextResponse("Zgłoszenia do dyskusji są wyłączone", { status: 403 });
    if (t === "AD_VOCEM" && !list.allowAdVocem)
      return new NextResponse("Zgłoszenia ad vocem są wyłączone", { status: 403 });
    if (t === "FORMAL_MOTION" && !list.allowFormalMotion)
      return new NextResponse("Zgłoszenia wniosku formalnego są wyłączone", { status: 403 });
    targetUserId = session.user.id;
  }

  // sprawdź czy uczestnik posiedzenia
  const mp = await prisma.meetingParticipant.findUnique({
    where: { meetingId_userId: { meetingId: list.meetingId, userId: targetUserId } },
  });
  if (!mp) return new NextResponse("Nie jest uczestnikiem tego posiedzenia", { status: 400 });
  // Wykluczeni z posiedzenia nie mogą się zgłaszać (punkt 34)
  if (mp.excludedFromMeeting)
    return new NextResponse("Uczestnik został wykluczony z posiedzenia", { status: 403 });
  // Etap 3: ograniczenia praw zastępcy lub upoważnionego (dyskusja, wnioski formalne).
  const restricted = parsed.data.entryType === "FORMAL_MOTION" ? "MOTIONS" : "DISCUSSION";
  if (mp.seatRestrictions.includes(restricted))
    return new NextResponse(restricted === "MOTIONS" ? "Bez prawa zgłaszania wniosków w tym posiedzeniu." : "Bez prawa udziału w dyskusji w tym posiedzeniu.", { status: 403 });
  // Nieobecni tracą funkcje - radny sam nie zapisze się będąc nieobecnym (operator w imieniu może).
  // Goście zgłaszają się do dyskusji bez potwierdzania obecności.
  if (session.user.role !== "OPERATOR" && !mp.isInvitedGuest) {
    const att = await prisma.attendance.findUnique({ where: { participantId: mp.id } });
    if (att?.status !== "PRESENT")
      return new NextResponse("Musisz być obecny, aby zapisać się do dyskusji", { status: 403 });
  }

  if (session.user.role !== "OPERATOR") {
    const existing = await prisma.speakerListEntry.findFirst({
      where: {
        speakerListId: listId,
        userId: targetUserId,
        entryType: parsed.data.entryType,
        status: { in: ["WAITING", "SPEAKING"] },
      },
    });
    if (existing) return new NextResponse("Już oczekujesz na zabranie głosu w tej kategorii", { status: 400 });
  }

  // Priorytet zgłoszeń: FORMAL_MOTION (najwyższy) > AD_VOCEM > REGULAR.
  const typeOrderBase = parsed.data.entryType === "FORMAL_MOTION" ? -2000
    : parsed.data.entryType === "AD_VOCEM" ? -1000 : 0;

  // Zgłoszenie z priorytetem: radny tylko gdy ma to prawo (globalnie lub w tym punkcie);
  // operator może nadać priorytet dowolnej osobie (jego decyzja porządkowa).
  const ids = (mp as { priorityAgendaItemIds?: string[] }).priorityAgendaItemIds ?? [];
  const scopeGlobal = ids.length === 0 && mp.priorityAgendaItemId == null;
  // Wspólna lista dyskusji łącznej: prawo w którymkolwiek z połączonych punktów.
  const listItemIds = list.agendaItemId ? [list.agendaItemId]
    : list.jointLeadId ? (await prisma.agendaItem.findMany({ where: { discussionLeadId: list.jointLeadId }, select: { id: true } })).map((i) => i.id) : [];
  const scopeMatches = scopeGlobal
    || (mp.priorityAgendaItemId != null && listItemIds.includes(mp.priorityAgendaItemId))
    || listItemIds.some((x) => ids.includes(x));
  const priorityAppliesHere = mp.hasPriorityRight && scopeMatches;
  const wantsPriority = parsed.data.priority && (session.user.role === "OPERATOR" || priorityAppliesHere);
  let nextOrder: number;
  if (wantsPriority) {
    // Wstaw na koniec grupy priorytetowej (między wnioskami formalnymi a ad vocem).
    const lastPriority = await prisma.speakerListEntry.findFirst({
      where: { speakerListId: listId, priority: true, entryType: "REGULAR" },
      orderBy: { order: "desc" },
    });
    nextOrder = lastPriority ? lastPriority.order + 1 : -1500;
  } else {
    const lastInType = await prisma.speakerListEntry.findFirst({
      where: { speakerListId: listId, entryType: parsed.data.entryType, priority: false },
      orderBy: { order: "desc" },
    });
    nextOrder = lastInType ? lastInType.order + 1 : typeOrderBase + 1;
  }

  // Snapshot personaliów w chwili zgłoszenia (punkt 21 - klub zamrożony)
  const u = await prisma.user.findUnique({
    where: { id: targetUserId },
    include: { group: true },
  });

  // Limit: podany dla wpisu, albo limit listy, albo ustawienie globalne dla typu zgłoszenia;
  // przy wyłączonym limicie (przełącznik listy) wartość czeka na ponowne włączenie.
  const isManager = await canManageMeeting(session, list.meetingId);
  const pc = await profileCheck(list, { userId: targetUserId, guestId: null, speakerName: u ? `${u.firstName} ${u.lastName}` : null, club: u?.group?.shortName ?? null },
    parsed.data.entryType, isManager, parsed.data.override);
  if (!pc.ok) return pc.response;
  const effectiveLimit = parsed.data.timeLimitSec ?? pc.decision?.limitSec ?? (await defaultLimitFor(list, parsed.data.entryType));
  const limitFields = newEntryLimitFields(await listLimitEnabled(list), effectiveLimit);

  const entry = await prisma.speakerListEntry.create({
    data: {
      ...pc.fields,
      limitSource: parsed.data.timeLimitSec == null && pc.decision?.limitSec != null ? "PROFILE" : null,
      overrideById: pc.overridden ? session.user.id : null,
      speakerListId: listId,
      userId: targetUserId,
      speakerName: u ? `${u.firstName} ${u.lastName}` : null,
      speakerClubShort: u?.group?.shortName ?? null,
      speakerRole: u ? await meetingFunctionTitle(prisma, list.meetingId, u.id) : null,
      order: nextOrder,
      entryType: parsed.data.entryType,
      priority: wantsPriority,
      ...limitFields,
      status: "WAITING",
    },
  });

  if (pc.overridden) await audit({ action: "DISCUSSION_LIMIT_OVERRIDE", description: `Dopuszczono wypowiedź ponad limit: ${entry.speakerName} (${pc.fields.limitWarning})`, meetingId: list.meetingId, userId: session.user.id, metadata: { entryId: entry.id } });
  publishToMeeting(list.meetingId, { type: "speakerlist.updated" });
  return NextResponse.json({ ok: true, entryId: entry.id, warning: pc.fields.limitWarning ?? null });
}

// Wypisanie się z listy: DELETE ?mine=1 usuwa oczekujący wpis bieżącego użytkownika.
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });

  const { id: listId } = await ctx.params;
  const list = await prisma.speakerList.findUnique({ where: { id: listId } });
  if (!list) return new NextResponse("Not found", { status: 404 });

  const entry = await prisma.speakerListEntry.findFirst({
    where: { speakerListId: listId, userId: session.user.id, status: "WAITING" },
  });
  if (!entry) return new NextResponse("Brak Twojego oczekującego wpisu.", { status: 404 });

  await prisma.speakerListEntry.delete({ where: { id: entry.id } });
  publishToMeeting(list.meetingId, { type: "speakerlist.updated" });
  return NextResponse.json({ ok: true });
}
