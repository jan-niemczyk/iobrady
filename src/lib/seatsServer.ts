import { prisma } from "@/lib/db";
import { lastSeenAt } from "@/lib/events";
import { resolveSeats, type SeatPerson } from "@/lib/seats";

/** Bieżące miejsca członek-zastępca posiedzenia (zasady z ustawień, stan połączenia z serwera). */
export async function currentSeats(people: SeatPerson[]) {
  if (!people.some((p) => p.deputyForUserId)) return new Map<string, never>() as ReturnType<typeof resolveSeats>;
  const s = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { deputyAutoMinutes: true } });
  return resolveSeats(people, { autoMinutes: s?.deputyAutoMinutes ?? null, lastSeen: lastSeenAt });
}
