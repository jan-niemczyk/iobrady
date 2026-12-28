"use client";

import { useState } from "react";

/** Źródło przebiegu nowego posiedzenia: puste, szablon albo inne posiedzenie, z wyborem elementów. */
export function NewMeetingSource({ templates, meetings }: { templates: { id: string; name: string; items: number }[]; meetings: { id: string; label: string; items: number }[] }) {
  const [source, setSource] = useState("");
  const fromMeeting = source.startsWith("m:");
  return (
    <div className="col-12">
      <label className="form-label" htmlFor="source">Na podstawie</label>
      <select className="form-select" id="source" name="source" value={source} onChange={(e) => setSource(e.target.value)}>
        <option value="">Puste posiedzenie</option>
        {templates.length > 0 && <optgroup label="Szablony">{templates.map((t) => <option key={t.id} value={`t:${t.id}`}>{t.name} ({t.items} pkt)</option>)}</optgroup>}
        {meetings.length > 0 && <optgroup label="Kopia posiedzenia">{meetings.map((m) => <option key={m.id} value={`m:${m.id}`}>{m.label} ({m.items} pkt)</option>)}</optgroup>}
      </select>
      {source && (
        <div className="d-flex flex-wrap gap-3 mt-2">
          {([["copyContent", "Porządek obrad"], ["copyVotes", "Przygotowane głosowania"], ["copySettings", "Ustawienia"], ...(fromMeeting ? [["copyMaterials", "Materiały"]] : [])] as [string, string][]).map(([n, l]) => (
            <div className="form-check" key={n}>
              <input className="form-check-input" type="checkbox" name={n} id={n} defaultChecked={n !== "copyMaterials"} />
              <label className="form-check-label" htmlFor={n}>{l}</label>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
