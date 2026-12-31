import { prisma } from "@/lib/db";
import { buildVoteReportData, type ReportData, type ReportPerson } from "@/lib/voteReportData";
import { evaluateQuorum } from "@/lib/quorum";
import { voteBases } from "@/lib/voteBases";
import { formatPlDate } from "@/lib/meetingName";
import { comparePl } from "@/lib/sortPl";

/**
 * Raport z głosowań (rozdz. 16.4): jeden dokument, kolejne głosowania drukowane ciągiem.
 * Liczby, rozstrzygnięcia i wykazy pochodzą z tego samego źródła co raport indywidualny
 * (buildVoteReportData), więc są zgodne z panelem, CSV i wydrukiem pojedynczego głosowania.
 * Tajne: wyłącznie dane zbiorcze (bez przypisania wyboru do osoby).
 */

import { sittingAt, sittingsOf } from "@/lib/sittings";
export interface VotesReportOptions {
  /** Wybrane głosowania (puste - wszystkie zamknięte). */
  voteIds?: string[];
  /** Kolejność: faktyczny przebieg (domyślnie) albo porządek obrad. */
  order?: "time" | "agenda";
  /** Pełny (z wykazami imiennymi jawnych) albo skrócony. */
  variant?: "full" | "short";
  /** Końcowe zestawienie udziału w głosowaniach jawnych. */
  participation?: boolean;
  /** Organ: "main" (organ posiedzenia) albo oznaczenie organu głosowania (scopeLabel). */
  organ?: string | null;
  /** Tylko głosowania jednego bloku głosowań (etap 6). */
  block?: string | null;
  /** Widok wewnętrzny operatora: także pozycje nieprzeprowadzone (bez numeru, czasu i wyniku). */
  unheld?: boolean;
  /** Tylko głosowania jednej części posiedzenia (rozdz. 5). */
  sitting?: number | null;
}

export interface NameGroup { label: string; names: string[] }
export interface ReportVote {
  id: string;
  number: number | null;
  type: string;
  secret: boolean;
  item: string;          // "Pkt 8." / "Pkt -" / "Poza porządkiem obrad"
  itemTitle: string | null;
  title: string;
  description: string | null;
  organ: string;
  when: string;          // data i godziny otwarcia - zamknięcia
  kind: string;          // "jawne, zwykła karta" itd.
  majority: string;      // podstawa obliczenia
  quorum: string | null;
  decision: string | null;
  counts: [string, number][];
  /** Lista kandydatów / pozycje pakietu - wiersze tabeli wyników. */
  rows?: { label: string; cells: string[]; decision?: string | null }[];
  rowHeader?: string[];
  names: NameGroup[];
  /** Siatka liczb: z lewej skład i obecność, z prawej głosy. */
  grid: { left: [string, number][]; right: [string, number][] };
  date: string;
  times: string;
  operator: string | null;
  notes: string[];
  batchId: string | null;
}
export interface ParticipationTable { organ: string; total: number; rows: { name: string; voted: number; eligible: number }[] }
export interface VotesReport {
  organization: string;
  meetingName: string;
  meetingNumber: string;
  dateText: string;
  variant: "full" | "short";
  votes: ReportVote[];
  participation: ParticipationTable[];
  /** Pozycje nieprzeprowadzone (tylko widok wewnętrzny): tytuł i stan, bez przyczyny i wyniku. */
  unheld: { title: string; state: string }[];
}

const TZ = "Europe/Warsaw";
const hms = (d: Date | null) => (d ? d.toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: TZ }) : "-");
const dmy = (d: Date | null) => (d ? d.toLocaleDateString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: TZ }) : "-");
const nm = (p: ReportPerson) => `${p.lastName} ${p.firstName}`;

const KIND_LABEL: Record<string, string> = { SIMPLE: "zwykła większość głosów", ABSOLUTE: "bezwzględna większość", QUALIFIED_TWO_THIRDS: "większość 2/3", QUALIFIED_THREE_FIFTHS: "większość 3/5" };
const BASE_LABEL: Record<string, string> = { OF_VOTERS: "głosujących", OF_PRESENT: "obecnych", OF_FULL_BODY: "ustawowego składu" };
const TYPE_LABEL: Record<string, string> = { STANDARD: "za / przeciw / wstrzymuję się", LIST: "wybór z listy", PACKAGE: "pakiet pozycji", QUORUM: "sprawdzenie kworum" };

