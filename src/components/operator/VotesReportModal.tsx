"use client";

import { useMemo, useState } from "react";
import { sittingAt, type SittingView } from "@/lib/sittingsView";

type V = { id: string; number: number | null; title: string; agendaItemId: string | null; scopeLabel?: string | null; openedAt: string | null; seriesId?: string | null };
type Item = { id: string; number: string; title: string; unnumbered?: boolean };

/**
 * Raport z głosowań - ustawienia przed pobraniem (rozdz. 16.5): wszystkie albo wybrane głosowania,
 * organ, kolejność, wariant i zestawienie udziału. Ustawienia nie dotyczą raportów indywidualnych.
 */
export function VotesReportModal({ meetingId, votes, agenda, organization, sittings = [], blocks = [], onClose }: {
  meetingId: string; votes: V[]; agenda: Item[]; organization?: string; sittings?: SittingView[];
  /** Bloki głosowań (moduł) - filtr raportu. */
  blocks?: { id: string; title: string }[]; onClose: () => void;
}) {
  const [block, setBlock] = useState("");
  const [unheld, setUnheld] = useState(false);
  const started = sittings.filter((x) => x.startedAt);
  const [sitting, setSitting] = useState("");
  const closed = useMemo(() => [...votes].sort((a, b) => (a.openedAt ?? "").localeCompare(b.openedAt ?? "") || (a.number ?? 0) - (b.number ?? 0)), [votes]);
  const organs = useMemo(() => [...new Set(closed.map((v) => v.scopeLabel).filter((x): x is string => !!x))], [closed]);
  const [organ, setOrgan] = useState("");
  const inOrgan = (v: V) => !organ || (organ === "main" ? !v.scopeLabel : v.scopeLabel === organ);
  const [sel, setSel] = useState<Set<string>>(() => new Set(closed.map((v) => v.id)));
  const [order, setOrder] = useState<"time" | "agenda">("time");
  const [variant, setVariant] = useState<"full" | "short">("full");
  const [participation, setParticipation] = useState(true);
  const visible = closed.filter(inOrgan).filter((v) => !block || v.seriesId === block).filter((v) => !sitting || sittingAt(sittings, v.openedAt) === Number(sitting));
  const chosen = visible.filter((v) => sel.has(v.id));
  const itemLabel = (id: string | null) => {
    const a = agenda.find((x) => x.id === id);
    return a ? (a.unnumbered ? a.title : `Pkt ${a.number}. ${a.title}`) : "Poza porządkiem obrad";
  };
  const href = (format: "pdf" | "docx") => {
    const q = new URLSearchParams({ order, variant, format });
    if (participation) q.set("participation", "1");
    if (organ) q.set("organ", organ);
    if (sitting) q.set("czesc", sitting);
    if (block) q.set("blok", block);
    if (unheld) q.set("pozycje", "1");
    if (chosen.length !== visible.length) q.set("ids", chosen.map((v) => v.id).join(","));
    return `/api/meetings/${meetingId}/votes-report?${q}`;
  };
  const toggle = (id: string, on: boolean) => setSel((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });

  return (
    <>
      <div className="modal-backdrop show" />
      <div className="modal d-block" tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="vr-title" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="modal-dialog modal-lg modal-dialog-scrollable">
          <div className="modal-content">
            <div className="modal-header">
              <h2 id="vr-title" className="modal-title fs-5">Raport z głosowań</h2>
              <button type="button" className="btn-close" aria-label="Zamknij" onClick={onClose} />
            </div>
            <div className="modal-body d-flex flex-column gap-3">
              <div className="row g-3">
                <div className="col-12 col-md-4">
                  <label className="form-label" htmlFor="vr-organ">Organ</label>
                  <select id="vr-organ" className="form-select" value={organ} onChange={(e) => setOrgan(e.target.value)}>
                    <option value="">Wszystkie</option>
                    <option value="main">{organization || "Organ posiedzenia"}</option>
                    {organs.map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                </div>
                <div className="col-6 col-md-4">
                  <label className="form-label" htmlFor="vr-order">Kolejność</label>
                  <select id="vr-order" className="form-select" value={order} onChange={(e) => setOrder(e.target.value as "time" | "agenda")}>
                    <option value="time">przebieg głosowań</option>
                    <option value="agenda">porządek obrad</option>
                  </select>
                </div>
                <div className="col-6 col-md-4">
                  <label className="form-label" htmlFor="vr-variant">Wariant</label>
                  <select id="vr-variant" className="form-select" value={variant} onChange={(e) => setVariant(e.target.value as "full" | "short")}>
                    <option value="full">pełny, z wykazami imiennymi</option>
                    <option value="short">skrócony</option>
                  </select>
                </div>
                {blocks.length > 0 && (
                  <div className="col-12 col-md-4">
                    <label className="form-label" htmlFor="vr-block">Blok głosowań</label>
                    <select id="vr-block" className="form-select" value={block} onChange={(e) => setBlock(e.target.value)}>
                      <option value="">Wszystkie</option>
                      {blocks.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
                    </select>
                  </div>
                )}
                {started.length > 1 && (
                  <div className="col-12 col-md-4">
                    <label className="form-label" htmlFor="vr-sit">Część posiedzenia</label>
                    <select id="vr-sit" className="form-select" value={sitting} onChange={(e) => setSitting(e.target.value)}>
                      <option value="">Całe posiedzenie</option>
                      {started.map((x) => <option key={x.seq} value={x.seq}>Część {x.seq} ({new Date(x.startedAt!).toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw" })})</option>)}
                    </select>
                  </div>
                )}
                <div className="col-12">
                  <label className="form-check mb-0"><input type="checkbox" className="form-check-input" checked={participation} onChange={(e) => setParticipation(e.target.checked)} /> <span className="form-check-label">Zestawienie udziału w głosowaniach jawnych</span></label>
                  <label className="form-check mb-0"><input type="checkbox" className="form-check-input" checked={unheld} onChange={(e) => setUnheld(e.target.checked)} /> <span className="form-check-label">Pozycje nieprzeprowadzone (wewnętrzny)</span></label>
                </div>
              </div>
              <fieldset>
                <legend className="form-label fs-6 d-flex align-items-center gap-2 mb-2">
                  Głosowania ({chosen.length} z {visible.length})
                  <button type="button" className="btn btn-sm ms-auto" onClick={() => setSel(new Set(closed.map((v) => v.id)))}>Wszystkie</button>
                  <button type="button" className="btn btn-sm" onClick={() => setSel(new Set())}>Żadne</button>
                </legend>
                {visible.length === 0 && <div className="small text-body-secondary">Brak zamkniętych głosowań.</div>}
                <ul className="list-unstyled mb-0 d-flex flex-column gap-1">
                  {visible.map((v) => (
                    <li key={v.id}>
                      <label className="form-check mb-0">
                        <input type="checkbox" className="form-check-input" checked={sel.has(v.id)} onChange={(e) => toggle(v.id, e.target.checked)} />
                        <span className="form-check-label"><strong>nr {v.number ?? "-"}</strong> {v.title}
                          <span className="d-block small text-body-secondary">{itemLabel(v.agendaItemId)}{v.scopeLabel ? ` - ${v.scopeLabel}` : ""}</span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={onClose}>Zamknij</button>
              <a className={`btn${chosen.length ? "" : " disabled"}`} aria-disabled={!chosen.length} href={chosen.length ? href("docx") : undefined}>Pobierz DOCX</a>
              <a className={`btn btn-primary${chosen.length ? "" : " disabled"}`} aria-disabled={!chosen.length} href={chosen.length ? href("pdf") : undefined}>Pobierz PDF</a>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
