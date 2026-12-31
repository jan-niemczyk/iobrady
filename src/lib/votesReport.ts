import { prisma } from "@/lib/db";
import { buildVoteReportData, type ReportData, type ReportPerson } from "@/lib/voteReportData";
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
  /** Tylko głosowania jednej części posiedzenia (rozdz. 5). */
  sitting?: number | null;
}

export interface NameGroup { label: string; names: string[] }
/** Blok wyniku: z lewej skład i obecność, z prawej głosy; pod spodem wiersze imienne (także puste). */
export interface ReportSection { heading: string | null; left: [string, number][]; right: [string, number][]; names: NameGroup[] }
/** Lista jawna: wyniki imienne (kolumny = kandydatury) oraz niegłosujący i nieobecni. */
export interface ReportListNamed { candidates: string[]; rows: { name: string; marks: string[] }[]; missing: { name: string; mark: string }[] }
export interface ReportVote {
  id: string;
  number: number | null;
  type: string;
  secret: boolean;
  /** Linia kontekstu jak w raporcie indywidualnym („Pkt N. tytuł”, „- tytuł”, tekst ad hoc). */
  context: string;
  /** Data i godzina zakończenia jak w raporcie indywidualnym. */
  when: string;
  /** Kontekst nad przedmiotem (pusty, gdy brak). */
  contextLine: string;
  /** „Głosowanie jawne, 31.12.2026, g. 15:23:45”. */
  kindLine: string;
  sections: ReportSection[];
  listNamed: ReportListNamed | null;
  /** Lista jawna: dane raportu jednostkowego (tabele głosujących rysuje ten sam kod). */
  listData: ReportData | null;
  /** Tabela wyniku: zawsze pełny zestaw kolumn (także zera). */
  table: [string, number][];
  item: string;          // "Pkt 8." / "Pkt -" / "Poza porządkiem obrad"
  itemTitle: string | null;
  title: string;
  description: string | null;
  organ: string;
  /** Organ głosowania, gdy inny niż organ posiedzenia (komisja). */
  scopeLabel: string | null;
  /** Godzina zakończenia (z datą, gdy posiedzenie trwało kilka dni). */
  closeTime: string;
  /** Większość inna niż zwykła: skrót i próg głosów za (np. „W. BEZWZGLĘDNA”, 3). */
  majorityStat: [string, number] | null;
  decision: string | null;
  counts: [string, number][];
  /** Lista kandydatów / pozycje pakietu - wiersze tabeli wyników. */
  rows?: { label: string; cells: string[]; decision?: string | null }[];
  rowHeader?: string[];
  names: NameGroup[];
  /** Siatka liczb: z lewej skład i obecność, z prawej głosy. */
  grid: { left: [string, number][]; right: [string, number][] };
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
}