function peopleByMark(d: ReportData) {
  const all = (d.groups ?? []).flatMap((g) => g.people);
  const by = (m: string) => all.filter((p) => p.mark === m).map(nm).sort(comparePl);
  return { all, by };
}

export async function buildVotesReport(meetingId: string, opts: VotesReportOptions = {}): Promise<VotesReport | null> {
  const meeting = await prisma.meeting.findUnique({
    where: { id: meetingId },
    include: {
      agenda: { select: { id: true, order: true, resolutionDraft: { select: { number: true } } } },
      votes: { where: { status: "CLOSED" }, include: { agendaItem: { select: { id: true, order: true } } } },
    },
  });
  if (!meeting) return null;
  const settings = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { organizationName: true } });
  const organization = settings?.organizationName ?? "";

  let votes = meeting.votes;
  if (opts.voteIds?.length) { const set = new Set(opts.voteIds); votes = votes.filter((v) => set.has(v.id)); }
  let dateText = formatPlDate(meeting.scheduledAt) ?? "";
  const sittings = await sittingsOf(meetingId);
  if (opts.sitting != null) {
    const one = sittings.find((x) => x.seq === opts.sitting && x.startedAt);
    if (!one) return null;
    votes = votes.filter((v) => sittingAt(sittings, v.openedAt ?? v.closedAt) === one.seq);
    dateText = `część ${one.seq}, ${formatPlDate(new Date(one.startedAt!)) ?? ""}`;
  } else if (sittings.filter((x) => x.startedAt).length > 1) {
    dateText = sittings.filter((x) => x.startedAt).map((x) => formatPlDate(new Date(x.startedAt!)) ?? "").join(", ");
  }
  if (opts.block) votes = votes.filter((v) => v.seriesId === opts.block);
  if (opts.organ) votes = votes.filter((v) => (opts.organ === "main" ? !v.scopeLabel : v.scopeLabel === opts.organ));
  const t = (v: (typeof votes)[number]) => (v.openedAt ?? v.closedAt ?? v.createdAt).getTime();
  votes.sort(opts.order === "agenda"
    ? (a, b) => (a.agendaItem?.order ?? Number.MAX_SAFE_INTEGER) - (b.agendaItem?.order ?? Number.MAX_SAFE_INTEGER) || t(a) - t(b)
    : (a, b) => t(a) - t(b) || (a.number ?? 0) - (b.number ?? 0));

  const ids = votes.map((v) => v.id);
  const [opinions, audits] = await Promise.all([
    prisma.committeeOpinion.findMany({ where: { voteId: { in: ids }, supersededAt: null }, include: { draft: { select: { number: true } }, orgUnit: { select: { name: true } } } }),
    prisma.auditLog.findMany({ where: { meetingId, action: { in: ["VOTE_MAJORITY_RECOMPUTED", "VOTE_OPENED"] } }, include: { user: { select: { firstName: true, lastName: true } } }, orderBy: { createdAt: "asc" } }),
  ]);
  const srcIds = [...new Set(votes.map((v) => v.sourceVoteId).filter((x): x is string => !!x))];
  const srcNumber = new Map((srcIds.length ? await prisma.vote.findMany({ where: { id: { in: srcIds } }, select: { id: true, number: true } }) : []).map((x) => [x.id, x.number]));
  const auditFor = (voteId: string, action: string) => audits.filter((a) => a.action === action && (a.metadata as { voteId?: string } | null)?.voteId === voteId);
  const draftByItem = new Map(meeting.agenda.map((a) => [a.id, a.resolutionDraft?.number ?? null]));

  const variant = opts.variant ?? "full";
  const out: ReportVote[] = [];
  const participation = new Map<string, Map<string, { voted: number; eligible: number }>>();
  const partTotals = new Map<string, number>();

  for (const v of votes) {
    const d = await buildVoteReportData(v.id);
    if (!d) continue;
    const secret = v.visibility === "SECRET";
    const { all, by } = peopleByMark(d);
    const bases = voteBases(v);
    const absent = all.filter((p) => p.mark === "nb.").length;
    const excluded = all.filter((p) => p.mark === "wykl.").length;
    const cast = v.resultCastCount ?? 0;
    const presentEligible = v.resultPresentCount ?? 0;
    const notVoted = Math.max(0, presentEligible - cast);

    const counts: [string, number][] = [];
    if (v.type === "QUORUM") {
      counts.push(["Obecni", cast], ["Nieobecni", Math.max(0, (v.resultEligibleCount ?? 0) - cast)], ["Uprawnieni", v.resultEligibleCount ?? 0]);
    } else {
      if (v.type === "STANDARD") counts.push(["Za", v.resultYes ?? 0], ["Przeciw", v.resultNo ?? 0], ["Wstrzymało się", v.resultAbstain ?? 0]);
      else counts.push(["Głosowało", cast]);
      counts.push(["Nie głosowało", notVoted], ["Nieobecni", absent], ["Uprawnieni", v.resultEligibleCount ?? 0]);
      if (excluded) counts.push(["Wyłączeni", excluded]);
    }

    const majority = v.type === "QUORUM" || v.type === "LIST"
      ? (v.type === "LIST" ? `${v.pollMode ? "ankieta" : "wybór z listy"}${v.maxSelections ? `, najwyżej ${v.maxSelections}` : ""}` : "-")
      : v.majorityKind === "SIMPLE"
        ? `${KIND_LABEL.SIMPLE} (więcej głosów za niż przeciw)`
        : `${KIND_LABEL[v.majorityKind] ?? v.majorityKind} ${BASE_LABEL[v.majorityBase] ?? ""}${d.majorityPart ? `, próg ${d.majorityPart.split(" - ").pop()} głosów za` : ""}`;
    const q = evaluateQuorum(meeting, bases.fullBody, bases.present);
    const quorumMet = v.resultQuorumMet ?? q.met;
    const quorum = v.type === "QUORUM" ? null : `obecnych ${bases.present} z ${bases.fullBody}, wymagane ${q.requiredCount} - ${quorumMet ? "kworum jest" : "brak kworum"}`;

    const right: [string, number][] = v.type === "QUORUM"
      ? [["Potwierdziło obecność", cast]]
      : v.type === "STANDARD"
        ? [["Za", v.resultYes ?? 0], ["Przeciw", v.resultNo ?? 0], ["Wstrzymało się", v.resultAbstain ?? 0], ["Nie głosowało", notVoted]]
        : [["Głosowało", cast], ["Nie głosowało", notVoted]];
    const left: [string, number][] = [["Uprawnionych", v.resultEligibleCount ?? 0], ["Obecnych", v.type === "QUORUM" ? cast : presentEligible], ["Nieobecnych", v.type === "QUORUM" ? Math.max(0, (v.resultEligibleCount ?? 0) - cast) : absent], ...(excluded ? [["Wyłączonych", excluded] as [string, number]] : [])];
    const names: NameGroup[] = [];
    if (variant === "full") {
      const push = (label: string, arr: string[]) => { if (arr.length) names.push({ label, names: arr }); };
      if (v.type === "QUORUM") { push("Obecni", by("ob.")); push("Nieobecni", by("nb.")); }
      else if (secret) { push("Nieobecni", by("nb.")); }
      else if (v.type === "STANDARD") {
        push("Za", by("za")); push("Przeciw", by("pr.")); push("Wstrzymali się", by("ws."));
        push("Nie głosowali", by("ng.")); push("Nieobecni", by("nb."));
      } else if (v.type === "LIST") {
        (d.candidates ?? []).forEach((c, i) => push(`Za: ${c}`, all.filter((p) => p.perCandidate?.[i] === "za").map(nm).sort(comparePl)));
        push("Nie głosowali", by("ng.")); push("Nieobecni", by("nb."));
      } else if (v.type === "PACKAGE") {
        (d.packagePositions ?? []).forEach((pos, i) => {
          for (const [m, l] of [["za", "za"], ["pr.", "przeciw"], ["ws.", "wstrzymali się"]] as const)
            push(`Poz. ${pos.positionNumber}, ${l}`, all.filter((p) => p.perPosition?.[i] === m).map(nm).sort(comparePl));
        });
        push("Nie głosowali", by("ng.")); push("Nieobecni", by("nb."));
      }
      push("Wyłączeni z głosowania", by("wykl."));
    }

    let rows: ReportVote["rows"]; let rowHeader: string[] | undefined;
    if (v.type === "LIST") {
      rowHeader = ["Kandydatura", "Głosy"];
      rows = (d.candidatesSummary ?? []).map((c) => ({ label: c.label, cells: [String(c.yesCount)] }));
    } else if (v.type === "PACKAGE") {
      rowHeader = ["Pozycja", "Za", "Przeciw", "Wstrz."];
      // Raport (PDF/DOCX) jest plikiem: bez oceny pozycji pakietu.
      rows = (d.packagePositions ?? []).map((p) => ({ label: `${p.positionNumber}. ${p.label}`, cells: [String(p.yes), String(p.no), String(p.abstain)] }));
    }

    const notes: string[] = [];
    const draftNo = v.agendaItemId ? draftByItem.get(v.agendaItemId) : null;
    if (draftNo) notes.push(`Projekt uchwały nr ${draftNo}.`);
    for (const o of opinions.filter((x) => x.voteId === v.id)) notes.push(`Wynik dołączony jako opinia: ${o.orgUnit.name}, projekt nr ${o.draft.number}.`);
    if (v.sourceKind && v.sourceVoteId) notes.push(`${v.sourceKind === "RESUMPTION" ? "Reasumpcja" : "Ponowienie"} głosowania nr ${srcNumber.get(v.sourceVoteId) ?? "-"}.`);
    for (const a of auditFor(v.id, "VOTE_MAJORITY_RECOMPUTED")) notes.push(`Korekta: przeliczono większość ${dmy(a.createdAt)} ${hms(a.createdAt)}${a.user ? ` (${a.user.firstName} ${a.user.lastName})` : ""}.`);
    const opener = auditFor(v.id, "VOTE_OPENED")[0]?.user;

    out.push({
      id: v.id, number: v.number, type: v.type, secret,
      item: d.itemNumber ? `Pkt ${d.itemNumber}.` : d.itemTitle ? "Pkt -" : "Poza porządkiem obrad",
      itemTitle: d.itemTitle ?? (v.contextLabel?.trim() || null),
      title: v.title, description: v.description ?? null,
      organ: v.scopeLabel ?? organization,
      grid: { left, right },
      date: dmy(v.openedAt ?? v.closedAt), times: `${hms(v.openedAt)} - ${hms(v.closedAt)}`,
      operator: opener ? `${opener.firstName} ${opener.lastName}` : null,
      when: `${dmy(v.openedAt ?? v.closedAt)}, godz. ${hms(v.openedAt)} - ${hms(v.closedAt)}${opener ? `, operator: ${opener.firstName} ${opener.lastName}` : ""}`,
      kind: `${secret ? "tajne" : "jawne"}, ${TYPE_LABEL[v.type] ?? v.type}`,
      majority, quorum,
      decision: d.decision?.label ?? null,
      counts, rows, rowHeader, names, notes, batchId: v.batchId,
    });

    // Zestawienie udziału: jawne (bez kworum), osobno dla każdego organu.
    if (opts.participation && !secret && v.type !== "QUORUM") {
      const organ = v.scopeLabel ?? organization;
      const m = participation.get(organ) ?? new Map();
      partTotals.set(organ, (partTotals.get(organ) ?? 0) + 1);
      for (const p of all) {
        if (p.mark === "wykl.") continue;
        const r = m.get(nm(p)) ?? { voted: 0, eligible: 0 };
        r.eligible++;
        if (p.mark === "za" || p.mark === "pr." || p.mark === "ws." || p.mark === "ob." || (p.perCandidate && p.mark !== "ng." && p.mark !== "nb.")) r.voted++;
        m.set(nm(p), r);
      }
      participation.set(organ, m);
    }
  }

  return {
    organization,
    meetingName: meeting.name,
    meetingNumber: meeting.number,
    dateText,
    variant,
    votes: out,
    unheld: opts.unheld ? (await prisma.vote.findMany({
      where: { meetingId, status: { in: ["READY", "DRAFT", "IRRELEVANT", "CANCELLED", "INTERRUPTED"] }, ...(opts.block ? { seriesId: opts.block } : {}) },
      orderBy: [{ seriesPos: "asc" }, { createdAt: "asc" }], select: { title: true, status: true },
    })).map((v) => ({ title: v.title, state: v.status === "IRRELEVANT" ? "bezprzedmiotowe" : v.status === "CANCELLED" ? "anulowane" : v.status === "INTERRUPTED" ? "przerwane" : "nieotwarte" })) : [],
    participation: [...participation.entries()].map(([organ, m]) => ({
      organ, total: partTotals.get(organ) ?? 0,
      rows: [...m.entries()].map(([name, r]) => ({ name, ...r })).sort((a, b) => comparePl(a.name, b.name)),
    })),
  };
}
