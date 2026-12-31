"use client";

import { useCallback, useEffect, useState } from "react";
import { ask, notify, notifyFailure } from "@/lib/feedback";
import { CardHeader } from "./ui";
import { IconTrash } from "@/components/ui/Icon";

type Term = { id: string; label: string; startsOn: string; endsOn: string | null; current: boolean; upcoming: boolean; usage: { total: number } };
const SERIES: [string, string][] = [["INTERPELLATION", "interpelacje"], ["QUESTION", "zapytania"], ["DRAFT", "projekty uchwał"], ["RESOLUTION", "uchwały"]];
const day = (s: string | null) => (s ? s.split("-").reverse().join(".") : "");

/** Kadencje organu (Prompt 1A): opcjonalne; pusta lista - organ działa jak dotychczas. */
export function TermsCard({ unitId }: { unitId: string }) {
  const [terms, setTerms] = useState<Term[] | null>(null);
  const [numbering, setNumbering] = useState<string[]>([]);
  const [form, setForm] = useState({ label: "", startsOn: "", endsOn: "" });
  const [edit, setEdit] = useState<{ id: string; label: string; startsOn: string; endsOn: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch(`/api/org-units/${unitId}/terms`, { cache: "no-store" });
    if (!r.ok) { await notifyFailure(r); return; }
    const d = await r.json();
    setTerms(d.terms); setNumbering(d.termNumbering);
  }, [unitId]);
  useEffect(() => { void load(); }, [load]);

  async function call(method: string, url: string, body: unknown, ok: string) {
    setBusy(true);
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setBusy(false);
    if (!r.ok) { await notifyFailure(r); return null; }
    notify.success(ok);
    await load();
    return r.json();
  }

  async function assign() {
    const r = await fetch(`/api/org-units/${unitId}/terms/assign`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ apply: false }) });
    if (!r.ok) { await notifyFailure(r); return; }
    const c = await r.json();
    const n = c.inquiries + c.drafts + c.resolutions;
    if (!n) { notify.info("Brak wpisów bez kadencji, których data mieści się w kadencjach organu."); return; }
    if (await ask({
      title: "Przypisać kadencje starszym wpisom?",
      message: `Interpelacje i zapytania: ${c.inquiries}, projekty: ${c.drafts}, uchwały: ${c.resolutions}. Numery pozostają bez zmian.${c.remaining ? ` Bez kadencji zostanie: ${c.remaining}.` : ""}`,
      confirmLabel: "Przypisz",
    })) await call("POST", `/api/org-units/${unitId}/terms/assign`, { apply: true }, "Przypisano kadencje.");
  }

  if (!terms) return null;
  return (
    <div className="card" data-terms={unitId}>
      <CardHeader title="Kadencje" right={terms.length > 0 ? <button type="button" className="btn btn-sm" disabled={busy} onClick={assign}>Przypisz starsze wpisy</button> : undefined} />
      <div className="card-body d-flex flex-column gap-3">
        {terms.length > 0 && (
          <table className="table table-sm align-middle mb-0">
            <thead><tr><th>Kadencja</th><th>Od</th><th>Do</th><th>Stan</th><th><span className="visually-hidden">Akcje</span></th></tr></thead>
            <tbody>
              {terms.map((t) => edit?.id === t.id ? (
                <tr key={t.id}>
                  <td><input className="form-control form-control-sm" aria-label="Nazwa kadencji" value={edit.label} maxLength={60} onChange={(e) => setEdit({ ...edit, label: e.target.value })} /></td>
                  <td><input type="date" className="form-control form-control-sm" aria-label="Początek" value={edit.startsOn} onChange={(e) => setEdit({ ...edit, startsOn: e.target.value })} /></td>
                  <td><input type="date" className="form-control form-control-sm" aria-label="Koniec" value={edit.endsOn} onChange={(e) => setEdit({ ...edit, endsOn: e.target.value })} /></td>
                  <td colSpan={2} className="text-end text-nowrap">
                    <button type="button" className="btn btn-sm btn-primary me-1" disabled={busy} onClick={async () => { if (await call("PATCH", `/api/org-units/${unitId}/terms/${t.id}`, { label: edit.label, startsOn: edit.startsOn, endsOn: edit.endsOn || null }, "Zapisano kadencję.")) setEdit(null); }}>Zapisz</button>
                    <button type="button" className="btn btn-sm" onClick={() => setEdit(null)}>Anuluj</button>
                  </td>
                </tr>
              ) : (
                <tr key={t.id}>
                  <td className="fw-medium">{t.label}</td>
                  <td>{day(t.startsOn)}</td>
                  <td>{day(t.endsOn) || "-"}</td>
                  <td className="small">{t.current ? <span className="badge text-bg-success fw-normal">bieżąca</span> : t.upcoming ? "przyszła" : "zakończona"}</td>
                  <td className="text-end text-nowrap">
                    <button type="button" className="btn btn-sm btn-link p-0 me-2" onClick={() => setEdit({ id: t.id, label: t.label, startsOn: t.startsOn, endsOn: t.endsOn ?? "" })}>Zmień</button>
                    {t.usage.total === 0 && (
                      <button type="button" className="btn btn-sm btn-link text-body-secondary p-0" aria-label={`Usuń kadencję ${t.label}`} disabled={busy}
                        onClick={async () => { if (await ask({ title: "Usunąć kadencję?", message: `Kadencja „${t.label}” nie ma wpisów ani uprawnień.`, confirmLabel: "Usuń", danger: true })) await call("DELETE", `/api/org-units/${unitId}/terms/${t.id}`, {}, "Usunięto kadencję."); }}>
                        <IconTrash size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <form className="row g-2 align-items-end" onSubmit={async (e) => {
          e.preventDefault();
          if (await call("POST", `/api/org-units/${unitId}/terms`, { label: form.label, startsOn: form.startsOn, endsOn: form.endsOn || null }, "Dodano kadencję.")) setForm({ label: "", startsOn: "", endsOn: "" });
        }}>
          <div className="col-12 col-md-4"><label className="form-label small" htmlFor={`tm-label-${unitId}`}>Nazwa lub oznaczenie</label>
            <input id={`tm-label-${unitId}`} className="form-control form-control-sm" required maxLength={60} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></div>
          <div className="col-6 col-md-3"><label className="form-label small" htmlFor={`tm-from-${unitId}`}>Od</label>
            <input id={`tm-from-${unitId}`} type="date" required className="form-control form-control-sm" value={form.startsOn} onChange={(e) => setForm({ ...form, startsOn: e.target.value })} /></div>
          <div className="col-6 col-md-3"><label className="form-label small" htmlFor={`tm-to-${unitId}`}>Do <span className="text-body-secondary fw-normal">(opcjonalnie)</span></label>
            <input id={`tm-to-${unitId}`} type="date" className="form-control form-control-sm" value={form.endsOn} onChange={(e) => setForm({ ...form, endsOn: e.target.value })} /></div>
          <div className="col-12 col-md-2"><button className="btn btn-sm btn-outline-primary w-100" disabled={busy}>Dodaj kadencję</button></div>
        </form>
        {terms.length > 0 && (
          <div className="d-flex flex-wrap gap-3 align-items-center">
            <span className="small">Numeracja od 1 w każdej kadencji:</span>
            {SERIES.map(([k, l]) => (
              <div key={k} className="form-check mb-0">
                <input className="form-check-input" type="checkbox" id={`tm-num-${k}-${unitId}`} disabled={busy} checked={numbering.includes(k)}
                  onChange={(e) => void call("PATCH", `/api/org-units/${unitId}`, { termNumbering: e.target.checked ? [...numbering, k] : numbering.filter((x) => x !== k) }, "Zapisano numerację.")} />
                <label className="form-check-label" htmlFor={`tm-num-${k}-${unitId}`}>{l}</label>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
