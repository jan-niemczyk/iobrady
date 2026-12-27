import { auth } from "@/lib/auth";
import { jointGroups } from "@/lib/jointDiscussion";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { priorityAppliesTo } from "@/lib/priority";

/**
 * Zwraca listy mówców punktów porządku, do których bieżący uczestnik może się sam zapisać
 * (operator włączył „Zapisy uczestników"). Obejmuje także punkty jeszcze nierozpoczęte.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });

  const { id: meetingId } = await ctx.params;

  const mp = await prisma.meetingParticipant.findUnique({
    where: { meetingId_userId: { meetingId, userId: session.user.id } },
  });
  if (!mp) return new NextResponse("Nie jest uczestnikiem", { status: 403 });
  // Wykluczony z posiedzenia nie może się zapisywać.
  if (mp.excludedFromMeeting) return NextResponse.json({ lists: [] });

  const lists = await prisma.speakerList.findMany({
    where: {
      meetingId,
      kind: "DISCUSSION",
      selfSignupEnabled: true,
      visibleToParticipants: true,
      OR: [{ agendaItemId: { not: null } }, { jointLeadId: { not: null } }],
    },
    include: {
      agendaItem: true,
      entries: { where: { status: { in: ["WAITING", "SPEAKING"] } }, select: { userId: true, priority: true } },
    },
  });

  // Dyskusja łączna: wspólna lista występuje raz, z oznaczeniem grupy i tytułami punktów.
  const groups = lists.some((l) => l.jointLeadId) ? await jointGroups(prisma, meetingId) : [];
  const groupItems = lists.some((l) => l.jointLeadId)
    ? await prisma.agendaItem.findMany({ where: { meetingId, discussionLeadId: { not: null } }, select: { id: true, status: true, hiddenFromDisplay: true } })
    : [];
  type View = { l: (typeof lists)[number]; number: string; title: string; status: string; hidden: boolean; itemIds: string[] };
  const view: View[] = lists.flatMap((l): View[] => {
    if (l.agendaItem) return [{ l, number: l.agendaItem.number, title: l.agendaItem.title, status: l.agendaItem.status, hidden: l.agendaItem.hiddenFromDisplay, itemIds: [l.agendaItem.id] }];
    const g = groups.find((x) => x.leadId === l.jointLeadId);
    if (!g) return [];
    const members = groupItems.filter((i) => g.items.some((x) => x.id === i.id));
    const allPending = members.every((i) => i.status === "PENDING");
    return [{ l, number: g.items[0].number, title: `${g.label}: ${g.items.map((i) => i.title).join("; ")}`, status: allPending ? "PENDING" : "CURRENT", hidden: members.every((i) => i.hiddenFromDisplay), itemIds: g.items.map((i) => i.id) }];
  });

  return NextResponse.json({
    lists: view
      // D1/D2: zapisy tylko do punktów jeszcze nierozpoczętych. Bieżący i zakończone znikają.
      .filter((v) => !v.hidden && v.status === "PENDING")
      .map(({ l, ...v }) => ({
        listId: l.id,
        agendaNumber: v.number,
        agendaTitle: v.title,
        agendaStatus: v.status,
        allowRegular: l.allowRegular,
        mySignedUp: l.entries.some((e) => e.userId === session.user.id),
        // Zapis z priorytetem (nadal zwykły zapis) - tylko gdy prawo priorytetu obejmuje ten punkt.
        canPriority: v.itemIds.some((x) => priorityAppliesTo(mp, x)),
        myPriority: l.entries.some((e) => e.userId === session.user.id && e.priority),
        waitingCount: l.entries.length,
      }))
      .sort((a, b) => a.agendaNumber.localeCompare(b.agendaNumber, "pl", { numeric: true })),
  });
}
