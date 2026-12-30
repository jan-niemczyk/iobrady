import { isEnabled } from "@/lib/features";
import type { Prisma, PrismaClient } from "@prisma/client";
import { readAssignments, sanitizeItems, planUsable, type PlanItem } from "@/lib/roomPlan";

type Db = PrismaClient | Prisma.TransactionClient;

export interface PlanSnapshot {
  layoutId: string;
  version: number;
  /** Miejsca i stoły (bez mównicy) - geometria z chwili otwarcia. */
  items: PlanItem[];
  /** seatId -> userId */
  seats: Record<string, string>;
}

/** Zatwierdzony plan posiedzenia: wybrany wariant albo domyślny plan sali. */
export async function meetingLayout(db: Db, meetingId: string) {
  const m = await db.meeting.findUnique({ where: { id: meetingId }, select: { roomId: true, roomLayoutId: true, seatAssignments: true, room: { select: { defaultLayoutId: true } } } });
  if (!m?.roomId) return null;
  const layoutId = m.roomLayoutId ?? m.room?.defaultLayoutId ?? null;
  if (!layoutId) return null;
  const l = await db.roomLayout.findFirst({ where: { id: layoutId, roomId: m.roomId } });
  const items = sanitizeItems(l?.items);
  if (!l || !items || !planUsable(items)) return null;
  return { layoutId: l.id, version: l.version, items, assignments: readAssignments(m.seatAssignments) };
}

/**
 * Migawka planu przy otwarciu głosowania (rozdz. 18.3): późniejsze przemeblowanie nie zmienia
 * prezentacji tego głosowania. Tylko głosowania jawne i tylko przy włączonym ustawieniu instancji.
 */
export async function planSnapshotFor(db: Db, meetingId: string, visibility: string): Promise<PlanSnapshot | null> {
  if (visibility === "SECRET") return null;
  const s = await db.settings.findUnique({ where: { id: "singleton" }, select: { roomPlanEnabled: true } });
  if (!s?.roomPlanEnabled || !(await isEnabled("roomPlan"))) return null;
  const l = await meetingLayout(db, meetingId);
  if (!l) return null;
  const items = l.items.filter((i) => i.k !== "podium");
  const ids = new Set(items.filter((i) => i.k === "seat").map((i) => i.id));
  const seats: Record<string, string> = {};
  for (const [sid, uid] of Object.entries(l.assignments.seats)) if (ids.has(sid)) seats[sid] = uid;
  return { layoutId: l.layoutId, version: l.version, items, seats };
}

export function readSnapshot(raw: unknown): PlanSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<PlanSnapshot>;
  const items = sanitizeItems(r.items);
  if (!items || !planUsable(items)) return null;
  return { layoutId: String(r.layoutId ?? ""), version: Number(r.version ?? 0), items, seats: readAssignments({ seats: r.seats }).seats };
}
