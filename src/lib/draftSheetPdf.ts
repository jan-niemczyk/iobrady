import { renderPdf } from "@/lib/serverPdf";
import { DECISION_LABEL } from "@/lib/registers";
import type { DraftView } from "@/lib/registerDraft";

/**
 * Metryczka projektu uchwały (PDF): dane rejestrowe, pliki według kategorii, odnotowania,
 * opinie komisji, rozpatrzenie na posiedzeniach, głosowania z wersją projektu, uchwała, historia numeru.
 * Wyłącznie czerń, Lato.
 */
const TZ = "Europe/Warsaw";
const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: TZ }) : "-");
const M = { l: 56, r: 56, t: 56, b: 56 };
const line = { hLineWidth: () => 0.5, vLineWidth: () => 0.5, hLineColor: () => "#000", vLineColor: () => "#000", paddingTop: () => 3, paddingBottom: () => 3 };
const th = (t: string) => ({ text: t, bold: true });

function section(title: string, rows: unknown[][], widths: (string | number)[], header: string[]): unknown[] {
  if (rows.length === 0) return [{ text: title, bold: true, fontSize: 11, margin: [0, 12, 0, 4] }, { text: "brak", margin: [0, 0, 0, 2] }];
  return [
    { text: title, bold: true, fontSize: 11, margin: [0, 12, 0, 4] },
    { table: { headerRows: 1, dontBreakRows: true, widths, body: [header.map(th), ...rows] }, layout: line, fontSize: 9 },
  ];
}

export async function draftSheetPdf(d: DraftView, organization: string): Promise<Buffer> {
  const kv: [string, string][] = [
    ["Numer", d.number],
    ["Tytuł", d.title],
    ["Organ", d.orgUnit?.name ?? organization],
    ["Wnioskodawca", d.proposer],
    ["Data zgłoszenia", day(d.submittedAt)],
    ["Referent", d.presenter || "-"],
    ["Stan", d.statusLabel],
    ["Wersja treści", String(d.version)],
    ["Skierowano do komisji", d.referrals.map((r) => `${r.name} (${day(r.referredAt)})`).join("; ") || "-"],
  ];
  const content: unknown[] = [
    { text: organization, fontSize: 10, margin: [0, 0, 0, 10] },
    { text: `Metryczka projektu uchwały nr ${d.number}`, bold: true, fontSize: 14, margin: [0, 0, 0, 10] },
    { table: { widths: [130, "*"], body: kv.map(([k, v]) => [{ text: k, bold: true }, v]) }, layout: line },
    ...section("Pliki", d.files.map((f) => [f.roleLabel, f.fileName + (f.description ? `\n${f.description}` : ""), f.draftVersion ? String(f.draftVersion) : "-", day(f.createdAt)]), [90, "*", 40, 60], ["Rodzaj", "Plik", "Wersja", "Dodano"]),
    ...section("Akceptacje i adnotacje", d.endorsements.map((e) => [e.kindLabel, e.person + (e.note ? `\n${e.note}` : ""), day(e.date)]), [100, "*", 60], ["Rodzaj", "Kto, uwagi", "Data"]),
    ...section("Opinie komisji", d.opinions.filter((o) => !o.superseded).map((o) => [
      o.organ, o.decision ? DECISION_LABEL[o.decision] : "-",
      o.yes != null || o.no != null ? `${o.yes ?? 0} / ${o.no ?? 0} / ${o.abstain ?? 0}` : "-",
      (o.vote ? `głosowanie nr ${o.vote.number}, ${o.vote.meetingName}` : "wpis ręczny") + (o.content ? `\n${o.content}` : ""), day(o.date),
    ]), [100, 60, 60, "*", 60], ["Komisja", "Opinia", "Za / przeciw / wstrz.", "Źródło", "Data"]),
    ...section("Rozpatrzenie na posiedzeniach", d.agendaItems.map((a) => [day(a.meeting.scheduledAt), `${a.meeting.number ? `${a.meeting.number} - ` : ""}${a.meeting.name}`, a.label]), [60, "*", 80], ["Data", "Posiedzenie", "Punkt"]),
    ...section("Głosowania", d.votes.map((v) => [
      v.number != null ? String(v.number) : "-", `${v.meeting.number ?? v.meeting.name}${v.item ? `, ${v.item}` : ""}${v.scopeLabel ? `\n${v.scopeLabel}` : ""}`,
      v.title + (v.id === d.finalVoteId ? "\n(głosowanie końcowe)" : ""), v.version != null ? String(v.version) : "-",
      v.status === "CLOSED" ? `${v.yes ?? 0} / ${v.no ?? 0} / ${v.abstain ?? 0}` : "-",
      v.status !== "CLOSED" ? "nie zamknięte" : v.passed ? "przyjęto" : v.passed === false ? "odrzucono" : "-",
    ]), [24, 100, "*", 40, 60, 54], ["Nr", "Posiedzenie", "Przedmiot", "Wersja", "Za / przeciw / wstrz.", "Wynik"]),
    { text: "Uchwała", bold: true, fontSize: 11, margin: [0, 12, 0, 4] },
    { text: d.resolution ? `Uchwała nr ${d.resolution.number} z dnia ${day(d.resolution.adoptedAt)}` : "nie podjęto" },
    ...(d.numberLog.length ? section("Zmiany numeru", d.numberLog.map((n) => [day(n.createdAt), `${n.oldNumber} na ${n.newNumber}`, n.reason + (n.user ? ` (${n.user})` : "")]), [60, 120, "*"], ["Data", "Zmiana", "Uzasadnienie"]) : []),
  ];
  const generated = day(new Date().toISOString());
  return renderPdf({
    info: { title: `Metryczka projektu uchwały nr ${d.number}` },
    pageSize: "A4",
    pageMargins: [M.l, M.t, M.r, M.b],
    content,
    footer: (cp: number, pc: number) => ({
      columns: [{ text: `Metryczka projektu nr ${d.number}, wygenerowano ${generated}`, fontSize: 8 }, { text: `Strona ${cp} z ${pc}`, alignment: "right", fontSize: 8, width: "auto" }],
      margin: [M.l, 20, M.r, 0],
    }),
  });
}
