"use client";

import { useEffect, useState } from "react";

type Opt = { id: string; label: string; organ: string };

/**
 * Filtr kadencji organu w rejestrach (Prompt 1A): „Wszystkie”, „Bez przypisania” i kadencje
 * organów. Gdy żaden organ nie ma kadencji, nic się nie wyświetla.
 */
export function TermFilter({ id, value, onChange, className }: { id: string; value: string; onChange: (v: string) => void; className?: string }) {
  const [opts, setOpts] = useState<Opt[]>([]);
  useEffect(() => {
    fetch("/api/terms", { cache: "no-store" }).then(async (r) => { if (r.ok) setOpts(await r.json()); });
  }, []);
  if (!opts.length) return null;
  return (
    <div className={className}>
      <label className="form-label small" htmlFor={id}>Kadencja organu</label>
      <select id={id} className="form-select form-select-sm" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Wszystkie</option>
        <option value="none">Bez przypisania</option>
        {opts.map((o) => <option key={o.id} value={o.id}>{o.organ}: {o.label}</option>)}
      </select>
    </div>
  );
}
