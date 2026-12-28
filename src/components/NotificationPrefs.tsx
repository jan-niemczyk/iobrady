"use client";

import { useState } from "react";
import { notifyFailure } from "@/lib/feedback";

type Kind = { key: string; label: string };

/** Kanały powiadomień: w aplikacji zawsze, e-mailem wybrane rodzaje, od razu albo raz dziennie. */
export function NotificationPrefs({ kinds, initial, initialDigest, hasEmail }: { kinds: Kind[]; initial: string[]; initialDigest: boolean; hasEmail: boolean }) {
  const [on, setOn] = useState<string[]>(initial);
  const [digest, setDigest] = useState(initialDigest);
  async function save(next: { notifyEmail?: string[]; notifyDigest?: boolean }, undo: () => void) {
    const r = await fetch("/api/account/preferences", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next) }).catch(() => null);
    if (!r?.ok) { undo(); await notifyFailure(r ?? new Error("Brak połączenia.")); }
  }
  function toggle(k: string, v: boolean) {
    const prev = on;
    const next = v ? [...on, k] : on.filter((x) => x !== k);
    setOn(next);
    save({ notifyEmail: next }, () => setOn(prev));
  }
  function setMode(d: boolean) {
    const prev = digest;
    setDigest(d);
    save({ notifyDigest: d }, () => setDigest(prev));
  }
  return (
    <div className="d-flex flex-column gap-2">
      {!hasEmail && <div className="small text-body-secondary">Konto nie ma adresu e-mail.</div>}
      <div className="small fw-medium">Wysyłaj także e-mailem</div>
      {kinds.map((k) => (
        <div key={k.key} className="form-check mb-0">
          <input className="form-check-input" type="checkbox" id={`np-${k.key}`} disabled={!hasEmail} checked={on.includes(k.key)} onChange={(e) => toggle(k.key, e.target.checked)} />
          <label className="form-check-label" htmlFor={`np-${k.key}`}>{k.label}</label>
        </div>
      ))}
      <fieldset className="mt-1" disabled={!hasEmail || on.length === 0}>
        <legend className="small fw-medium mb-1">Częstotliwość</legend>
        <div className="form-check mb-0"><input className="form-check-input" type="radio" name="np-mode" id="np-now" checked={!digest} onChange={() => setMode(false)} /><label className="form-check-label" htmlFor="np-now">Od razu</label></div>
        <div className="form-check mb-0"><input className="form-check-input" type="radio" name="np-mode" id="np-digest" checked={digest} onChange={() => setMode(true)} /><label className="form-check-label" htmlFor="np-digest">Jedno zestawienie dziennie (rano)</label></div>
      </fieldset>
    </div>
  );
}
