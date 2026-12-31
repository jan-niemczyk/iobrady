import type { ReportData, ReportGroup } from "@/lib/reportTypes";

/**
 * Tabele głosowania na listę (jawnego): głosujący z kolumnami kandydatur oraz niegłosujący
 * i nieobecni. Jeden kod dla raportu jednostkowego i raportu z głosowań, żeby wyglądały tak samo.
 */

export const FS = 9;

// Czarno-białe, cienkie linie poziome między wierszami (zamiast szarych domyślnych).
export const BW_LINES = {
  hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === 0 || i === node.table.body.length ? 0.8 : 0.4),
  vLineWidth: () => 0,
  hLineColor: () => "#000000",
  paddingLeft: () => 4, paddingRight: () => 4, paddingTop: () => 2, paddingBottom: () => 2,
};

// Dzieli tablicę na porcje po n.
export function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

// Nagłówek bloku klubowego - jeden wiersz tekstu z odstępami (spacje).
export function groupHead(g: ReportGroup, isListLike: boolean, isQuorum: boolean): Record<string, unknown> {
  return { text: groupHeadText(g, isListLike, isQuorum), fontSize: FS, bold: true, margin: [0, 8, 0, 4] };
}

export function groupHeadText(g: ReportGroup, isListLike: boolean, isQuorum: boolean): string {
  const SEP = "\u00A0\u00A0\u00A0\u00A0"; // 4 niełamiące spacje jako odstęp
  let parts: string[];
  if (isQuorum) {
    parts = [`${g.shortName} (${g.membersCount})`, `OBECNYCH - ${g.participated}`, `NIEOBECNI - ${g.absent}`];
  } else {
    parts = [`${g.shortName} (${g.membersCount})`, `GŁOSOWAŁO - ${g.participated}`];
    // ZA/PRZECIW/WSTRZYM. tylko dla zwykłych głosowań. Lista i pakiet mają wyniki per pozycja/kandydat.
    if (!isListLike) {
      parts.push(`ZA - ${g.yes ?? 0}`);
      parts.push(`PRZECIW - ${g.no ?? 0}`);
      parts.push(`WSTRZYMAŁO SIĘ - ${g.abstain ?? 0}`);
    }
    parts.push(`NIE GŁOSOWAŁO - ${g.notVoted}`);
    parts.push(`NIEOBECNI - ${g.absent}`);
  }
  return parts.join(SEP);
}

// TABELA GŁOSUJĄCYCH jednego bloku: wyłącznie osoby, które oddały głos (mają perCandidate).
// Niegłosujący (ng.) i nieobecni (nb.) trafiają do osobnej tabeli pod spodem.
export function listVoterTables(data: ReportData, g: ReportGroup): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const voters = g.people.filter((p) => p.perCandidate && p.perCandidate.length > 0 && p.mark !== "nb." && p.mark !== "ng.");
  const nCand = data.candidatesCount ?? (g.people.find((p) => p.perCandidate)?.perCandidate?.length ?? 0);
  const candIndexes = Array.from({ length: nCand }, (_, i) => i);
  if (voters.length > 0) {
    for (const candChunk of chunk(candIndexes, 15)) {
      const header = [
        { text: "Lp.", fontSize: FS, bold: true },
        { text: "Nazwisko i imię", fontSize: FS, bold: true },
        ...candChunk.map((ci) => ({ text: String(ci + 1), fontSize: FS, bold: true, alignment: "center" })),
      ];
      const rows = voters.map((p, idx) => [
        { text: String(idx + 1), fontSize: FS },
        { text: `${p.lastName} ${p.firstName}`.toUpperCase(), fontSize: FS },
        ...candChunk.map((ci) => ({ text: p.perCandidate?.[ci] ?? "", fontSize: FS, alignment: "center" })),
      ]);
      out.push({ table: { headerRows: 1, widths: ["auto", "*", ...candChunk.map(() => "auto")], body: [header, ...rows] }, layout: BW_LINES, margin: [0, 0, 0, 6] });
    }
  }
  return out;
}

