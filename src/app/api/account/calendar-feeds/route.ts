import { featureGate } from "@/lib/features";
import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { appOrigin, validationError } from "@/lib/http";

const schema = z.object({ scope: z.enum(["ALL", "ORG_UNIT", "MINE"]), orgUnitId: z.string().max(64).nullable().optional() });

async function me() {
  const session = await auth();
  if (!session?.user?.id || (session.user.role !== "OPERATOR" && session.user.role !== "PARTICIPANT")) return null;
  return session.user;
}

/** Subskrypcje kalendarza zalogowanej osoby (adresy z tokenem). */
export async function GET(req: Request) {
  const gate = await featureGate("GET", "calendar"); if (gate) return gate;
  const user = await me();
  if (!user) return new NextResponse("Unauthorized", { status: 401 });
  const [feeds, units] = await Promise.all([
    prisma.calendarFeed.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } }),
    prisma.orgUnit.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const origin = appOrigin(req);
  return NextResponse.json({
    feeds: feeds.map((f) => ({ id: f.id, scope: f.scope, orgUnitId: f.orgUnitId, url: `${origin}/api/calendar/${f.token}.ics`, lastAccessAt: f.lastAccessAt })),
    units,
  });
}

export async function POST(req: Request) {
  const gate = await featureGate("POST", "calendar"); if (gate) return gate;
  const user = await me();
  if (!user) return new NextResponse("Unauthorized", { status: 401 });
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return validationError(parsed.error);
  const { scope } = parsed.data;
  const orgUnitId = scope === "ORG_UNIT" ? parsed.data.orgUnitId ?? null : null;
  if (scope === "ORG_UNIT" && !(orgUnitId && (await prisma.orgUnit.findUnique({ where: { id: orgUnitId }, select: { id: true } }))))
    return new NextResponse("Wybierz organ.", { status: 400 });
  if ((await prisma.calendarFeed.count({ where: { userId: user.id } })) >= 20) return new NextResponse("Limit: 20 subskrypcji.", { status: 409 });
  const existing = await prisma.calendarFeed.findFirst({ where: { userId: user.id, scope, orgUnitId } });
  if (existing) return new NextResponse("Ta subskrypcja już istnieje.", { status: 409 });
  const f = await prisma.calendarFeed.create({ data: { userId: user.id, scope, orgUnitId, token: randomBytes(24).toString("base64url") } });
  return NextResponse.json({ ok: true, id: f.id });
}
