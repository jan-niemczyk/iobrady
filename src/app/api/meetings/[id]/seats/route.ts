import { NextResponse } from "next/server";
import { loginSchema } from "@/lib/login";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { publishToMeeting } from "@/lib/events";
import { randomPassword } from "@/lib/randomPassword";
import { GRANTOR_KINDS, RESTRICTION_KEYS, requireSeatsModule, revokeProxy, seatsOverview, setActive, setEntity, setProxy, setRestrictions } from "@/lib/seatAdmin";
import type { SeatRestriction } from "@/lib/seats";

/**
 * Miejsca posiedzenia (etap 3/8): GET - przegląd z historią; POST - czynność na miejscu.
 * Weryfikacja dokumentu upoważnienia odbywa się poza systemem (bez plików i zatwierdzania).
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("seats GET", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    return NextResponse.json(await seatsOverview(id));
  });
}

const restrictions = z.array(z.enum(RESTRICTION_KEYS as [SeatRestriction, ...SeatRestriction[]])).max(5);
const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("proxy"),
    memberUserId: z.string().max(64),
    person: z.union([
      z.object({ userId: z.string().max(64) }),
      z.object({ firstName: z.string().trim().min(1).max(100), lastName: z.string().trim().min(1).max(100), email: loginSchema }),
    ]),
    replacesUserId: z.string().max(64).nullable().optional(),
    grantorKind: z.enum(GRANTOR_KINDS),
    restrictions: restrictions.optional(),
  }),
  z.object({ action: z.literal("revoke"), memberUserId: z.string().max(64) }),
  z.object({ action: z.literal("active"), memberUserId: z.string().max(64), activeUserId: z.string().max(64).nullable() }),
  z.object({ action: z.literal("restrictions"), userId: z.string().max(64), restrictions }),
  z.object({ action: z.literal("entity"), memberUserId: z.string().max(64), representedEntity: z.string().max(200).nullable() }),
]);

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("seats POST", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const p = schema.safeParse(await req.json().catch(() => ({})));
    if (!p.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const meeting = await prisma.meeting.findUnique({ where: { id }, select: { status: true } });
    if (!meeting) throw new HttpError(404, "Nie znaleziono posiedzenia.");
    const d = p.data;
    let out: Record<string, unknown> = {};
    if (d.action === "proxy") {
      out = await setProxy(id, d, session.user.id, async (n) => {
        const password = randomPassword();
        const u = await prisma.user.create({ data: { email: n.email, firstName: n.firstName, lastName: n.lastName, role: "PARTICIPANT", passwordHash: await bcrypt.hash(password, 10) } });
        return { id: u.id, password };
      });
    } else if (d.action === "revoke") out = await revokeProxy(id, d.memberUserId, session.user.id);
    else if (d.action === "active") out = await setActive(id, d.memberUserId, d.activeUserId, session.user.id);
    else if (d.action === "restrictions") { await requireSeatsModule(); out = await setRestrictions(id, d.userId, d.restrictions, session.user.id); }
    else { await requireSeatsModule(); await setEntity(id, d.memberUserId, d.representedEntity, session.user.id); }
    publishToMeeting(id, { type: "meeting.updated" });
    return NextResponse.json({ ok: true, ...out });
  });
}