// Wszystkie bloki głosujących (z nagłówkiem klubu, gdy kluby są włączone).
export function listVoterBlocks(data: ReportData): Record<string, unknown>[] {
  const showClub = data.groupsEnabled !== false;
  const out: Record<string, unknown>[] = [];
  for (const g of data.groups ?? []) {
    if (showClub) out.push(groupHead(g, true, data.isQuorum || data.isSecret));
    out.push(...listVoterTables(data, g));
  }
  return out;
}

// Głosujący jednego bloku (dla DOCX): te same osoby i kolejność co w tabeli PDF.
export function listVoters(g: ReportGroup) {
  return g.people.filter((p) => p.perCandidate && p.perCandidate.length > 0 && p.mark !== "nb." && p.mark !== "ng.");
}

// Niegłosujący i nieobecni (dla DOCX): ta sama lista i kolejność co w tabeli PDF.
export function listNonVoting(data: ReportData) {
  const allPeople = (data.groups ?? []).flatMap((g) => g.people).filter((p) => p.mark !== "wykl.");
  const nonVoting = data.isSecret ? [] : allPeople.filter((p) => p.mark === "ng." || p.mark === "nb." || !p.perCandidate || p.perCandidate.length === 0);
  const rank = (m?: string) => (m === "nb." ? 2 : 1);
  return nonVoting.sort((a, b) => rank(a.mark) - rank(b.mark) || `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`, "pl"));
}

// Osobna tabela "Niegłosujący i nieobecni" (1-3 kolumny zależnie od liczby osób).
// Jawna: rozpoznajemy po marce/perCandidate. Tajna lista: nieobecni są w kolumnach
// "Obecni / nieobecni" - bez osobnej tabeli.
export function listNonVotingTables(data: ReportData): Record<string, unknown>[] {
  const c: Record<string, unknown>[] = [];
  const allPeople = (data.groups ?? []).flatMap((g) => g.people).filter((p) => p.mark !== "wykl.");
  const nonVoting = data.isSecret
    ? []
    : allPeople.filter((p) => p.mark === "ng." || p.mark === "nb." || !p.perCandidate || p.perCandidate.length === 0);
  // sort: ng. (1) przed nb. (2); w obrębie alfabetycznie
  const rank = (m?: string) => (m === "nb." ? 2 : 1);
  nonVoting.sort((a, b) => {
    const ra = rank(a.mark), rb = rank(b.mark);
    if (ra !== rb) return ra - rb;
    return `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`, "pl");
  });
  if (nonVoting.length > 0) {
    c.push({ text: data.isSecret ? "Nieobecni" : "Niegłosujący i nieobecni", fontSize: FS, bold: true, margin: [0, 8, 0, 3] });
    const perCol = nonVoting.length <= 12 ? nonVoting.length : Math.ceil(nonVoting.length / (nonVoting.length <= 30 ? 2 : 3));
    const colChunks = chunk(nonVoting, perCol || 1);
    const makeTable = (people: typeof nonVoting, startLp: number) => ({
      table: {
        headerRows: 1,
        widths: ["auto", "*", "auto"],
        body: [
          [{ text: "Lp.", fontSize: FS, bold: true }, { text: "Nazwisko i imię", fontSize: FS, bold: true }, { text: "", fontSize: FS, bold: true }],
          ...people.map((p, i) => [
            { text: String(startLp + i), fontSize: FS },
            { text: `${p.lastName} ${p.firstName}`.toUpperCase(), fontSize: FS },
            { text: p.mark === "nb." || !p.present ? "nb." : "ng.", fontSize: FS, alignment: "center" },
          ]),
        ],
      },
      layout: BW_LINES,
      width: "*",
    });
    let lp = 1;
    const cols = colChunks.map((ch) => { const t = makeTable(ch, lp); lp += ch.length; return t; });
    c.push({ columns: cols, columnGap: 12, margin: [0, 0, 0, 8] });
  }
  return c;
}
