/** Części posiedzenia (rozdz. 5) - typy i funkcje bez dostępu do bazy (także dla przeglądarki). */
export interface SittingView {
  id: string;
  seq: number;
  plannedAt: string | null;
  location: string | null;
  startedAt: string | null;
  endedAt: string | null;
  endKind: "ADJOURNED" | "CLOSED" | null;
  note: string | null;
}

export const viewOf = (s: { id: string; seq: number; plannedAt: Date | null; location: string | null; startedAt: Date | null; endedAt: Date | null; endKind: string | null; note: string | null }): SittingView => ({
  id: s.id, seq: s.seq, plannedAt: s.plannedAt?.toISOString() ?? null, location: s.location,
  startedAt: s.startedAt?.toISOString() ?? null, endedAt: s.endedAt?.toISOString() ?? null,
  endKind: s.endKind === "ADJOURNED" || s.endKind === "CLOSED" ? s.endKind : null, note: s.note,
});

/** Granice części w ms: od rozpoczęcia do rozpoczęcia następnej (zdarzenie między częściami należy do wcześniejszej). */
export function windows(s: SittingView[]): { seq: number; from: number; to: number }[] {
  const started = s.filter((x) => x.startedAt);
  return started.map((x, i) => ({
    seq: x.seq,
    from: new Date(x.startedAt!).getTime(),
    to: started[i + 1] ? new Date(started[i + 1].startedAt!).getTime() : Number.POSITIVE_INFINITY,
  }));
}

/** Numer części, w której nastąpiło zdarzenie; przed pierwszą - 1. */
export function sittingAt(s: SittingView[], at: Date | string | null | undefined): number | null {
  if (!at) return null;
  const t = new Date(at).getTime();
  const w = windows(s);
  if (!w.length) return null;
  for (const x of w) if (t >= x.from && t < x.to) return x.seq;
  return w[0].seq;
}

/** Część planowana (jeszcze nierozpoczęta) - termin kontynuacji. */
export const nextPlanned = (s: SittingView[]) => s.find((x) => !x.startedAt) ?? null;
/** Część trwająca. */
export const currentSitting = (s: SittingView[]) => s.find((x) => x.startedAt && !x.endedAt) ?? null;

const fmtDate = (d: string) => new Date(d).toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw", day: "numeric", month: "long", year: "numeric" });
const fmtTime = (d: string) => new Date(d).toLocaleTimeString("pl-PL", { timeZone: "Europe/Warsaw", hour: "2-digit", minute: "2-digit" });
/** "część 2 (12 marca 2026 r., godz. 10:00 - 12:15)" */
export function sittingLabel(x: SittingView): string {
  const when = x.startedAt ?? x.plannedAt;
  const hours = x.startedAt ? `godz. ${fmtTime(x.startedAt)}${x.endedAt ? ` - ${fmtTime(x.endedAt)}` : ""}` : x.plannedAt ? `godz. ${fmtTime(x.plannedAt)}` : "";
  return `część ${x.seq}${when ? ` (${[`${fmtDate(when)} r.`, hours].filter(Boolean).join(", ")})` : ""}`;
}
