import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { getFeatures } from "@/lib/features";
import { featureDef } from "@/lib/featureCatalog";
import { currentSeats } from "@/lib/seatsServer";
import { VoteStatus, type Prisma } from "@prisma/client";

/**
 * Nowe głosowanie na podstawie istniejącego (etap 5). Jedna logika przenoszenia ustawień dla:
 * - COPY: samodzielna kopia (bez powiązania, zależności, partii komisji i serii),
 * - RESUMPTION: reasumpcja zakończonego głosowania (trwałe powiązanie, ten sam punkt, wersja projektu i organ),
 * - RETRY: ponowienie techniczne przerwanego głosowania (powiązanie, jak reasumpcja).
 * Zawsze powstaje pozycja przygotowana (bez otwierania). Nie przenosi głosów, sesji PIN ani kodu PIN,
 * numeru, dat, obecności ani dawnych reprezentantów (skład ustala się przy otwarciu).
 */
export type DeriveKind = "COPY" | "RESUMPTION" | "RETRY";

export type DeriveResult =
  | { ok: true; voteId: string; differences: string[] }
  | { ok: false; status: number; message: string };

const KIND_LABEL: Record<DeriveKind, string> = { COPY: "Kopia", RESUMPTION: "Reasumpcja", RETRY: "Ponowienie" };

