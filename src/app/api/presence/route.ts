import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { leavePresence, othersAt, PRESENCE_KEY, touchPresence } from "@/lib/editPresence";

const schema = z.object({ key: z.string().regex(PRESENCE_KEY), tab: z.string().regex(/^[A-Za-z0-9_-]{6,40}$/), leave: z.boolean().optional() });

/** POST - zgłoszenie obecności przy edycji elementu; zwraca inne osoby edytujące ten element. */
export async function POST(req: Request) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return new NextResponse("Bad request", { status: 400 });
  const { key, tab, leave } = parsed.data;
  if (leave) { leavePresence(key, tab); return NextResponse.json({ others: [] }); }
  touchPresence(key, tab, { id: session.user.id, name: `${session.user.firstName} ${session.user.lastName}` });
  return NextResponse.json({ others: othersAt(key, session.user.id) });
}
