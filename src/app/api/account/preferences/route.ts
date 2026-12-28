import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { validationError } from "@/lib/http";

const schema = z.object({
  voteConfirm: z.boolean().optional(),
  notifyEmail: z.array(z.enum(["MEETING", "INQUIRY", "INFO"])).max(3).optional(),
  notifyDigest: z.boolean().optional(),
});

/** Preferencje własne zalogowanej osoby (bez uprawnień do cudzych kont). */
export async function PATCH(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return new NextResponse("Unauthorized", { status: 401 });
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return validationError(parsed.error);
  const data = { ...parsed.data, ...(parsed.data.notifyEmail ? { notifyEmail: [...new Set(parsed.data.notifyEmail)] } : {}) };
  await prisma.user.update({ where: { id: session.user.id }, data });
  return NextResponse.json({ ok: true });
}
