import type { Prisma } from "@prisma/client";
import { comparePl } from "@/lib/sortPl";

/**
 * TRYB KOTARKOWY - głosowanie tajne, w którym radni wchodzą pojedynczo za kotarkę,
 * a operator udostępnia kartę wyłącznie osobie, która właśnie weszła (jedna kabina).
 *
 * Spójność: każde przejście stanu kabiny (udostępnienie, cofnięcie, przyjęcie głosu,
 * zamknięcie) wykonuje się w transakcji, która NAJPIERW blokuje głosowanie (lockVoteRow,
 * przyjęcie głosu: lockVoteForCast). Równoczesne żądania ustawiają się więc w jednoznacznej
 * kolejności: np. cofnięcie i wysłanie głosu - wygrywa to, które pierwsze zajmie blokadę;
 * drugie widzi już stan po pierwszym (głos przyjęty albo dostęp cofnięty).
 *
 * Tajność: stan kabiny (kto ma kartę, kto oddał głos) nie jest nigdy ujawniany razem z treścią
 * głosu - treść trafia do anonimowych liczników, jak w zwykłym głosowaniu tajnym. Marker
 * zapisuje tylko fakt oddania karty; treść głosu nie jest przechowywana nigdzie (lib/secretReset).
 */

export type Tx = Prisma.TransactionClient;

// Blokada głosowania ma dwa poziomy (blokada doradcza PostgreSQL na czas transakcji):
//  - wyłączna (lockVoteRow): otwarcie, edycja, wyłączenia, kabina, zamknięcie, przerwanie, anulowanie;
//  - współdzielona (lockVoteForCast): przyjęcie głosu.
// Głosy nie czekają więc na siebie nawzajem, a każda zmiana stanu czeka na zakończenie głosów
// w toku i blokuje nowe - głos wchodzi przed zamknięciem albo widzi stan po zamknięciu.
// Kolejność: najpierw blokada doradcza, potem wiersz - zawsze na początku transakcji.
const VOTE_LOCK_NS = 7301;

/** Wyłączna blokada głosowania do końca transakcji (serializuje operacje na kabinie i zamknięcie). */
export async function lockVoteRow(tx: Tx, voteId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${VOTE_LOCK_NS}::int, hashtext(${voteId}))`;
  await tx.$queryRaw`SELECT "id" FROM "Vote" WHERE "id" = ${voteId} FOR UPDATE`;
}

/** Współdzielona blokada głosowania na czas przyjęcia głosu (wyklucza równoległe zamknięcie i zmianę stanu). */
export async function lockVoteForCast(tx: Tx, voteId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${VOTE_LOCK_NS}::int, hashtext(${voteId}))`;
}

/** Błąd z kodem HTTP - rzucany z transakcji i zamieniany na odpowiedź w trasie. */
export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export type BoothPersonStatus = "WAITING" | "GRANTED" | "VOTED";

export interface BoothPerson {
  userId: string;
  name: string;
  clubShort: string | null;
  present: boolean;
  status: BoothPersonStatus;
}

export interface BoothState {
  voteId: string;
  boothMode: boolean;
  status: string;
  boothUserId: string | null;
  boothUserName: string | null;
  boothGrantedAt: string | null;
  castCount: number;
  /** Uprawnieni: prawo głosu, bez wyłączeń, obecni (oraz ci, którzy już głosowali). */
  eligibleCount: number;
  people: BoothPerson[];
}

/**
 * Powód, dla którego dana osoba NIE może teraz otrzymać karty (albo null, gdy może).
 * Te same reguły co przy przyjęciu głosu (trasa /cast).
 */
export async function boothIneligibility(tx: Tx, vote: { id: string; meetingId: string }, userId: string): Promise<string | null> {
  const mp = await tx.meetingParticipant.findUnique({
    where: { meetingId_userId: { meetingId: vote.meetingId, userId } },
    include: { attendance: true },
  });
  if (!mp) return "Ta osoba nie należy do tego posiedzenia.";
  if (mp.excludedFromMeeting) return "Ta osoba została wykluczona z posiedzenia.";
  // Zakres grup albo miejsca z zastępcami: prawo głosu z migawki otwarcia (zmiany w toku od kolejnego głosowania).
  const v = await tx.vote.findUnique({ where: { id: vote.id }, select: { orgUnitIds: true, rosterBound: true } });
  const bound = !!v && (v.orgUnitIds.length > 0 || v.rosterBound);
  const row = bound ? await tx.voteRoster.findFirst({ where: { voteId: vote.id, userId, hasVotingRight: true }, select: { seatRole: true } }) : null;
  if (!mp.hasVotingRight && row?.seatRole !== "ACTING") return "Ta osoba nie ma prawa głosu.";
  if (mp.excludedFromVoteIds.includes(vote.id)) return "Ta osoba została wyłączona z tego głosowania.";
  if (mp.attendance?.status !== "PRESENT") return "Ta osoba nie ma potwierdzonej obecności.";
  if (bound) {
    if (!row) return "Z tego miejsca w tym głosowaniu głosuje inna osoba albo osoba jest spoza uprawnionych.";
  }
  return null;
}

/** Stan kabiny dla panelu operatora - bez jakiejkolwiek informacji o treści głosów. */
export async function loadBoothState(tx: Tx, voteId: string): Promise<BoothState | null> {
  const vote = await tx.vote.findUnique({
    where: { id: voteId },
    select: {
      id: true, meetingId: true, status: true, boothMode: true, boothUserId: true, boothGrantedAt: true,
      orgUnitIds: true, rosterBound: true,
      secretMarkers: { select: { userId: true } },
      roster: { where: { hasVotingRight: true }, select: { userId: true } },
    },
  });
  if (!vote) return null;
  const voted = new Set(vote.secretMarkers.map((m) => m.userId));
  const parts = await tx.meetingParticipant.findMany({
    where: { meetingId: vote.meetingId, hasVotingRight: true, excludedFromMeeting: false },
    include: { attendance: true, user: { include: { group: true } } },
  });
  const bound = vote.orgUnitIds.length > 0 || vote.rosterBound ? new Set(vote.roster.map((r) => r.userId)) : null;
  const people: BoothPerson[] = parts
    .filter((p) => !p.excludedFromVoteIds.includes(vote.id))
    .filter((p) => !bound || bound.has(p.userId))
    .filter((p) => p.attendance?.status === "PRESENT" || voted.has(p.userId) || vote.boothUserId === p.userId)
    .map((p): BoothPerson => ({
      userId: p.userId,
      name: `${p.user.lastName} ${p.user.firstName}`,
      clubShort: p.user.group?.shortName ?? null,
      present: p.attendance?.status === "PRESENT",
      status: voted.has(p.userId) ? "VOTED" : vote.boothUserId === p.userId ? "GRANTED" : "WAITING",
    }))
    .sort((a, b) => comparePl(a.name, b.name));
  const holder = people.find((p) => p.userId === vote.boothUserId);
  return {
    voteId: vote.id,
    boothMode: vote.boothMode,
    status: vote.status,
    boothUserId: vote.boothUserId,
    boothUserName: holder?.name ?? null,
    boothGrantedAt: vote.boothGrantedAt?.toISOString() ?? null,
    castCount: voted.size,
    eligibleCount: people.length,
    people,
  };
}
