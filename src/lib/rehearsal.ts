import { prisma } from "@/lib/db";
import { newMeetingId } from "@/lib/ids";
import { newDisplayToken } from "@/lib/displayAccess";
import { audit } from "@/lib/audit";
import { HttpError } from "@/lib/booth";
import { applyBlueprint, applySettings, blueprintOf, cleanSettings } from "@/lib/meetingCopy";

/**
 * Rozdz. 21: próba posiedzenia. Kopia porządku, materiałów, głosowań (przygotowanych), ustawień,
 * składu z grupami i planu sali. Bez obecności, głosów i czasów. Punkty nie są wiązane z projektami
 * uchwał, więc próba nie zmienia rejestrów (wynik projektu, numer uchwały, opinie komisji).
 * Próba jest poza zestawieniami obecności, kalendarzem, widokiem publicznym i zawiadomieniami.
 */
export const REHEARSAL_PREFIX = "Próba - ";

export async function createRehearsal(sourceId: string, userId: string): Promise<string> {
  const src = await prisma.meeting.findUnique({
    where: { id: sourceId },
    include: { orgUnits: { select: { orgUnitId: true } }, participants: { include: { units: true } } },
  });
  if (!src) throw new HttpError(404, "Nie znaleziono posiedzenia.");
  if (src.isRehearsal) throw new HttpError(400, "To już jest próba posiedzenia.");

  const items = (await blueprintOf(src.id, { withMaterials: true })).map((it) => ({ ...it, resolutionDraftId: null }));
  const id = newMeetingId();
  await prisma.$transaction(async (tx) => {
    await tx.meeting.create({
      data: {
        id, displayToken: newDisplayToken(), isRehearsal: true, rehearsalOfId: src.id,
        number: src.number, name: `${REHEARSAL_PREFIX}${src.name}`.slice(0, 300), description: src.description,
        scheduledAt: new Date(), status: "PREPARED", location: src.location, meetingType: src.meetingType,
        publicEnabled: false,
        roomId: src.roomId, roomLayoutId: src.roomLayoutId, seatAssignments: src.seatAssignments ?? undefined,
      },
    });
    await applySettings(tx, id, cleanSettings(src));
    if (src.orgUnits.length) await tx.meetingOrgUnit.createMany({ data: src.orgUnits.map((u) => ({ meetingId: id, orgUnitId: u.orgUnitId })) });
    for (const p of src.participants) {
      const { id: _pid, meetingId: _mid, units, ...rest } = p;
      void _pid; void _mid;
      await tx.meetingParticipant.create({
        data: {
          ...rest, meetingId: id, excludedFromVoteIds: [], priorityAgendaItemId: null, priorityAgendaItemIds: [],
          units: { create: units.map((u) => ({ orgUnitId: u.orgUnitId, hasVotingRight: u.hasVotingRight, functionName: u.functionName })) },
        },
      });
    }
    const r = await applyBlueprint(tx, id, items, { content: true, materials: true, settings: true, votes: true }, { userId });
    // Głosowania bez punktu porządku (blueprint kopiuje tylko głosowania punktów).
    const loose = await tx.vote.findMany({
      where: { meetingId: src.id, agendaItemId: null, adHoc: false, status: { not: "CANCELLED" } },
      orderBy: { createdAt: "asc" }, include: { options: { orderBy: { order: "asc" } } },
    });
    const units = new Set(src.orgUnits.map((u) => u.orgUnitId));
    for (const v of loose) {
      const orgUnitIds = v.orgUnitIds.filter((u) => units.has(u));
      await tx.vote.create({
        data: {
          meetingId: id, title: v.title, description: v.description, type: v.type, visibility: v.visibility,
          majorityKind: v.majorityKind, majorityBase: v.majorityBase, minSelections: v.minSelections, maxSelections: v.maxSelections,
          pinRequired: v.pinRequired, requireAllPositions: v.requireAllPositions, firstVoteFinal: v.firstVoteFinal,
          boothMode: v.boothMode && v.visibility === "SECRET", exclusionsReduceBase: v.exclusionsReduceBase,
          pollMode: v.type === "LIST" && v.pollMode === true,
          weighted: v.weighted, quorumByWeight: v.quorumByWeight, majorityByWeight: v.majorityByWeight, splitVoting: v.splitVoting,
          orgUnitIds, scopeJoint: v.scopeJoint && orgUnitIds.length > 1, status: "READY",
          options: { create: v.options.map((o, k) => ({ order: k, label: o.label, positionNumber: o.positionNumber, description: o.description })) },
        },
      });
      r.votes++;
    }
    await audit({
      action: "MEETING_REHEARSAL_CREATED",
      description: `Utworzono próbę posiedzenia ${src.number}: ${r.items} pkt, ${r.votes} głos., ${r.materials} mat.`,
      meetingId: id, userId, metadata: { sourceMeetingId: src.id, ...r },
    }, tx);
  }, { timeout: 120000 });
  return id;
}

const REHEARSAL_REGISTERS = "Próba posiedzenia nie zmienia rejestrów projektów i uchwał.";

/** Blokada operacji rejestrowych dla głosowań i punktów próby. */
export async function assertNotRehearsal(meetingId: string | null | undefined, message = REHEARSAL_REGISTERS): Promise<void> {
  if (!meetingId) return;
  const m = await prisma.meeting.findUnique({ where: { id: meetingId }, select: { isRehearsal: true } });
  if (m?.isRehearsal) throw new HttpError(409, message);
}

export async function isRehearsal(meetingId: string | null | undefined): Promise<boolean> {
  if (!meetingId) return false;
  return !!(await prisma.meeting.findUnique({ where: { id: meetingId }, select: { isRehearsal: true } }))?.isRehearsal;
}
