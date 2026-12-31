"use client";

import { useState } from "react";
import { downloadFile } from "@/lib/download";

/**
 * Pobranie raportu PDF głosowania (albo wszystkich zakończonych) w widoku publicznym.
 * PDF powstaje na serwerze tym samym szablonem co raporty operatora.
 */
export function PublicPdfButton({ meetingId, voteId, label, className }: {
  meetingId: string; voteId?: string; label: string; className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true); setError(null);
    try {
      const q = voteId ? `&vote=${encodeURIComponent(voteId)}` : "";
      const r = await downloadFile(`/api/public/meetings/${encodeURIComponent(meetingId)}/report-data?format=pdf${q}`, { cache: "no-store" });
      if (!r.ok) setError(r.status === 404 ? "Brak zakończonych głosowań do pobrania." : "Nie udało się przygotować pliku PDF. Spróbuj ponownie.");
    } catch {
      setError("Nie udało się przygotować pliku PDF. Spróbuj ponownie.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="d-inline-flex flex-column align-items-start">
      <button type="button" className={className ?? "btn btn-outline-primary btn-sm pub-tap"} onClick={download} disabled={busy} aria-busy={busy}>
        {busy ? "Przygotowywanie PDF…" : label}
      </button>
      {error && <span role="alert" className="small text-danger mt-1">{error}</span>}
    </span>
  );
}