const TZ = "Europe/Warsaw";
const hms = (d: Date | null) => (d ? d.toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: TZ }) : "-");
const dmy = (d: Date | null) => (d ? d.toLocaleDateString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: TZ }) : "-");
const nm = (p: ReportPerson) => `${p.lastName} ${p.firstName}`;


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
    prisma.auditLog.findMany({ where: { meetingId, action: { in: ["VOTE_MAJORITY_RECOMPUTED"] } }, include: { user: { select: { firstName: true, lastName: true } } }, orderBy: { createdAt: "asc" } }),
  ]);
  const srcIds = [...new Set(votes.map((v) => v.sourceVoteId).filter((x): x is string => !!x))];
  const srcNumber = new Map((srcIds.length ? await prisma.vote.findMany({ where: { id: { in: srcIds } }, select: { id: true, number: true } }) : []).map((x) => [x.id, x.number]));
  const auditFor = (voteId: string, action: string) => audits.filter((a) => a.action === action && (a.metadata as { voteId?: string } | null)?.voteId === voteId);
  const draftByItem = new Map(meeting.agenda.map((a) => [a.id, a.resolutionDraft?.number ?? null]));

  const variant = opts.variant ?? "full";
  const multiDay = new Set(votes.map((v) => dmy(v.closedAt))).size > 1;
  const out: ReportVote[] = [];
  const participation = new Map<string, Map<string, { voted: number; eligible: number }>>();
  const partTotals = new Map<string, number>();

  for (const v of votes) {
    const d = await buildVoteReportData(v.id);
    if (!d) continue;
    const secret = v.visibility === "SECRET";
    const { all, by } = peopleByMark(d);
    const absent = all.filter((p) => p.mark === "nb.").length;
    const excluded = all.filter((p) => p.mark === "wykl.").length;
    const cast = v.resultCastCount ?? 0;
    const presentEligible = v.resultPresentCount ?? 0;
    // Jak w raporcie indywidualnym (ta sama lista imienna): liczba ze znaczników „ng.”.
    const notVoted = all.length ? all.filter((p) => p.mark === "ng.").length : Math.max(0, presentEligible - cast);

    const counts: [string, number][] = [];
    if (v.type === "QUORUM") {
      counts.push(["Obecni", cast], ["Nieobecni", Math.max(0, (v.resultEligibleCount ?? 0) - cast)], ["Uprawnieni", v.resultEligibleCount ?? 0]);
    } else {
      if (v.type === "STANDARD") counts.push(["Za", v.resultYes ?? 0], ["Przeciw", v.resultNo ?? 0], ["Wstrzymało się", v.resultAbstain ?? 0]);
      else counts.push(["Głosowało", cast]);
      counts.push(["Nie głosowało", notVoted], ["Nieobecni", absent], ["Uprawnieni", v.resultEligibleCount ?? 0]);
      if (excluded) counts.push(["Wyłączeni", excluded]);
    }

    // Większość tylko, gdy inna niż zwykła: skrót i próg z raportu indywidualnego („W. 3/5 - 4”).
    const mp = v.type === "STANDARD" || v.type === "PACKAGE" ? d.majorityPart?.match(/^(.*) - (\d+)$/) : null;
    const majorityStat: [string, number] | null = v.majorityKind !== "SIMPLE" && mp ? [mp[1].trim(), Number(mp[2])] : null;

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

    const table: [string, number][] = v.type === "QUORUM"
      ? [["Obecni", cast], ["Nieobecni", Math.max(0, (v.resultEligibleCount ?? 0) - cast)]]
      : [
        ...(v.type === "STANDARD" ? [["Za", v.resultYes ?? 0], ["Przeciw", v.resultNo ?? 0], ["Wstrzymało się", v.resultAbstain ?? 0]] as [string, number][] : [["Głosowało", cast] as [string, number]]),
        ["Nie głosowało", notVoted], ["Nieobecni", absent],
        ...(excluded ? [["Wyłączeni", excluded] as [string, number]] : []),
        ...(majorityStat ? [majorityStat] : []),
      ];
    // Układ raportu: bloki wyniku (pakiet - osobno każda pozycja), wiersze imienne zawsze w pełnym zestawie.
    const full = variant === "full";
    const g = (label: string, arr: string[]): NameGroup => ({ label, names: arr });
    const extraNames = (): NameGroup[] => (excluded ? [g("Wyłączeni z głosowania", by("wykl."))] : []);
    const leftS: [string, number][] = [["Uprawnionych", v.resultEligibleCount ?? 0], ["Obecnych", v.type === "QUORUM" ? cast : presentEligible],
      ["Nieobecnych", v.type === "QUORUM" ? Math.max(0, (v.resultEligibleCount ?? 0) - cast) : absent],
      ...(majorityStat ? [majorityStat] : []), ...(excluded ? [["Wyłączonych", excluded] as [string, number]] : [])];
    const sections: ReportSection[] = [];
    let listNamed: ReportListNamed | null = null;
    if (v.type === "QUORUM") {
      sections.push({ heading: null, left: [["Uprawnionych", v.resultEligibleCount ?? 0]], right: [["Obecni", cast], ["Nieobecni", Math.max(0, (v.resultEligibleCount ?? 0) - cast)]],
        names: full ? [g("Obecni", by("ob.")), g("Nieobecni", by("nb."))] : [] });
    } else if (v.type === "STANDARD") {
      sections.push({ heading: null, left: leftS,
        right: [["Za", v.resultYes ?? 0], ["Przeciw", v.resultNo ?? 0], ["Wstrzymało się", v.resultAbstain ?? 0], ["Obecni niegłosujący", notVoted]],
        names: !full ? [] : secret ? [g("Nieobecni", by("nb.")), ...extraNames()]
          : [g("Za", by("za")), g("Przeciw", by("pr.")), g("Wstrzymało się", by("ws.")), g("Obecni niegłosujący", by("ng.")), g("Nieobecni", by("nb.")), ...extraNames()] });
    } else if (v.type === "LIST") {
      const cands = d.candidatesSummary ?? [];
      sections.push({ heading: null, left: leftS,
        right: [...cands.map((c, i) => [`${i + 1}. ${c.label}`, c.yesCount] as [string, number]),
          ...(!secret && !d.isPoll ? [["Nie poparło żadnej kandydatury", d.againstAllCount ?? 0] as [string, number]] : []),
          ...(secret ? [["Obecni niegłosujący", notVoted] as [string, number]] : [])],
        names: !full ? [] : secret ? [g("Nieobecni", by("nb.")), ...extraNames()] : extraNames() });
      if (full && !secret) {
        const voters = all.filter((p) => p.perCandidate && p.mark !== "ng." && p.mark !== "nb." && p.mark !== "wykl.");
        listNamed = {
          candidates: cands.map((c) => c.label),
          rows: voters.map((p) => ({ name: nm(p), marks: p.perCandidate ?? [] })).sort((a, b) => comparePl(a.name, b.name)),
          // Jak w raporcie jednostkowym: najpierw niegłosujący, potem nieobecni (wyłączeni osobno).
          missing: all.filter((p) => p.mark === "ng." || p.mark === "nb.").map((p) => ({ name: nm(p), mark: p.mark ?? "" }))
            .sort((a, b) => (a.mark === "nb." ? 1 : 0) - (b.mark === "nb." ? 1 : 0) || comparePl(a.name, b.name)),
        };
      }
    } else if (v.type === "PACKAGE") {
      (d.packagePositions ?? []).forEach((pos, i) => {
        const at = (m: string) => all.filter((p) => p.perPosition?.[i] === m).map(nm).sort(comparePl);
        const ngHere = secret ? Math.max(0, presentEligible - pos.glosowalo) : all.filter((p) => p.mark !== "nb." && p.mark !== "wykl." && (p.perPosition?.[i] ?? "ng.") === "ng.").length;
        sections.push({ heading: `${pos.positionNumber}. ${pos.label}`,
          left: [["Uprawnionych", v.resultEligibleCount ?? 0], ["Obecnych", presentEligible], ["Nieobecnych", absent], ...(excluded ? [["Wyłączonych", excluded] as [string, number]] : [])],
          right: [["Za", pos.yes], ["Przeciw", pos.no], ["Wstrzymało się", pos.abstain], ["Obecni niegłosujący", ngHere]],
          names: !full ? [] : secret ? [g("Nieobecni", by("nb."))]
            : [g("Za", at("za")), g("Przeciw", at("pr.")), g("Wstrzymało się", at("ws.")),
              g("Obecni niegłosujący", all.filter((p) => p.mark !== "nb." && p.mark !== "wykl." && (p.perPosition?.[i] ?? "ng.") === "ng.").map(nm).sort(comparePl)),
              g("Nieobecni", by("nb."))] });
      });
      if (full && excluded) sections[sections.length - 1]?.names.push(...extraNames());
    }
    const [dPart, tPart] = d.timestamp.split(", ");
    const contextLine = !v.agendaItemId && !v.contextLabel?.trim() ? "" : (d.contextLabel === v.title ? "" : d.contextLabel);
    out.push({
      id: v.id, number: v.number, type: v.type, secret, context: d.contextLabel, when: d.timestamp, table,
      contextLine, kindLine: `${secret ? "Głosowanie tajne" : "Głosowanie jawne"}, ${dPart ?? ""}${tPart ? `, g. ${tPart}` : ""}`,
      sections, listNamed, listData: listNamed ? d : null,
      item: d.itemNumber ? `Pkt ${d.itemNumber}.` : d.itemTitle ? "Pkt -" : "Poza porządkiem obrad",
      itemTitle: d.itemTitle ?? (v.contextLabel?.trim() || null),
      title: v.title, description: v.description ?? null,
      organ: v.scopeLabel ?? organization,
      scopeLabel: v.scopeLabel ?? null,
      grid: { left, right },
      closeTime: `${multiDay ? `${dmy(v.closedAt)}, ` : ""}godz. ${hms(v.closedAt)}`,
      majorityStat,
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
    participation: [...participation.entries()].map(([organ, m]) => ({
      organ, total: partTotals.get(organ) ?? 0,
      rows: [...m.entries()].map(([name, r]) => ({ name, ...r })).sort((a, b) => comparePl(a.name, b.name)),
    })),
  };
}
