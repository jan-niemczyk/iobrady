"use client";

import { useState } from "react";
import { IconDownload } from "@/components/ui/Icon";
import { downloadFile } from "@/lib/download";
import { notify, notifyFailure } from "@/lib/feedback";

/** Raport PDF głosowania (renderowany na serwerze, te same zasady tajności co widok). */
export function ParticipantPdfButton({ voteId }: { voteId: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className="pt-btn pt-btn-sm" disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        const r = await downloadFile(`/api/votes/${encodeURIComponent(voteId)}/participant-report?format=pdf`);
        if (!r.ok) notify.error(r.message || "Nie udało się pobrać raportu PDF.");
      } catch (e) {
        void notifyFailure(e, "Nie udało się pobrać raportu PDF. Spróbuj ponownie.");
      } finally { setBusy(false); }
    }}>
      <IconDownload size={15} /> {busy ? "Generowanie…" : "Raport PDF"}
    </button>
  );
}
