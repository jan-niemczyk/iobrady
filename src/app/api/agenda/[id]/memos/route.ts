import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canManageMeeting } from "@/lib/canManage";
import { MEMO_KINDS, memoView, visibleMemoWhere } from "@/lib/memos";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const item = await prisma.agendaItem.findUnique({ where: { id }, select: { meetingId: true } });
  if (!item) return new NextResponse("Not found", { status: 404 });
  const memos = await prisma.agendaItemMemo.findMany({ where: await visibleMemoWhere(session, item.meetingId, [id]), orderBy: { createdAt: "asc" } });
  // Obsługa, której można udostępnić notatkę: konta operatorów.
  const staff = session.user.role === "OPERATOR"
    ? (await prisma.user.findMany({ where: { role: "OPERATOR", active: true }, select: { id: true, firstName: true, lastName: true }, orderBy: { lastName: "asc" } }))
        .filter((u) => u.id !== session.user.id).map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}` }))
    : [];
  return NextResponse.json({ memos: await memoView(memos, session.user.id), staff });
}

const schema = z.object({
  kind: z.enum(MEMO_KINDS),
  content: z.string().trim().min(1).max(5000),
  recipientIds: z.array(z.string().max(64)).max(20).optional().default([]),
  speakerName: z.string().trim().max(200).optional().nullable(),
  isQuote: z.boolean().optional().default(false),
});

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const item = await prisma.agendaItem.findUnique({ where: { id }, select: { meetingId: true } });
  if (!item) return new NextResponse("Not found", { status: 404 });
  if (!(await canManageMeeting(session, item.meetingId))) return new NextResponse("Forbidden", { status: 403 });
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return new NextResponse("Podaj treść.", { status: 400 });
  const d = parsed.data;
  if (d.kind === "SHARED" && d.recipientIds.length === 0) return new NextResponse("Wskaż odbiorców notatki.", { status: 400 });
  if (d.kind === "SHARED") {
    const ok = await prisma.user.count({ where: { id: { in: d.recipientIds }, role: "OPERATOR" } });
    if (ok !== new Set(d.recipientIds).size) return new NextResponse("Notatkę można udostępnić wyłącznie obsłudze.", { status: 400 });
  }
  if (d.kind === "SPEECH" && !d.speakerName) return new NextResponse("Podaj autora wypowiedzi.", { status: 400 });
  const memo = await prisma.agendaItemMemo.create({
    data: {
      agendaItemId: id, authorId: session.user.id, kind: d.kind, content: d.content,
      recipientIds: d.kind === "SHARED" ? [...new Set(d.recipientIds)] : [],
      speakerName: d.kind === "SPEECH" ? d.speakerName ?? null : null,
      isQuote: d.kind === "SPEECH" && d.isQuote,
    },
  });
  return NextResponse.json({ ok: true, id: memo.id });
}
