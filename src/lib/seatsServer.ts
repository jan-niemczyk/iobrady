import { prisma } from "@/lib/db";
import { lastSeenAt } from "@/lib/events";
import { isEnabled } from "@/lib/features";
import { resolveSeats, type SeatPerson } from "@/lib/seats";

/**
 * Zasady miejsc członek-zastępca. Moduł „Zastępstwa i upoważnienia” wyłączony: bez przekazania
 * i bez zastępstwa automatycznego - głos zostaje przy członku, zastępca nie zyskuje prawa głosu
 * (skład się nie rozszerza). Trwające głosowanie ma migawkę składu z chwili otwarcia.
 */
export async function seatRules() {
  const on = await isEnabled("deputies");
  const s = on ? await prisma.settings.findUnique({ where: { id: "singleton" }, select: { deputyAutoMinutes: true } }) : null;
  return { autoMinutes: on ? (s?.deputyAutoMinutes ?? null) : null, handover: on, lastSeen: lastSeenAt };
}

/** Bieżące miejsca członek-zastępca posiedzenia (zasady z ustawień, stan połączenia z serwera). */
export async function currentSeats(people: SeatPerson[]) {
  if (!people.some((p) => p.deputyForUserId)) return new Map<string, never>() as ReturnType<typeof resolveSeats>;
  return resolveSeats(people, await seatRules());
}
