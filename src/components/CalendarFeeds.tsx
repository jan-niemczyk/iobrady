"use client";

import { useEffect, useState } from "react";
import { ask, notify, notifyFailure } from "@/lib/feedback";

type Feed = { id: string; scope: "ALL" | "ORG_UNIT" | "MINE"; orgUnitId: string | null; url: string; lastAccessAt: string | null };
type Unit = { id: string; name: string };

/** Subskrypcje kalendarza posiedzeń: zakres do wyboru, adres do wklejenia w kalendarzu. */
export function CalendarFeeds({ participant }: { participant: boolean }) {
  const [feeds, setFeeds] = useState<Feed[] | null>(null);
  const [units, setUnits] = useState<Unit[]>([]);
  const [scope, setScope] = useState<Feed["scope"]>(participant ? "MINE" : "ALL");
  const [unitId, setUnitId] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const r = await fetch("/api/account/calendar-feeds", { cache: "no-store" });
    if (!r.ok) { setFeeds([]); return; }
    const d = await r.json();
    setFeeds(d.feeds); setUnits(d.units);
  }
  useEffect(() => { load(); }, []);

  const label = (f: Feed) => f.scope === "MINE" ? "Moje posiedzenia" : f.scope === "ORG_UNIT" ? `Organ: ${units.find((u) => u.id === f.orgUnitId)?.name ?? "-"}` : participant ? "Wszystkie dostępne posiedzenia" : "Wszystkie posiedzenia";

  async function add() {
    setBusy(true);
    const r = await fetch("/api/account/calendar-feeds", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scope, orgUnitId: scope === "ORG_UNIT" ? unitId : null }) });
    setBusy(false);
    if (!r.ok) { await notifyFailure(r); return; }
    await load();
  }
  async function copy(f: Feed) {
    try { await navigator.clipboard.writeText(f.url); notify.success("Skopiowano adres"); }
    catch { notify.info("Adres subskrypcji", f.url); }
  }
  async function regen(f: Feed) {
    if (!(await ask({ title: "Nowy adres subskrypcji?", message: "Dotychczasowy adres przestanie działać. Kalendarze, w których go dodano, trzeba będzie zasubskrybować ponownie.", confirmLabel: "Utwórz nowy adres", danger: true }))) return;
    const r = await fetch(`/api/account/calendar-feeds/${f.id}`, { method: "PATCH" });
    if (!r.ok) { await notifyFailure(r); return; }
    await load();
  }
  async function remove(f: Feed) {
    if (!(await ask({ title: "Usunąć subskrypcję?", message: "Adres przestanie działać.", confirmLabel: "Usuń", danger: true }))) return;
    const r = await fetch(`/api/account/calendar-feeds/${f.id}`, { method: "DELETE" });
    if (!r.ok) { await notifyFailure(r); return; }
    await load();
  }

  if (feeds === null) return null;
  return (
    <div className="d-flex flex-column gap-3">
      {feeds.map((f) => (
        <div key={f.id} className="border rounded-2 p-2">
          <div className="small fw-medium mb-1">{label(f)}</div>
          <input className="form-control form-control-sm mb-2" readOnly value={f.url} aria-label={`Adres subskrypcji: ${label(f)}`} onFocus={(e) => e.currentTarget.select()} />
          <div className="d-flex flex-wrap gap-1">
            <button type="button" className="btn btn-sm" onClick={() => copy(f)}>Kopiuj adres</button>
            <a className="btn btn-sm" href={f.url.replace(/^https?:/, "webcal:")}>Subskrybuj</a>
            <button type="button" className="btn btn-sm" onClick={() => regen(f)}>Nowy adres</button>
            <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => remove(f)}>Usuń</button>
          </div>
          <div className="form-text">{f.lastAccessAt ? `Ostatnie pobranie przez kalendarz: ${new Date(f.lastAccessAt).toLocaleString("pl-PL")}` : "Kalendarz jeszcze nie pobrał tego adresu."}</div>
        </div>
      ))}
      <div className="d-flex flex-wrap gap-2 align-items-end">
        <div>
          <label className="form-label small mb-1" htmlFor="cal-scope">Zakres</label>
          <select id="cal-scope" className="form-select form-select-sm" value={scope} onChange={(e) => setScope(e.target.value as Feed["scope"])}>
            {participant && <option value="MINE">Moje posiedzenia</option>}
            <option value="ALL">{participant ? "Wszystkie dostępne posiedzenia" : "Wszystkie posiedzenia"}</option>
            {units.length > 0 && <option value="ORG_UNIT">Posiedzenia organu</option>}
          </select>
        </div>
        {scope === "ORG_UNIT" && (
          <div>
            <label className="form-label small mb-1" htmlFor="cal-unit">Organ</label>
            <select id="cal-unit" className="form-select form-select-sm" value={unitId} onChange={(e) => setUnitId(e.target.value)}>
              <option value="">wybierz</option>
              {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </div>
        )}
        <button type="button" className="btn btn-sm btn-primary" disabled={busy || (scope === "ORG_UNIT" && !unitId)} onClick={add}>Utwórz subskrypcję</button>
      </div>
    </div>
  );
}
