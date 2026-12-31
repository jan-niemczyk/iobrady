"use client";

import { useState } from "react";
import { downloadFile } from "@/lib/download";
import { notify, notifyFailure } from "@/lib/feedback";

/** Przycisk pobrania pliku wygenerowanego na serwerze (PDF, DOCX, ZIP). */
export function ServerFileButton({ url, label, className = "btn btn-sm" }: { url: string; label: string; className?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className={className} disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        const r = await downloadFile(url);
        if (!r.ok) notify.error(r.message || "Nie udało się pobrać pliku.");
      } catch (e) {
        void notifyFailure(e, "Nie udało się pobrać pliku. Spróbuj ponownie.");
      } finally { setBusy(false); }
    }}>
      {busy ? "Generowanie…" : label}
    </button>
  );
}
