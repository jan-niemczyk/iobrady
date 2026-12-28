"use client";

import { useEffect, useState } from "react";

/**
 * Stały ekran: osadza ekran przypisanego posiedzenia i przełącza go, gdy operator wskaże inne.
 * Unieważniony token albo usunięty ekran - strona się przeładowuje i kończy na "nie znaleziono".
 */
export function ScreenClient({ screenId, token, overlay, initial }: { screenId: string; token: string; overlay: boolean; initial: string | null }) {
  const [src, setSrc] = useState(initial);
  // Nakładka transmisji: przezroczyste tło strony, jak w samej nakładce.
  useEffect(() => {
    if (!overlay) return;
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
  }, [overlay]);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await fetch(`/api/screen-target/${screenId}?t=${encodeURIComponent(token)}`, { cache: "no-store" });
        if (r.status === 404) { window.location.reload(); return; }
        if (!r.ok) return;
        const d = await r.json() as { target: { src: string } | null };
        if (alive) setSrc(d.target?.src ?? null);
      } catch { /* chwilowy brak sieci - zostaje bieżący widok */ }
    };
    const t = setInterval(tick, 4000);
    return () => { alive = false; clearInterval(t); };
  }, [screenId, token]);

  if (!src) return <div style={{ position: "fixed", inset: 0, background: overlay ? "transparent" : "#fff" }} />;
  return (
    <iframe key={src} src={src} title="Ekran posiedzenia" allow="autoplay; fullscreen"
      style={{ position: "fixed", inset: 0, width: "100vw", height: "100vh", border: 0, background: overlay ? "transparent" : "#fff" }} />
  );
}
