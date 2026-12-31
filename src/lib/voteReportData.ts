import { prisma } from "@/lib/db";
import { meetingNameWithDate } from "@/lib/meetingName";
import { secretTallyHidden } from "@/lib/secretTally";
import type { ReportData, ReportGroup, ReportPerson } from "@/lib/reportTypes";
import { compareByName } from "@/lib/reportSort";
import { comparePl } from "@/lib/sortPl";
import { classifyVotePeople, type VotePerson } from "@/lib/votePeople";
import { majorityThreshold, voteBases } from "@/lib/voteBases";
import { fmtWeight, isSplitBallot, readResultWeights } from "@/lib/weightedVotes";

export type { ReportData, ReportGroup, ReportPerson, ReportMark } from "@/lib/reportTypes";

// Krótka etykieta większości do wydruku.
function majShortLabel(kind: string): string {
  switch (kind) {
    case "ABSOLUTE": return "WIĘKSZOŚĆ BEZWZGLĘDNA";
    case "QUALIFIED_TWO_THIRDS": return "WIĘKSZOŚĆ 2/3";
    case "QUALIFIED_THREE_FIFTHS": return "WIĘKSZOŚĆ 3/5";
    default: return "WIĘKSZOŚĆ";
  }
}

function buildSummaryLine(o: {
  isList: boolean; isQuorum: boolean;
  participated: number; notVotedPresent: number; absent: number;
  yes: number; no: number; abstain: number;
  absoluteMajority?: number; majorityLabel?: string;
}): { line: string; parts: string[]; majority?: string } {
  const parts: string[] = [];
  let majority: string | undefined;
  if (o.isQuorum) {
    parts.push(`OBECNYCH - ${o.participated}`);
    parts.push(`NIEOBECNI - ${o.absent}`);
  } else if (o.isList) {
    parts.push(`GŁOSOWAŁO - ${o.participated}`);
    parts.push(`NIE GŁOSOWAŁO - ${o.notVotedPresent}`);
    parts.push(`NIEOBECNI - ${o.absent}`);
    if (o.absoluteMajority != null) majority = `${(o.majorityLabel ?? "WIĘKSZOŚĆ")} - ${o.absoluteMajority}`;
  } else {
    parts.push(`GŁOSOWAŁO - ${o.participated}`);
    parts.push(`ZA - ${o.yes}`);
    parts.push(`PRZECIW - ${o.no}`);
    parts.push(`WSTRZYMAŁO SIĘ - ${o.abstain}`);
    parts.push(`NIE GŁOSOWAŁO - ${o.notVotedPresent}`);
    parts.push(`NIEOBECNI - ${o.absent}`);
    if (o.absoluteMajority != null) majority = `${(o.majorityLabel ?? "WIĘKSZOŚĆ BEZWZGLĘDNA")} - ${o.absoluteMajority}`;
  }
  return { line: parts.join("   "), parts, majority };
}

