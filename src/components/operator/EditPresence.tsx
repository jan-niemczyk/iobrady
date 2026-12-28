"use client";

import { useEffect, useRef, useState } from "react";
import { ask } from "@/lib/feedback";

/** Pokazuje, że ten sam element ma otwarty ktoś inny (zgłoszenia co 15 s). */
export function EditPresence({ resource }: { resource: string }) {
  const [others, setOthers] = useState<{ name: string; since: string }[]>([]);
  const tab = useRef<string>("");
  useEffect(() => {
    if (!tab.current) tab.current = Math.random().toString(36).slice(2, 12);
    let alive = true;
    const ping = async () => {
      try {
        const r = await fetch("/api/presence", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: resource, tab: tab.current }) });
        if (r.ok && alive) setOthers((await r.json()).others);
      } catch { /* bez sieci - bez zmian */ }
    };
    ping();
    const h = setInterval(ping, 15_000);
    const leave = () => { navigator.sendBeacon?.("/api/presence", new Blob([JSON.stringify({ key: resource, tab: tab.current, leave: true })], { type: "application/json" })); };
    window.addEventListener("pagehide", leave);
    return () => { alive = false; clearInterval(h); window.removeEventListener("pagehide", leave); leave(); };
  }, [resource]);
  if (!others.length) return null;
  return (
    <span className="badge text-bg-warning fw-normal" role="status">
      Edytuje także: {others.map((o) => o.name).join(", ")}
    </span>
  );
}

/**
 * Konflikt zapisu (409 z `conflict`): wybór - wczytać aktualną wersję albo świadomie nadpisać.
 * Zwraca "reload", "overwrite" albo null (gdy to nie konflikt).
 */
export async function resolveConflict(r: Response): Promise<"reload" | "overwrite" | "keep" | null> {
  if (r.status !== 409) return null;
  const j = await r.clone().json().catch(() => null);
  if (!j?.conflict) return null;
  if (await ask({ title: "Zmiany innej osoby", message: `${j.error} Wczytanie aktualnej wersji usunie Twoje niezapisane zmiany.`, confirmLabel: "Wczytaj aktualną wersję", cancelLabel: "Zostań przy swojej" })) return "reload";
  if (await ask({ title: "Nadpisać zmiany innej osoby?", message: "Zapisana zostanie Twoja wersja w całości.", confirmLabel: "Nadpisz", cancelLabel: "Anuluj", danger: true })) return "overwrite";
  return "keep";
}
