"use client";

import { useCallback, useEffect, useState } from "react";
import { CardHeader } from "@/components/operator/ui";
import type { Readiness } from "@/lib/readiness";

// Gotowość posiedzenia (rozdz. 21): stan liczony na serwerze, odświeżany co 30 s i na żądanie.
export function ReadinessCard({ meetingId }: { meetingId: string }) {
  const [data, setData] = useState<Readiness | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/meetings/${meetingId}/readiness`, { cache: "no-store" });
      if (!r.ok) { setFailed(true); return; }
      setData(await r.json()); setFailed(false);
    } catch { setFailed(true); } finally { setBusy(false); }
  }, [meetingId]);

  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30000);
    return () => clearInterval(t);
  }, [load]);

  const errors = data?.issues.filter((i) => i.level === "error").length ?? 0;
  const warnings = (data?.issues.length ?? 0) - errors;
  const areas = [...new Set(data?.issues.map((i) => i.area) ?? [])];

  return (
    <div className="card" data-testid="readiness">
      <CardHeader
        title="Gotowość"
        sub={data ? `${errors ? `błędy ${errors}` : "bez błędów"}${warnings ? `, uwagi ${warnings}` : ""}` : undefined}
        right={<button type="button" className="btn btn-sm" disabled={busy} onClick={() => void load()}>{busy ? "Sprawdzanie…" : "Sprawdź"}</button>}
      />
      <div className="card-body small">
        {failed && <div className="text-danger">Nie udało się pobrać stanu gotowości.</div>}
        {data && (
          <div className="d-flex flex-wrap gap-3 mb-2 text-body-secondary">
            <span>punkty {data.counts.items}</span>
            <span>głosowania do uruchomienia {data.counts.votes}</span>
            <span>z prawem głosu {data.counts.voters}</span>
            <span>połączeni {data.counts.connected} z {data.counts.voters}</span>
          </div>
        )}
        {data && !data.issues.length && <div className="text-success fw-semibold">Brak uwag.</div>}
        {areas.map((a) => (
          <div key={a} className="mb-2">
            <div className="fw-semibold">{a}</div>
            <ul className="mb-0 ps-3">
              {data!.issues.filter((i) => i.area === a).map((i, k) => (
                <li key={k} className={i.level === "error" ? "text-danger" : undefined}>
                  <span className="fw-semibold">{i.level === "error" ? "Błąd: " : "Uwaga: "}</span>
                  {i.href ? <a href={i.href} className="link-body-emphasis">{i.text}</a> : i.text}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
