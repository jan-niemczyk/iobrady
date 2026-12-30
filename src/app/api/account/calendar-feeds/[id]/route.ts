import { featureGate } from "@/lib/features";
import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";

async function own(id: string) {
  const session = await auth();
  if (!session?.user?.id) return null;
  return prisma.calendarFeed.findFirst({ where: { id, userId: session.user.id } });
}

/** PATCH - nowy adres (stary przestaje działać). */
export async function PATCH(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("PATCH", "calendar"); if (gate) return gate;
  const f = await own((await ctx.params).id);
  if (!f) return new NextResponse("Not found", { status: 404 });
  await prisma.calendarFeed.update({ where: { id: f.id }, data: { token: randomBytes(24).toString("base64url"), lastAccessAt: null } });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("DELETE", "calendar"); if (gate) return gate;
  const f = await own((await ctx.params).id);
  if (!f) return new NextResponse("Not found", { status: 404 });
  await prisma.calendarFeed.delete({ where: { id: f.id } });
  return NextResponse.json({ ok: true });
}