/** Buduje komplet danych raportu jednego głosowania (nagłówek, wynik, wykaz imienny, kluby). */
export async function buildVoteReportData(voteId: string): Promise<ReportData | null> {
  const vote = await prisma.vote.findUnique({
    where: { id: voteId },
    include: {
      meeting: { include: { participants: { include: { user: { include: { group: true } }, attendance: true } } } },
      agendaItem: true,
      options: { orderBy: { order: "asc" } },
      ballots: { include: { selections: true } },
      roster: true,
    },
  });
  if (!vote) return null;

  const isList = vote.type === "LIST";
  const isPoll = isList && vote.pollMode;
  const isQuorum = vote.type === "QUORUM";
  const isSecret = vote.visibility === "SECRET";

  const ballotByUser = new Map<string, typeof vote.ballots[number]>();
  for (const b of vote.ballots) if (b.userId) ballotByUser.set(b.userId, b);

  // Osoby z migawki głosowania (skład, wyłączenia, obecność, klub z chwili otwarcia) - ta sama
  // klasyfikacja co w protokole. Kto oddał głos w tajnym - z anonimowych znaczników (bez treści głosu).
  const votedUserIds = isSecret && !isQuorum
    ? new Set((await prisma.secretBallotMarker.findMany({ where: { voteId }, select: { userId: true } })).map((m) => m.userId))
    : new Set(vote.ballots.map((b) => b.userId).filter((x): x is string => !!x));
  const persons = classifyVotePeople({ voteId: vote.id, secret: vote.visibility === "SECRET", isQuorum, roster: vote.roster, participants: vote.meeting.participants, votedUserIds });

  // Stały numer porządkowy (nazwisko, imię, identyfikator) - deterministyczna kolejność przy
  // identycznym imieniu i nazwisku. Identyfikator nie trafia do raportu.
  const keyOf = (p: VotePerson, i: number) => p.userId ?? `#${i}`;
  const seqByKey = new Map(
    persons.map((p, i) => ({ p, k: keyOf(p, i) }))
      .sort((a, b) => comparePl(a.p.lastName, b.p.lastName) || comparePl(a.p.firstName, b.p.firstName) || (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
      .map((x, i) => [x.k, i + 1]),
  );
  const totalAbsent = persons.filter((p) => p.category === "ABSENT").length;
  // Rozdz. 24: waga osoby z migawki otwarcia (tylko głosowanie ważone).
  const weighted = vote.weighted && vote.type === "STANDARD";
  const weightByUser = new Map(vote.roster.filter((r) => r.userId).map((r) => [r.userId as string, r.weight]));

  const NO = "__noGroup";
  const groupMap = new Map<string, { shortName: string; members: { p: VotePerson; key: string }[] }>();
  persons.forEach((p, i) => {
    const key = p.club ?? NO;
    const g = groupMap.get(key) ?? { shortName: p.club ?? "niez.", members: [] };
    g.members.push({ p, key: keyOf(p, i) });
    groupMap.set(key, g);
  });

  const groups: ReportGroup[] = Array.from(groupMap.values()).map((g) => {
    let yes = 0, no = 0, abstain = 0, participated = 0, notVoted = 0, absent = 0;
    const voters: ReportPerson[] = [];   // obecni (głosujący + niegłosujący)
    const absentees: ReportPerson[] = []; // nieobecni - na końcu bloku
    const excluded: ReportPerson[] = []; // wykluczeni z posiedzenia - osobna lista

    for (const { p: vp, key } of g.members) {
      const present = vp.category === "VOTED" || vp.category === "NOT_VOTED";
      const ballot = vp.userId ? ballotByUser.get(vp.userId) : undefined;
      const person: ReportPerson = { lastName: vp.lastName, firstName: vp.firstName, present, seq: seqByKey.get(key) };
      if (weighted && vp.userId) person.weight = weightByUser.get(vp.userId) ?? 1;

      // Wykluczony z posiedzenia albo wyłączony z tego głosowania - poza liczeniem; znacznik „wykl.".
      if (vp.category === "EXCLUDED_MEETING" || vp.category === "EXCLUDED_VOTE") {
        person.mark = "wykl.";
        excluded.push(person);
        continue;
      }

      if (!present) {
        // Nieobecny na chwilę głosowania - znacznik „nb." (nieobecny), na koniec bloku.
        person.mark = "nb.";
        absent++;
        absentees.push(person);
        continue;
      }

      if (isQuorum || isSecret) {
        // Kworum i tajne: tylko obecność. W tajnym znacznik karty ma też osoba, która wybrała
        // „Obecny” (bez głosu) - dlatego „ob.”, a liczba niegłosujących wynika z sum poniżej.
        if (vp.category === "VOTED") { person.mark = "ob."; participated++; }
        else { person.mark = "ng."; notVoted++; }
      } else if (vote.type === "PACKAGE") {
        // Pakiet: dla każdej pozycji zapisujemy głos (za/pr./ws./ng.) danej osoby.
        if (!ballot) { person.mark = "ng."; person.perPosition = vote.options.map(() => "ng."); notVoted++; }
        else {
          person.perPosition = vote.options.map((o) => {
            const sel = ballot.selections.find((s) => s.optionId === o.id);
            if (!sel || !sel.choice) return "ng.";
            return sel.choice === "YES" ? "za" : sel.choice === "NO" ? "pr." : "ws.";
          });
          person.mark = "ob."; participated++;
        }
      } else if (isList) {
        if (!ballot) { person.mark = "ng."; notVoted++; }
        else { person.perCandidate = vote.options.map((o) => ballot.selections.some((s) => s.optionId === o.id) ? (isPoll ? "x" : "za") : (isPoll ? "-" : "pr.")); participated++; }
      } else {
        if (ballot && weighted && isSplitBallot(ballot)) {
          // Głos podzielony (art. 411³ KSH): osoba głosowała, część wagi na każdą odpowiedź.
          person.mark = "dz."; person.split = { yes: ballot.splitYes ?? 0, no: ballot.splitNo ?? 0, abstain: ballot.splitAbstain ?? 0 }; participated++;
        }
        else if (!ballot || !ballot.choice) { person.mark = "ng."; notVoted++; }
        else if (ballot.choice === "YES") { person.mark = "za"; yes++; participated++; }
        else if (ballot.choice === "NO") { person.mark = "pr."; no++; participated++; }
        else { person.mark = "ws."; abstain++; participated++; }
      }
      voters.push(person);
    }

    const isPackage = vote.type === "PACKAGE";
    const alpha = compareByName;

    let people: typeof voters;
    if (isSecret) {
      // Tajne (także pakiet/lista): pokazujemy tylko obecność, bez treści głosu.
      // Sortowanie: obecni (ob.) przed nieobecnymi (nb.), w obrębie - alfabetycznie.
      const presenceRank: Record<string, number> = { "ob.": 1, "za": 1, "pr.": 1, "ws.": 1, "ng.": 1, "nb.": 2 };
      people = [...voters, ...absentees].sort((a, b) => {
        const ra = presenceRank[a.mark ?? "nb."] ?? 2, rb = presenceRank[b.mark ?? "nb."] ?? 2;
        if (ra !== rb) return ra - rb;
        return alpha(a, b);
      });
      excluded.sort(alpha);
      people = [...people, ...excluded];
    } else if (isList) {
      // Lista: w obrębie klubu wyłącznie alfabetycznie (obecni i nieobecni razem, alfabetycznie).
      people = [...voters, ...absentees, ...excluded].sort(alpha);
    } else if (isPackage) {
      // Pakiet: lista zbiorcza - głosujący (ob.) przed niegłosującymi i nieobecnymi, potem alfabetycznie.
      // Wydruk każdej pozycji sortuje osobno według głosu na tę pozycję (lib/reportSort).
      const rank: Record<string, number> = { "ob.": 1, "ng.": 2, "nb.": 3 };
      voters.sort((a, b) => {
        const ra = rank[a.mark ?? "ng."] ?? 2, rb = rank[b.mark ?? "ng."] ?? 2;
        if (ra !== rb) return ra - rb;
        return alpha(a, b);
      });
      absentees.sort(alpha);
      excluded.sort(alpha);
      people = [...voters, ...absentees, ...excluded];
    } else {
      // Zwykłe/kworum: najpierw wg oddanego głosu (za, pr., ws., ng.), potem alfabetycznie.
      const markRank: Record<string, number> = { "za": 1, "ob.": 1, "pr.": 2, "ws.": 3, "dz.": 4, "ng.": 5, "nb.": 6 };
      voters.sort((a, b) => {
        const ra = markRank[a.mark ?? "ng."] ?? 6, rb = markRank[b.mark ?? "ng."] ?? 6;
        if (ra !== rb) return ra - rb;
        return alpha(a, b);
      });
      absentees.sort(alpha);
      excluded.sort(alpha);
      people = [...voters, ...absentees, ...excluded];
    }

    return {
      shortName: g.shortName, membersCount: g.members.length - excluded.length, participated,
      yes: isList || isQuorum ? undefined : yes,
      no: isList || isQuorum ? undefined : no,
      abstain: isList || isQuorum ? undefined : abstain,
      notVoted, absent,
      people,
    };
  }).sort((a, b) => {
    // "Niez." (niezrzeszeni) zawsze na końcu; pozostałe kluby wg liczebności malejąco.
    const aNiez = a.shortName.toLowerCase().startsWith("niez");
    const bNiez = b.shortName.toLowerCase().startsWith("niez");
    if (aNiez !== bNiez) return aNiez ? 1 : -1;
    return b.membersCount - a.membersCount;
  });

  // Globalna lista wykluczonych z posiedzenia (osobna sekcja w raporcie).
  const excludedList: { lastName: string; firstName: string; groupShort?: string | null }[] = [];
  for (const g of Array.from(groupMap.values())) {
    for (const { p } of g.members) {
      if (p.category === "EXCLUDED_MEETING") excludedList.push({ lastName: p.lastName, firstName: p.firstName, groupShort: g.shortName });
    }
  }
  excludedList.sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`, "pl"));

  const totals = isSecret
    ? { participated: vote.resultCastCount ?? 0, notVoted: Math.max(0, persons.filter((p) => p.category === "VOTED" || p.category === "NOT_VOTED").length - (vote.resultCastCount ?? 0)), yes: vote.resultYes ?? 0, no: vote.resultNo ?? 0, abstain: vote.resultAbstain ?? 0 }
    : groups.reduce((a, g) => ({ participated: a.participated + g.participated, notVoted: a.notVoted + g.notVoted, yes: a.yes + (g.yes ?? 0), no: a.no + (g.no ?? 0), abstain: a.abstain + (g.abstain ?? 0) }), { participated: 0, notVoted: 0, yes: 0, no: 0, abstain: 0 });

  // Próg według podstawy głosowania (głosujący, obecni albo pełny skład z migawki).
  const absoluteMajority = isPoll ? undefined : majorityThreshold(vote.majorityKind, vote.majorityBase, voteBases(vote), totals.participated) ?? undefined;

  const candidatesSummary = isList
    ? vote.options.map((o) => ({
        label: o.label,
        yesCount: isSecret ? (o.resultCount ?? 0) : vote.ballots.reduce((n, b) => n + (b.selections.some((s) => s.optionId === o.id) ? 1 : 0), 0),
      }))
    : undefined;

  const settings = await prisma.settings.findUnique({ where: { id: "singleton" } });
  const groupsEnabled = settings?.groupsEnabled === true;
  // Gdy kluby wyłączone - nie pokazujemy skrótu klubu przy wykluczonych.
  if (!groupsEnabled) for (const e of excludedList) e.groupShort = null;
  const majLabelText = absoluteMajority != null ? majShortLabel(vote.majorityKind) : undefined;
  // Wynik ważony z chwili zamknięcia (tajny niezamknięty - bez rozkładu, SA-01).
  const rw = weighted && vote.status === "CLOSED" && !secretTallyHidden(vote) ? readResultWeights(vote.resultWeights) : null;

  const summary = buildSummaryLine({
    isList, isQuorum,
    participated: totals.participated,
    notVotedPresent: totals.notVoted,
    absent: totalAbsent,
    yes: totals.yes, no: totals.no, abstain: totals.abstain,
    absoluteMajority, majorityLabel: majLabelText,
  });
  if (rw && rw.majorityByWeight) summary.majority = rw.threshold != null ? `${majShortLabel(vote.majorityKind)} - ${fmtWeight(rw.threshold)} GŁOSÓW` : undefined;

  // Dokładny czas z sekundami zakończenia głosowania.
  const ts = vote.closedAt ?? vote.openedAt ?? new Date();
  const timestamp = new Date(ts).toLocaleString("pl-PL", {
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    timeZone: "Europe/Warsaw",
  });

  // Kontekst: dla punktu numerowanego „Pkt N. tytuł"; dla punktu BEZ numeru (unnumbered) sam tytuł
  // z myślnikiem zamiast „Pkt ."; dla ad hoc - tekst z ustawień głosowania albo nazwa posiedzenia z datą.
  const ai = vote.agendaItem as { number?: string; title?: string; unnumbered?: boolean } | null;
  const contextLabel = ai
    ? (ai.unnumbered ? `- ${ai.title}` : `Pkt ${ai.number}. ${ai.title}`)
    : (vote.contextLabel?.trim() || meetingNameWithDate(vote.meeting.name, vote.meeting.scheduledAt));

  // Gdy podział na kluby wyłączony - jedna zbiorcza „grupa" bez nazwy klubu.
  // Głosowania tajne: pokazujemy listę obecnych/nieobecnych (jak w kworum), bez treści głosów.
  const outGroups = groupsEnabled ? groups : mergeToSingleGroup(groups);

  // Dane raportu trafiają do radnych, widoku publicznego i plików: bez oceny wniosku.
  // Zostaje wynik sprawdzenia kworum (stan obecności).
  const decision = vote.status === "CLOSED" && isQuorum && vote.resultPassed != null
    ? { label: vote.resultPassed ? "Kworum potwierdzone" : "Brak kworum", positive: vote.resultPassed }
    : null;

  return {
    voteId: vote.id,
    itemNumber: ai && !ai.unnumbered ? (ai.number ?? null) : null,
    itemTitle: ai?.title ?? null,
    decision,
    castCount: vote.resultCastCount ?? undefined,
    presentAtOpen: isQuorum ? null : (vote.resultPresentCount ?? null),
    organizationName: settings?.organizationName ?? undefined,
    meetingTitle: meetingNameWithDate(vote.meeting.name, vote.meeting.scheduledAt),
    meetingNumber: vote.meeting.number,
    voteNumber: vote.number ?? vote.id.slice(-6).toUpperCase(),
    timestamp,
    contextLabel,
    voteTitle: vote.title,
    scopeLabel: vote.scopeLabel ?? null,
    description: vote.description ?? undefined,
    summaryLine: summary.line,
    summaryParts: summary.parts,
    majorityPart: summary.majority,
    isList, isQuorum, isSecret,
    // Lista: osoby które oddały głos, ale były PRZECIW wszystkim (perCandidate bez żadnego "za").
    isPoll,
    againstAllCount: isList && !isPoll
      ? [...groups].flatMap((g) => g.people).filter((p) =>
          p.perCandidate && p.perCandidate.length > 0 && p.perCandidate.every((m) => m !== "za") && p.mark !== "nb." && p.mark !== "ng." && p.mark !== "wykl.",
        ).length
      : undefined,
    excludedList: excludedList.length > 0 ? excludedList : undefined,
    isPackage: vote.type === "PACKAGE",
    requireAllPositions: vote.requireAllPositions,
    packagePositions: vote.type === "PACKAGE"
      ? vote.options.map((o, i) => {
          // Tajny pakiet: liczby z anonimowych liczników secret*. Jawny: z result*.
          // Uwaga: nie używamy ?? (0 to poprawna wartość, nie brak), tylko wyboru wg tajności.
          // Tajny niezamknięty (np. przerwany): rozkład niedostępny (SA-01) - same zera.
          const hide = secretTallyHidden(vote);
          const y = hide ? 0 : isSecret ? (o.secretYes ?? 0) : (o.resultYes ?? 0);
          const n = hide ? 0 : isSecret ? (o.secretNo ?? 0) : (o.resultNo ?? 0);
          const a = hide ? 0 : isSecret ? (o.secretAbstain ?? 0) : (o.resultAbstain ?? 0);
          return { positionNumber: o.positionNumber ?? String(i + 1), label: o.label, yes: y, no: n, abstain: a, glosowalo: y + n + a };
        })
      : undefined,
    candidatesCount: isList ? vote.options.length : undefined,
    candidates: isList ? vote.options.map((o) => o.label) : undefined,
    candidatesSummary,
    groups: outGroups,
    groupsEnabled,
    ...(rw ? {
      weights: { yes: rw.yes, no: rw.no, abstain: rw.abstain, cast: rw.cast, present: rw.fullBodyPresent, fullBody: rw.fullBody, split: rw.split, threshold: rw.threshold, quorumByWeight: rw.quorumByWeight, majorityByWeight: rw.majorityByWeight },
      weightParts: [`GŁOSY ZA - ${fmtWeight(rw.yes)}`, `PRZECIW - ${fmtWeight(rw.no)}`, `WSTRZYMUJĄCE SIĘ - ${fmtWeight(rw.abstain)}`, `ODDANE - ${fmtWeight(rw.cast)}`, `OBECNYCH - ${fmtWeight(rw.fullBodyPresent)}`],
    } : {}),
  };
}

// Scala wszystkie kluby w jedną listę (gdy podział klubowy wyłączony).
function mergeToSingleGroup(groups: ReportGroup[]): ReportGroup[] {
  if (groups.length === 0) return [];
  const all = groups.flatMap((g) => g.people);
  return [{
    shortName: "",
    membersCount: groups.reduce((s, g) => s + g.membersCount, 0),
    participated: groups.reduce((s, g) => s + g.participated, 0),
    yes: groups.every((g) => g.yes === undefined) ? undefined : groups.reduce((s, g) => s + (g.yes ?? 0), 0),
    no: groups.every((g) => g.no === undefined) ? undefined : groups.reduce((s, g) => s + (g.no ?? 0), 0),
    abstain: groups.every((g) => g.abstain === undefined) ? undefined : groups.reduce((s, g) => s + (g.abstain ?? 0), 0),
    notVoted: groups.reduce((s, g) => s + g.notVoted, 0),
    absent: groups.reduce((s, g) => s + g.absent, 0),
    people: all,
  }];
}
