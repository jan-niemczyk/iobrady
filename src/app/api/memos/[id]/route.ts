import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canManageMeeting } from "@/lib/canManage";

const schema = z.union([
  z.object({ toggleStep: z.number().int().min(0).max(200) }),
  z.object({ content: z.string().trim().min(1).max(5000) }),
]);

async function load(id: string) {
  return prisma.agendaItemMemo.findUnique({ where: { id }, include: { agendaItem: { select: { meetingId: true } } } });
}

/** Odhaczenie czynności ze ściągi (prowadzący, obsługa) albo zmiana treści (autor). */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const memo = await load(id);
  if (!memo) return new NextResponse("Not found", { status: 404 });
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return new NextResponse("Bad request", { status: 400 });
  const d = parsed.data;
  if ("toggleStep" in d) {
    if (memo.kind !== "CHAIR_HINT" || !(await canManageMeeting(session, memo.agendaItem.meetingId))) return new NextResponse("Forbidden", { status: 403 });
    const done = new Set(memo.doneSteps);
    if (done.has(d.toggleStep)) done.delete(d.toggleStep); else done.add(d.toggleStep);
    await prisma.agendaItemMemo.update({ where: { id }, data: { doneSteps: [...done].sort((a, b) => a - b) } });
    return NextResponse.json({ ok: true });
  }
  if (memo.authorId !== session.user.id) return new NextResponse("Forbidden", { status: 403 });
  await prisma.agendaItemMemo.update({ where: { id }, data: { content: d.content, doneSteps: [] } });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const memo = await load(id);
  if (!memo) return new NextResponse("Not found", { status: 404 });
  if (memo.authorId !== session.user.id) return new NextResponse("Forbidden", { status: 403 });
  await prisma.agendaItemMemo.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
