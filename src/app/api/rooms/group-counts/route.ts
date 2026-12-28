import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { guarded } from "@/lib/routeGuard";
import { requireOperator } from "@/lib/registers";

/**
 * GET /api/rooms/group-counts?meetingId=... - liczebność grup politycznych do „Generuj sektory”
 * (rozdz. 18.4). Z posiedzeniem: jego uczestnicy z prawem głosu; bez - aktywni uczestnicy systemu.
 * Osoba ma jedną grupę (User.groupId), więc nikt nie jest liczony dwukrotnie.
 */
export async function GET(req: Request) {
  return guarded("room group counts", async () => {
    await requireOperator();
    const meetingId = new URL(req.url).searchParams.get("meetingId");
    const users = meetingId
      ? (await prisma.meetingParticipant.findMany({ where: { meetingId, hasVotingRight: true }, select: { user: { select: { groupId: true } } } })).map((p) => p.user)
      : await prisma.user.findMany({ where: { role: "PARTICIPANT", active: true }, select: { groupId: true } });
    const groups = await prisma.group.findMany({ select: { id: true, name: true, shortName: true } });
    const counts = new Map<string | null, number>();
    for (const u of users) counts.set(u.groupId, (counts.get(u.groupId) ?? 0) + 1);
    const out = groups.filter((g) => counts.get(g.id)).map((g) => ({ groupId: g.id as string | null, name: g.shortName || g.name, count: counts.get(g.id)! }));
    out.sort((a, b) => b.count - a.count);
    if (counts.get(null)) out.push({ groupId: null, name: "Niezrzeszeni", count: counts.get(null)! });
    return NextResponse.json({ groups: out });
  });
}
