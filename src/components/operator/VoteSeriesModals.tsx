"use client";

import { useMemo, useState } from "react";
import { Modal } from "@/components/operator/Modal";
import { IconArrowDown, IconArrowUp } from "@/components/ui/Icon";
import { notify, notifyFailure } from "@/lib/feedback";
import type { ElectionState } from "@/lib/electionRounds";

export interface SeriesState {
  id: string;
  title: string;
  kind: string;
  seats: number | null;
  advanceRule: string;
  advanceTop: number | null;
  withdrawn: string[];
  election: ElectionState | null;
  /** Blok głosowań (etap 6). */
  description?: string | null;
  state?: string;
  reorderUnlocked?: boolean;
  focusVoteId?: string | null;
}

export interface SeriesVote {
  id: string;
  title: string;
  number: number | null;
  status: string;
  type: string;
  seriesId?: string | null;
  seriesPos?: number | null;
  scope: string | null;
  options: { label: string; resultCount?: number | null }[];
  maxSelections: number | null;
}

const RULES = [
  ["ALL", "wszyscy niewybrani kandydaci"],
  ["DROP_LAST", "bez kandydata z najmniejszą liczbą głosów"],
  ["TOP", "najlepsi kandydaci (liczba poniżej)"],
] as const;

async function send(method: string, url: string, body?: unknown) {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) { await notifyFailure(r); return null; }
  return r.json().catch(() => ({}));
}

