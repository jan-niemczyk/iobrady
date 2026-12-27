import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { groupsOf, type JointGroup } from "@/lib/jointLabel";

export { discussionKey, groupOfItem, groupsOf, jointLabel, listMatches, listWhere, type DiscussionItem, type JointGroup } from "@/lib/jointLabel";

type Db = Prisma.TransactionClient | typeof prisma;

/** Grupy dyskusji łącznej posiedzenia (tylko grupy z co najmniej dwoma punktami). */
export async function jointGroups(db: Db, meetingId: string): Promise<JointGroup[]> {
  const items = await db.agendaItem.findMany({
    where: { meetingId },
    orderBy: { order: "asc" },
    select: { id: true, number: true, title: true, order: true, unnumbered: true, discussionLeadId: true },
  });
  return groupsOf(items);
}

