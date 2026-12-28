"use client";

import { useCallback, useEffect, useState } from "react";
import { ask, notify, notifyFailure, readUserError } from "@/lib/feedback";
import { CardHeader } from "./ui";
import { IconArrowDown, IconArrowUp } from "@/components/ui/Icon";

type Row = { id: string; name: string; description: string | null; meetingType: string | null; items: number; updatedAt: string };
type Item = { title: string; description?: string | null; presenter: string | null; proposer: string | null; committee: string | null; isSubItem: boolean; unnumbered: boolean; speechLimitSec: number | null; votes?: unknown[]; from: number | null };
type Detail = { id: string; name: string; description: string | null; meetingType: string | null; location: string | null; orgUnitIds: string[]; noticeTemplateId: string | null; agenda: Item[]; settings: Record<string, unknown> };

const json = (method: string, body: unknown) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Szablony przebiegu posiedzenia: lista, dane, grupy, szablon zawiadomienia i porządek. */
export function TemplatesClient({ units, notices }: { units: { id: string; name: string }[]; notices: { id: string; name: string }[] }) {
  const [list, setList] = useState<Row[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const load = useCallback(async () => {
    const r = await fetch("/api/proceeding-templates", { cache: "no-store" });
    if (r.ok) setList(await r.json());
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function create() {
    const r = await fetch("/api/proceeding-templates", json("POST", { name: newName }));
    if (!r.ok) { notifyFailure("Nie utworzono szablonu", await readUserError(r)); return; }
    setNewName(""); await load(); setOpen((await r.json()).id);
  }

  return (
    <div className="d-flex flex-column gap-3">
      <div className="card">
        <CardHeader title="Szablony" right={
          <form className="d-flex gap-2" onSubmit={(e) => { e.preventDefault(); if (newName.trim()) void create(); }}>
            <input className="form-control form-control-sm" style={{ width: 240 }} value={newName} maxLength={200} onChange={(e) => setNewName(e.target.value)} placeholder="Nazwa nowego szablonu" aria-label="Nazwa nowego szablonu" />
            <button className="btn btn-sm btn-primary" disabled={!newName.trim()}>Utwórz</button>
          </form>
        } />
        {list && list.length === 0 && <div className="card-body text-body-secondary">Brak szablonów.</div>}
        {list && list.length > 0 && (
          <ul className="list-group list-group-flush">
            {list.map((t) => (
              <li key={t.id} className="list-group-item">
                <div className="d-flex align-items-center gap-3">
                  <button type="button" className="btn btn-link p-0 text-start fw-semibold text-decoration-none flex-grow-1" onClick={() => setOpen(open === t.id ? null : t.id)} aria-expanded={open === t.id}>{t.name}</button>
                  <span className="small text-body-secondary">{t.meetingType ? `${t.meetingType}, ` : ""}{t.items} pkt</span>
                </div>
                {open === t.id && <TemplateEditor id={t.id} units={units} notices={notices} onChanged={load} onDeleted={() => { setOpen(null); void load(); }} />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function TemplateEditor({ id, units, notices, onChanged, onDeleted }: { id: string; units: { id: string; name: string }[]; notices: { id: string; name: string }[]; onChanged: () => void; onDeleted: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch(`/api/proceeding-templates/${id}`, { cache: "no-store" }).then(async (r) => {
      if (!r.ok) return;
      const t = await r.json() as Detail;
      setD({ ...t, agenda: t.agenda.map((x, i) => ({ ...x, from: i })) });
    });
  }, [id]);
  if (!d) return <div className="small text-body-secondary py-2">Wczytywanie…</div>;
  const set = (patch: Partial<Detail>) => { setD({ ...d, ...patch }); setDirty(true); };
  const setItem = (i: number, patch: Partial<Item>) => set({ agenda: d.agenda.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
  const move = (i: number, dir: -1 | 1) => { const a = [...d.agenda]; const j = i + dir; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; set({ agenda: a }); };
  let main = 0, sub = 0;
  const numbers = d.agenda.map((x) => (x.unnumbered ? "" : x.isSubItem && main ? `${main}.${++sub}` : (sub = 0, String(++main))));

  async function save() {
    setBusy(true);
    const r = await fetch(`/api/proceeding-templates/${id}`, json("PATCH", {
      name: d!.name, description: d!.description, meetingType: d!.meetingType, location: d!.location, orgUnitIds: d!.orgUnitIds, noticeTemplateId: d!.noticeTemplateId || null,
      agenda: d!.agenda.map((x) => ({ title: x.title, description: x.description ?? null, presenter: x.presenter, proposer: x.proposer, committee: x.committee, isSubItem: x.isSubItem, unnumbered: x.unnumbered, speechLimitSec: x.speechLimitSec, from: x.from })),
    }));
    setBusy(false);
    if (!r.ok) { notifyFailure("Nie zapisano szablonu", await readUserError(r)); return; }
    setDirty(false); notify.success("Zapisano szablon", d!.name); onChanged();
  }
  async function remove() {
    if (!(await ask({ title: `Usunąć szablon „${d!.name}”?`, message: "Posiedzenia utworzone z szablonu nie zmienią się.", confirmLabel: "Usuń", danger: true }))) return;
    const r = await fetch(`/api/proceeding-templates/${id}`, { method: "DELETE" });
    if (!r.ok) { notifyFailure("Nie usunięto szablonu", await readUserError(r)); return; }
    onDeleted();
  }

  return (
    <div className="pt-3">
      <div className="row g-3">
        <div className="col-12 col-md-6"><label className="form-label" htmlFor={`tn-${id}`}>Nazwa</label><input id={`tn-${id}`} className="form-control" value={d.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} /></div>
        <div className="col-12 col-md-6"><label className="form-label" htmlFor={`tt-${id}`}>Typ posiedzenia</label><input id={`tt-${id}`} className="form-control" value={d.meetingType ?? ""} maxLength={200} onChange={(e) => set({ meetingType: e.target.value })} /></div>
        <div className="col-12 col-md-6"><label className="form-label" htmlFor={`tl-${id}`}>Miejsce</label><input id={`tl-${id}`} className="form-control" value={d.location ?? ""} maxLength={300} onChange={(e) => set({ location: e.target.value })} /></div>
        <div className="col-12 col-md-6">
          <label className="form-label" htmlFor={`tz-${id}`}>Szablon zawiadomienia</label>
          <select id={`tz-${id}`} className="form-select" value={d.noticeTemplateId ?? ""} onChange={(e) => set({ noticeTemplateId: e.target.value || null })}>
            <option value="">Brak</option>
            {notices.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
          </select>
        </div>
        {units.length > 0 && (
          <fieldset className="col-12">
            <legend className="form-label fs-6 mb-1">Grupy</legend>
            <div className="d-flex flex-wrap gap-3">
              {units.map((u) => (
                <div key={u.id} className="form-check">
                  <input className="form-check-input" type="checkbox" id={`tu-${id}-${u.id}`} checked={d.orgUnitIds.includes(u.id)} onChange={(e) => set({ orgUnitIds: e.target.checked ? [...d.orgUnitIds, u.id] : d.orgUnitIds.filter((x) => x !== u.id) })} />
                  <label className="form-check-label" htmlFor={`tu-${id}-${u.id}`}>{u.name}</label>
                </div>
              ))}
            </div>
          </fieldset>
        )}
      </div>

      <div className="mt-3">
        <div className="form-label">Porządek obrad</div>
        <ol className="list-unstyled mb-2 border rounded">
          {d.agenda.map((x, i) => (
            <li key={i} className="d-flex gap-2 align-items-center px-2 py-1 border-bottom" style={{ paddingLeft: x.isSubItem ? 32 : undefined }}>
              <span className="fw-semibold text-end" style={{ minWidth: 34 }}>{numbers[i] ? `${numbers[i]}.` : ""}</span>
              <input className="form-control form-control-sm" value={x.title} maxLength={1000} onChange={(e) => setItem(i, { title: e.target.value })} aria-label={`Tytuł punktu ${i + 1}`} />
              <input className="form-control form-control-sm" style={{ maxWidth: 180 }} value={x.presenter ?? ""} maxLength={300} placeholder="Referent" onChange={(e) => setItem(i, { presenter: e.target.value || null })} aria-label="Referent" />
              {!!x.votes?.length && <span className="small text-body-secondary text-nowrap">{x.votes.length} głos.</span>}
              <div className="btn-group btn-group-sm flex-shrink-0">
                <button type="button" className="btn" title={x.isSubItem ? "Zmień na punkt" : "Zmień na podpunkt"} onClick={() => setItem(i, { isSubItem: !x.isSubItem })}>{x.isSubItem ? "Pkt" : "Podpkt"}</button>
                <button type="button" className="btn" title={x.unnumbered ? "Nadaj numer" : "Bez numeru"} onClick={() => setItem(i, { unnumbered: !x.unnumbered })}>{x.unnumbered ? "Nr" : "Bez nr"}</button>
                <button type="button" className="btn" aria-label="Wyżej" disabled={i === 0} onClick={() => move(i, -1)}><IconArrowUp /></button>
                <button type="button" className="btn" aria-label="Niżej" disabled={i === d.agenda.length - 1} onClick={() => move(i, 1)}><IconArrowDown /></button>
                <button type="button" className="btn text-danger" aria-label="Usuń punkt" onClick={() => set({ agenda: d.agenda.filter((_, k) => k !== i) })}>Usuń</button>
              </div>
            </li>
          ))}
        </ol>
        <button type="button" className="btn btn-sm" onClick={() => set({ agenda: [...d.agenda, { title: "Nowy punkt", presenter: null, proposer: null, committee: null, isSubItem: false, unnumbered: false, speechLimitSec: null, from: null }] })}>+ Punkt</button>
      </div>

      <div className="d-flex justify-content-between mt-3">
        <button type="button" className="btn btn-sm text-danger" onClick={remove}>Usuń szablon</button>
        <button type="button" className="btn btn-primary btn-sm" disabled={!dirty || busy || !d.name.trim() || d.agenda.some((x) => !x.title.trim())} onClick={save}>{busy ? "Zapisuję…" : "Zapisz"}</button>
      </div>
    </div>
  );
}