/** Utworzenie albo zmiana serii: nazwa, rodzaj, kolejność głosowań (z organem głosującym). */
export function SeriesModal({ meetingId, series, votes, initialIds, onClose, onDone, kinds = { SERIES: true, ELECTION: true }, defaultKind }: {
  /** Rodzaj wybrany z góry (np. blok z zaznaczonych pozycji). */
  defaultKind?: "SERIES" | "ELECTION";
  meetingId: string;
  /** Rodzaje dostępne według modułów (bloki głosowań, wybory wieloturowe). */
  kinds?: { SERIES: boolean; ELECTION: boolean };
  series: SeriesState | null;
  votes: SeriesVote[];
  /** Wstępny skład (np. głosowanie, od którego zaczynają się wybory). */
  initialIds?: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [title, setTitle] = useState(series?.title ?? "");
  const [kind, setKind] = useState(series?.kind ?? defaultKind ?? ((initialIds?.length && kinds.ELECTION) || !kinds.SERIES ? "ELECTION" : "SERIES"));
  const [description, setDescription] = useState(series?.description ?? "");
  const firstList = votes.find((v) => initialIds?.includes(v.id));
  const [seats, setSeats] = useState(String(series?.seats ?? firstList?.maxSelections ?? 1));
  const [rule, setRule] = useState(series?.advanceRule ?? "ALL");
  const [top, setTop] = useState(series?.advanceTop != null ? String(series.advanceTop) : "");
  // Kolejność z seriesPos (stan posiedzenia jest posortowany inaczej).
  const [ids, setIds] = useState<string[]>(() => series ? votes.filter((v) => v.seriesId === series.id).sort((a, b) => (a.seriesPos ?? 0) - (b.seriesPos ?? 0)).map((v) => v.id) : (initialIds ?? []));
  // Skład z chwili otwarcia okna: zmiana innej osoby w międzyczasie zostanie zgłoszona, bez nadpisania.
  const [baseIds] = useState<string[]>(() => (series ? votes.filter((v) => v.seriesId === series.id).sort((a, b) => (a.seriesPos ?? 0) - (b.seriesPos ?? 0)).map((v) => v.id) : []));
  const [busy, setBusy] = useState(false);
  const byId = useMemo(() => new Map(votes.map((v) => [v.id, v])), [votes]);
  const fixed = (id: string) => { const s = byId.get(id)?.status; return s !== "READY" && s !== "DRAFT" && s !== "IRRELEVANT"; };
  const available = votes.filter((v) => !ids.includes(v.id) && !v.seriesId && v.status === "READY" && (kind !== "ELECTION" || v.type === "LIST"));
  const desc = kind === "SERIES" ? { description: description.trim() || null } : {};
  const move = (i: number, d: -1 | 1) => setIds((a) => { const b = [...a]; [b[i], b[i + d]] = [b[i + d], b[i]]; return b; });

  async function save() {
    const cfg = kind === "ELECTION" ? { seats: Math.max(1, parseInt(seats, 10) || 1), advanceRule: rule, advanceTop: rule === "TOP" && top ? parseInt(top, 10) : null } : {};
    setBusy(true);
    const r = series
      ? await send("PATCH", `/api/vote-series/${series.id}`, { title, voteIds: ids, ...(series.kind === "SERIES" ? { baseIds } : {}), ...cfg, ...desc })
      : await send("POST", `/api/meetings/${meetingId}/vote-series`, { title, kind, voteIds: ids, ...cfg, ...desc });
    setBusy(false);
    if (!r) return;
    notify.success(series ? "Zapisano serię" : kind === "ELECTION" ? "Utworzono wybory" : "Utworzono blok głosowań");
    onDone();
  }

  let prevScope: string | null | undefined;
  return (
    <Modal title={series ? (series.kind === "ELECTION" ? "Wybory" : "Seria głosowań") : kind === "ELECTION" ? "Wybory w turach" : "Nowy blok głosowań"} onClose={onClose} size="lg"
      footer={<>
        <button className="btn" onClick={onClose}>Anuluj</button>
        <button className="btn btn-primary" disabled={busy || !title.trim() || ids.length === 0} onClick={save}>Zapisz</button>
      </>}>
      <div className="d-flex flex-column gap-3">
        <div className="row g-2">
          <div className="col-12 col-md-8">
            <label className="form-label" htmlFor="vs-title">Nazwa</label>
            <input id="vs-title" className="form-control" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} autoFocus />
          </div>
          {!series && kinds.SERIES && kinds.ELECTION && (
            <div className="col-12 col-md-4">
              <label className="form-label" htmlFor="vs-kind">Rodzaj</label>
              <select id="vs-kind" className="form-select" value={kind} onChange={(e) => { setKind(e.target.value); if (e.target.value === "ELECTION") setIds((a) => a.filter((x) => byId.get(x)?.type === "LIST")); }}>
                <option value="SERIES">seria głosowań</option>
                <option value="ELECTION">wybory w turach</option>
              </select>
            </div>
          )}
        </div>
        {kind === "SERIES" && (
          <div>
            <label className="form-label" htmlFor="vs-desc">Opis</label>
            <textarea id="vs-desc" className="form-control" rows={2} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
        )}
        {kind === "ELECTION" && (
          <div className="row g-2">
            <div className="col-6 col-md-3">
              <label className="form-label" htmlFor="vs-seats">Miejsca do obsadzenia</label>
              <input id="vs-seats" type="number" min={1} className="form-control" value={seats} onChange={(e) => setSeats(e.target.value)} />
            </div>
            <div className="col-12 col-md-6">
              <label className="form-label" htmlFor="vs-rule">Do kolejnej tury przechodzą</label>
              <select id="vs-rule" className="form-select" value={rule} onChange={(e) => setRule(e.target.value)}>
                {RULES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            {rule === "TOP" && (
              <div className="col-6 col-md-3">
                <label className="form-label" htmlFor="vs-top">Liczba kandydatów</label>
                <input id="vs-top" type="number" min={1} className="form-control" value={top} placeholder="2 x miejsca" onChange={(e) => setTop(e.target.value)} />
              </div>
            )}
          </div>
        )}
        <div>
          <div className="form-label">Kolejność</div>
          {ids.length === 0 ? <div className="small text-body-secondary">Brak głosowań.</div> : (
            <ul className="list-group">
              {ids.map((id, i) => {
                const v = byId.get(id);
                if (!v) return null;
                const changed = prevScope !== undefined && (prevScope ?? "") !== (v.scope ?? "");
                prevScope = v.scope;
                return (
                  <li key={id} className="list-group-item d-flex align-items-center gap-2">
                    <span className="row-num mono small">{i + 1}.</span>
                    <div className="flex-grow-1 min-w-0">
                      <div className="text-truncate" title={v.title}>{v.number != null && <span className="mono me-1">#{v.number}</span>}{v.title}</div>
                      <div className="small">
                        <span className="text-body-secondary">Głosuje:</span> <span className="fw-semibold">{v.scope ?? "cały skład"}</span>
                        {changed && <span className="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle ms-2">zmiana organu</span>}
                      </div>
                    </div>
                    <div className="btn-group btn-group-sm">
                      <button className="btn" disabled={i === 0 || fixed(id) || fixed(ids[i - 1])} onClick={() => move(i, -1)} aria-label="W górę"><IconArrowUp size={13} /></button>
                      <button className="btn" disabled={i === ids.length - 1 || fixed(id) || fixed(ids[i + 1])} onClick={() => move(i, 1)} aria-label="W dół"><IconArrowDown size={13} /></button>
                    </div>
                    <button className="btn btn-sm btn-outline-danger" disabled={fixed(id) || ids.slice(i + 1).some(fixed)} onClick={() => setIds((a) => a.filter((x) => x !== id))}>Usuń</button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {available.length > 0 && (
          <div>
            <label className="form-label" htmlFor="vs-add">Dodaj przygotowane głosowanie</label>
            <select id="vs-add" className="form-select" value="" onChange={(e) => e.target.value && setIds((a) => [...a, e.target.value])}>
              <option value="">Wybierz…</option>
              {available.map((v) => <option key={v.id} value={v.id}>{v.title}{v.scope ? ` (${v.scope})` : ""}</option>)}
            </select>
          </div>
        )}
      </div>
    </Modal>
  );
}

/**
 * Kolejna tura wyborów: wybrani, pozostałe miejsca, wynik ostatniej tury i proponowany skład
 * do sprawdzenia. Tworzy głosowanie przygotowane; otwiera je prowadzący.
 */
export function NextRoundModal({ series, votes, onClose, onDone }: {
  series: SeriesState;
  votes: SeriesVote[];
  onClose: () => void;
  onDone: () => void;
}) {
  const st = series.election!;
  const p = st.proposal;
  const roundNo = st.rounds.length + 1;
  const [withdrawn, setWithdrawn] = useState<string[]>(series.withdrawn);
  const [extra, setExtra] = useState<string[]>([]);
  const [newName, setNewName] = useState("");
  const [title, setTitle] = useState(p.kind === "RUNOFF" ? `${series.title} - dogrywka` : `${series.title} - tura ${roundNo}`);
  const [maxSel, setMaxSel] = useState(String(p.maxSelections || st.remainingSeats));
  const [busy, setBusy] = useState(false);
  const lastRound = st.rounds[st.rounds.length - 1];
  const lastVote = votes.find((v) => v.id === lastRound?.voteId);
  const candidates = [...p.candidates, ...extra].filter((c) => !withdrawn.includes(c));
  const ready = p.kind === "ROUND" || p.kind === "RUNOFF";

  async function toggleWithdrawn(label: string) {
    const next = withdrawn.includes(label) ? withdrawn.filter((x) => x !== label) : [...withdrawn, label];
    if (!(await send("PATCH", `/api/vote-series/${series.id}`, { withdrawn: next }))) return;
    setWithdrawn(next);
  }
  async function prepare() {
    setBusy(true);
    const r = await send("POST", `/api/vote-series/${series.id}/next-round`, { title, candidates, maxSelections: Math.max(1, parseInt(maxSel, 10) || 1) });
    setBusy(false);
    if (!r) return;
    notify.success(p.kind === "RUNOFF" ? "Przygotowano dogrywkę" : "Przygotowano kolejną turę");
    onDone();
  }

  return (
    <Modal title={`${series.title}: kolejna tura`} onClose={onClose} size="lg"
      footer={<>
        <button className="btn" onClick={onClose}>Zamknij</button>
        {ready && <button className="btn btn-primary" disabled={busy || candidates.length === 0 || !title.trim()} onClick={prepare}>Przygotuj głosowanie</button>}
      </>}>
      <div className="d-flex flex-column gap-3">
        <div className="d-flex flex-wrap gap-4">
          <div><div className="small text-body-secondary">Miejsca</div><div className="fs-5 mono">{st.seats}</div></div>
          <div><div className="small text-body-secondary">Pozostało do obsadzenia</div><div className="fs-5 mono">{st.remainingSeats}</div></div>
          <div className="min-w-0"><div className="small text-body-secondary">Wybrani</div><div>{st.elected.length ? st.elected.join(", ") : "-"}</div></div>
        </div>

        {lastRound && lastVote && (
          <div>
            <div className="form-label mb-1">Ostatnia tura{lastRound.number != null ? ` (głosowanie nr ${lastRound.number})` : ""}{lastRound.runoff ? ", dogrywka" : ""}</div>
            <div className="small text-body-secondary mb-1">{lastRound.threshold != null ? `Próg: ${lastRound.threshold} gł.` : "Bez progu: decyduje liczba głosów."}</div>
            <ResultTable vote={lastVote} round={lastRound} />
          </div>
        )}

        {p.kind === "DONE" && <div className="alert alert-success py-2 mb-0">Wszystkie miejsca są obsadzone.</div>}
        {p.kind === "WAIT" && <div className="alert alert-secondary py-2 mb-0">Tura w toku albo kolejna jest już przygotowana.</div>}
        {p.kind === "NONE" && <div className="alert alert-warning py-2 mb-0">Brak kandydatów do kolejnej tury.{p.note ? ` ${p.note}` : ""}</div>}

        {ready && (
          <>
            {p.kind === "RUNOFF" && <div className="alert alert-warning py-2 mb-0">Równa liczba głosów na granicy miejsc: dogrywka o {p.maxSelections} {p.maxSelections === 1 ? "miejsce" : "miejsca"}.</div>}
            {p.note && <div className="small text-body-secondary">{p.note}</div>}
            {p.eliminated.length > 0 && <div className="small"><span className="text-body-secondary">Odpadają:</span> {p.eliminated.join(", ")}</div>}
            <div>
              <div className="form-label mb-1">Kandydaci</div>
              <ul className="list-group">
                {[...p.candidates, ...extra].map((c) => (
                  <li key={c} className="list-group-item d-flex align-items-center gap-2">
                    <span className={`flex-grow-1${withdrawn.includes(c) ? " text-decoration-line-through text-body-secondary" : ""}`}>{c}</span>
                    {extra.includes(c)
                      ? <button className="btn btn-sm" onClick={() => setExtra((a) => a.filter((x) => x !== c))}>Usuń</button>
                      : <button className="btn btn-sm" onClick={() => void toggleWithdrawn(c)}>{withdrawn.includes(c) ? "Przywróć" : "Wycofaj kandydaturę"}</button>}
                  </li>
                ))}
              </ul>
              <div className="input-group input-group-sm mt-2" style={{ maxWidth: 420 }}>
                <input className="form-control" placeholder="Nowy kandydat" aria-label="Nowy kandydat" value={newName} maxLength={1000} onChange={(e) => setNewName(e.target.value)} />
                <button className="btn" disabled={!newName.trim() || candidates.includes(newName.trim()) || st.elected.includes(newName.trim())} onClick={() => { setExtra((a) => [...a, newName.trim()]); setNewName(""); }}>Dodaj</button>
              </div>
            </div>
            <div className="row g-2">
              <div className="col-12 col-md-8">
                <label className="form-label" htmlFor="nr-title">Tytuł głosowania</label>
                <input id="nr-title" className="form-control" value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="col-6 col-md-4">
                <label className="form-label" htmlFor="nr-max">Najwięcej wskazań</label>
                <input id="nr-max" type="number" min={1} max={Math.max(1, Math.min(st.remainingSeats, candidates.length))} className="form-control" value={maxSel} onChange={(e) => setMaxSel(e.target.value)} />
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function ResultTable({ vote, round }: { vote: SeriesVote; round: ElectionState["rounds"][number] }) {
  return (
    <table className="table table-sm mb-0">
      <thead><tr><th>Kandydat</th><th className="text-end">Głosy</th><th /></tr></thead>
      <tbody>
        {vote.options.map((o) => ({ label: o.label, yes: o.resultCount ?? 0 })).sort((a, b) => b.yes - a.yes).map((o) => (
          <tr key={o.label}>
            <td>{o.label}</td>
            <td className="text-end mono">{o.yes}</td>
            <td className="small">{round.elected.includes(o.label) ? <span className="fw-semibold">wybrano</span> : round.tie?.candidates.includes(o.label) ? "remis" : ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
