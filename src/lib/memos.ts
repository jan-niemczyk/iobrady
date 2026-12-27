import { prisma } from "@/lib/db";
import { canManageMeeting } from "@/lib/canManage";

type SessionLike = { user: { id: string; role: string } };

export const MEMO_KINDS = ["CHAIR_HINT", "SHARED", "PROTOCOL", "SPEECH"] as const;
export type MemoKind = typeof MEMO_KINDS[number];

/**
 * Widoczność notatek punktu (rozdz. 11): wskazówki, treści do protokołu i streszczenia - obsługa
 * i prowadzący posiedzenia; notatka dla obsługi - autor i wskazani odbiorcy. Nic nie jest publiczne.
 */
export async function visibleMemoWhere(session: SessionLike, meetingId: string, agendaItemIds: string[]) {
  const manage = await canManageMeeting(session, meetingId);
  const me = session.user.id;
  return {
    agendaItemId: { in: agendaItemIds },
    OR: [
      { authorId: me },
      { kind: "SHARED", recipientIds: { has: me } },
      ...(manage ? [{ kind: { in: ["CHAIR_HINT", "PROTOCOL", "SPEECH"] } }] : []),
    ],
  };
}

export async function memoView(memos: Awaited<ReturnType<typeof prisma.agendaItemMemo.findMany>>, me: string) {
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(memos.flatMap((m) => [m.authorId, ...m.recipientIds]))] } },
    select: { id: true, firstName: true, lastName: true },
  });
  const name = new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName}`]));
  return memos.map((m) => ({
    id: m.id, agendaItemId: m.agendaItemId, kind: m.kind, content: m.content,
    steps: m.kind === "CHAIR_HINT" ? m.content.split("\n").map((s) => s.trim()).filter(Boolean) : [],
    doneSteps: m.doneSteps, speakerName: m.speakerName, isQuote: m.isQuote,
    author: name.get(m.authorId) ?? "-", mine: m.authorId === me,
    recipients: m.recipientIds.map((id) => name.get(id) ?? "-"),
    updatedAt: m.updatedAt.toISOString(),
  }));
}
