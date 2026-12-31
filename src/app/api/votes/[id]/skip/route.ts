import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { publishToMeeting } from "@/lib/events";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";

const schema = z.object({ skipped: z.boolean() });

/**
 * POST - pominięcie przygotowanej pozycji (zwykłe, odrębne od bezprzedmiotowości) albo jego cofnięcie.
 * Pozycja zostaje przygotowana; propozycja kolejnej pozycji ją omija. Bez uzasadnienia.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("vote skip", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const v = await prisma.vote.findUnique({ where: { id }, select: { meetingId: true, status: true, title: true, number: true } });
    if (!v) throw new HttpError(404, "Nie znaleziono głosowania.");
    if (v.status !== "READY" && v.status !== "DRAFT") throw new HttpError(409, "Pominąć można tylko pozycję przygotowaną.");
    const r = await prisma.vote.updateMany({ where: { id, status: { in: ["READY", "DRAFT"] } }, data: { skippedAt: parsed.data.skipped ? new Date() : null } });
    if (!r.count) throw new HttpError(409, "Stan pozycji zmienił się w międzyczasie.");
    await audit({ action: "VOTE_SKIPPED", description: `${parsed.data.skipped ? "Pominięto" : "Przywrócono pominiętą"} pozycję: ${v.title}`, meetingId: v.meetingId, userId: session.user.id, metadata: { voteId: id, skipped: parsed.data.skipped } });
    publishToMeeting(v.meetingId, { type: "meeting.updated" });
    return NextResponse.json({ ok: true });
  });
}
