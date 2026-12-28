"use client";

import { useState } from "react";
import { notifyFailure } from "@/lib/feedback";

/** Własne podwójne zatwierdzenie oddania głosu (gdy nie jest włączone dla wszystkich). */
export function VoteConfirmToggle({ initial, forced }: { initial: boolean; forced: boolean }) {
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  async function change(v: boolean) {
    setOn(v);
    setBusy(true);
    const r = await fetch("/api/account/preferences", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ voteConfirm: v }) }).catch(() => null);
    setBusy(false);
    if (!r?.ok) { setOn(!v); await notifyFailure(r ?? new Error("Brak połączenia.")); }
  }
  return (
    <div className="form-check mb-0">
      <input className="form-check-input" type="checkbox" id="acc-voteconfirm" checked={forced || on} disabled={forced || busy}
        onChange={(e) => change(e.target.checked)} />
      <label className="form-check-label" htmlFor="acc-voteconfirm">Potwierdzaj oddanie głosu</label>
      {forced && <div className="form-text mt-0">Włączone dla wszystkich.</div>}
    </div>
  );
}