export async function deriveVote(sourceId: string, kind: DeriveKind, userId: string): Promise<DeriveResult> {
  const src = await prisma.vote.findUnique({
    where: { id: sourceId },
    include: { options: { orderBy: { order: "asc" } }, roster: { select: { userId: true, lastName: true, firstName: true, excludedFromVote: true, seatRole: true, seatOwnerUserId: true } } },
  });
  if (!src) return { ok: false, status: 404, message: "Not found" };
  if (kind === "RESUMPTION" && src.status !== VoteStatus.CLOSED)
    return { ok: false, status: 400, message: "Reasumpcja dotyczy zakończonego głosowania." };
  if (kind === "RETRY" && src.status !== VoteStatus.INTERRUPTED)
    return { ok: false, status: 400, message: "Ponowienie dotyczy przerwanego głosowania." };
  if (kind === "COPY" && src.status === VoteStatus.OPEN)
    return { ok: false, status: 400, message: "Trwającego głosowania nie można skopiować." };

  const differences: string[] = [];
  const features = await getFeatures();
  const off = (k: Parameters<typeof featureDef>[0]) => !features[k];

  // Funkcje bez których głosowanie zmieniłoby sens - odmowa zamiast cichej zmiany.
  if (src.type === "PACKAGE" && off("packageVotes")) return { ok: false, status: 403, message: `Funkcja „${featureDef("packageVotes").name}” jest wyłączona.` };
  if (src.orgUnitIds.length > 0 && off("jointCommittees")) return { ok: false, status: 403, message: `Funkcja „${featureDef("jointCommittees").name}” jest wyłączona.` };
  if ((src.weighted || src.splitVoting) && off("weightedVotes")) return { ok: false, status: 403, message: `Funkcja „${featureDef("weightedVotes").name}” jest wyłączona.` };
  if (src.splitVoting && off("splitVoting")) return { ok: false, status: 403, message: `Funkcja „${featureDef("splitVoting").name}” jest wyłączona.` };
  if (src.pollMode && off("polls")) return { ok: false, status: 403, message: `Funkcja „${featureDef("polls").name}” jest wyłączona.` };

  // Organ: tylko grupy nadal przypisane do posiedzenia; jedna komisja zostaje jedną komisją.
  let orgUnitIds = src.orgUnitIds;
  if (orgUnitIds.length) {
    const linked = await prisma.meetingOrgUnit.findMany({ where: { meetingId: src.meetingId, orgUnitId: { in: orgUnitIds } }, select: { orgUnitId: true } });
    const ok = new Set(linked.map((l) => l.orgUnitId));
    if (ok.size !== orgUnitIds.length) {
      return { ok: false, status: 409, message: "Grupa głosowania źródłowego nie jest już przypisana do posiedzenia." };
    }
    orgUnitIds = orgUnitIds.filter((u) => ok.has(u));
  }

  const boothMode = src.boothMode && !off("booth");
  if (src.boothMode && !boothMode) differences.push("Tryb kotarkowy pominięty - funkcja jest wyłączona.");
  const pinRequired = src.pinRequired && !off("votePin");
  if (src.pinRequired && !pinRequired) differences.push("PIN pominięty - funkcja jest wyłączona.");
  else if (pinRequired) differences.push("Wymagany nowy PIN - ustaw go przed otwarciem.");

  const agendaItemId = src.agendaItemId && (await prisma.agendaItem.findFirst({ where: { id: src.agendaItemId, meetingId: src.meetingId }, select: { id: true } })) ? src.agendaItemId : null;
  if (src.agendaItemId && !agendaItemId) differences.push("Punkt porządku obrad nie istnieje - pozycja bez punktu.");

  // Wyłączenia: te same osoby, o ile nadal uczestniczą w posiedzeniu.
  const mps = await prisma.meetingParticipant.findMany({
    where: { meetingId: src.meetingId },
    select: { id: true, userId: true, hasVotingRight: true, excludedFromMeeting: true, excludedFromVoteIds: true, deputyForUserId: true, proxySeatUserId: true, seatActiveUserId: true, seatRestrictions: true, isInvitedGuest: true, meetingId: true, attendance: { select: { status: true, confirmedAt: true } }, user: { select: { firstName: true, lastName: true } } },
  });
  const excludedUsers = new Set<string>([
    ...mps.filter((m) => m.excludedFromVoteIds.includes(src.id)).map((m) => m.userId),
    ...src.roster.filter((r) => r.excludedFromVote && r.userId).map((r) => r.userId as string),
  ]);
  const name = (uid: string) => {
    const m = mps.find((x) => x.userId === uid)?.user ?? src.roster.find((r) => r.userId === uid);
    return m ? `${m.firstName} ${m.lastName}`.trim() : "osoba usunięta";
  };
  const excludeMps = mps.filter((m) => excludedUsers.has(m.userId));
  for (const uid of excludedUsers) if (!mps.some((m) => m.userId === uid)) differences.push(`Wyłączenie pominięte: ${name(uid)} nie uczestniczy już w posiedzeniu.`);
  for (const m of excludeMps) if (!m.hasVotingRight || m.excludedFromMeeting) differences.push(`Wyłączona osoba ${name(m.userId)} nie ma obecnie prawa głosu w posiedzeniu.`);

  // Reprezentacja miejsc: kto głosował za członka wtedy i kto reprezentuje miejsce teraz (informacja).
  if (src.roster.length) {
    const seats = await currentSeats(mps);
    const actingThen = new Map(src.roster.filter((r) => r.seatRole === "ACTING" && r.seatOwnerUserId && r.userId).map((r) => [r.seatOwnerUserId as string, r.userId as string]));
    const owners = new Set<string>([...actingThen.keys(), ...[...seats.values()].filter((s) => s.role === "ACTING").map((s) => s.ownerUserId)]);
    for (const owner of owners) {
      const then = actingThen.get(owner) ?? owner;
      const nowS = seats.get(owner);
      const now = nowS?.role === "REPLACED" ? nowS.partnerUserId : owner;
      if (then !== now) differences.push(`Miejsce ${name(owner)}: wtedy reprezentował(a) ${name(then)}, obecnie ${name(now)}.`);
    }
  }

  // Ponowienie przerwanej reasumpcji jest nadal reasumpcją tego samego głosowania (łańcuch bez przerwy).
  const retryOfResumption = kind === "RETRY" && src.sourceKind === "RESUMPTION" && !!src.sourceVoteId;
  const link = retryOfResumption ? { sourceVoteId: src.sourceVoteId, sourceKind: "RESUMPTION" } : kind === "COPY" ? { sourceVoteId: null, sourceKind: null } : { sourceVoteId: src.id, sourceKind: kind };
  const prefix = kind === "RESUMPTION" ? "Reasumpcja: " : "";
  const title = prefix && !src.title.startsWith(prefix) ? `${prefix}${src.title}`.slice(0, 5000) : src.title;
  const linked = kind !== "COPY";

  const vote = await prisma.$transaction(async (tx) => {
    const v = await tx.vote.create({
      data: {
        meetingId: src.meetingId,
        agendaItemId,
        adHoc: agendaItemId ? false : src.adHoc || !!src.agendaItemId,
        contextLabel: agendaItemId ? null : src.contextLabel,
        title,
        description: src.description,
        type: src.type,
        visibility: src.visibility,
        majority: src.majority,
        majorityKind: src.majorityKind,
        majorityBase: src.majorityBase,
        customMajorityFormula: src.customMajorityFormula,
        abstainCounts: src.abstainCounts,
        minSelections: src.minSelections,
        maxSelections: src.maxSelections,
        pollMode: src.pollMode,
        weighted: src.weighted, quorumByWeight: src.quorumByWeight, majorityByWeight: src.majorityByWeight, splitVoting: src.splitVoting,
        pinRequired,
        pinCode: null,
        requireAllPositions: src.requireAllPositions,
        firstVoteFinal: src.firstVoteFinal,
        boothMode,
        exclusionsReduceBase: src.exclusionsReduceBase,
        orgUnitIds,
        scopeJoint: src.scopeJoint,
        status: VoteStatus.READY,
        // Reasumpcja i ponowienie: ta sama wersja projektu i powiązanie ze źródłem.
        draftVersionId: linked ? src.draftVersionId : null,
        ...link,
        options: src.options.length
          ? { create: src.options.map((o) => ({ order: o.order, label: o.label, positionNumber: o.positionNumber, description: o.description })) }
          : undefined,
      },
    });
    for (const m of excludeMps) {
      await tx.meetingParticipant.update({ where: { id: m.id }, data: { excludedFromVoteIds: [...new Set([...m.excludedFromVoteIds, v.id])] } });
    }
    await audit({
      action: kind === "COPY" ? "VOTE_COPIED" : kind === "RESUMPTION" ? "VOTE_RESUMPTION_CREATED" : "VOTE_RETRY_CREATED",
      description: `${KIND_LABEL[kind]} głosowania${src.number != null ? ` nr ${src.number}` : ""}: ${src.title}`,
      meetingId: src.meetingId,
      userId,
      metadata: { voteId: v.id, sourceVoteId: src.id, kind, retryOfResumption, differences } as Prisma.JsonObject,
    }, tx);
    return v;
  });
  return { ok: true, voteId: vote.id, differences };
}
