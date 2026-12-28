"use client";

import { useRef, useState } from "react";
import { ask, notify, notifyFailure } from "@/lib/feedback";

interface Screen { id: string; name: string; kind: string; token: string; meetingId: string | null }
interface Slide { id: string; name: string; imageUrl: string }

const dateText = (iso: string) => new Date(iso).toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw" });

async function send(method: string, url: string, body?: unknown) {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) { await notifyFailure(r); return null; }
  return r.json().catch(() => ({}));
}

/** Stałe adresy ekranów i nakładek (rozdz. 18.1) oraz plansze obrazkowe. */
export function ScreensClient({ initialScreens, initialSlides, meetings }: { initialScreens: Screen[]; initialSlides: Slide[]; meetings: { id: string; label: string; date: string }[] }) {
  const [screens, setScreens] = useState(initialScreens);
  const [slides, setSlides] = useState(initialSlides);
  const [name, setName] = useState("");
  const [kind, setKind] = useState("DISPLAY");
  const [slideName, setSlideName] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const link = (s: Screen) => `${origin}/screen/${s.id}?t=${encodeURIComponent(s.token)}`;

  async function reloadScreens() {
    const r = await fetch("/api/screens", { cache: "no-store" });
    if (r.ok) setScreens(((await r.json()).screens as Screen[]).map((s) => ({ id: s.id, name: s.name, kind: s.kind, token: s.token, meetingId: s.meetingId })));
  }
  async function reloadSlides() {
    const r = await fetch("/api/display-slides", { cache: "no-store" });
    if (r.ok) setSlides((await r.json()).slides);
  }
  async function upload() {
    const f = fileRef.current?.files?.[0];
    if (!f || !slideName.trim()) return;
    const fd = new FormData();
    fd.append("file", f); fd.append("name", slideName.trim());
    setBusy(true);
    const r = await fetch("/api/display-slides", { method: "POST", body: fd });
    setBusy(false);
    if (!r.ok) { await notifyFailure(r); return; }
    setSlideName(""); if (fileRef.current) fileRef.current.value = "";
    notify.success("Wgrano planszę");
    await reloadSlides();
  }

  return (
    <div className="d-flex flex-column gap-3">
      <div className="card">
        <div className="card-header"><strong>Stałe adresy</strong></div>
        <ul className="list-group list-group-flush">
          {screens.length === 0 && <li className="list-group-item text-body-secondary">Brak stałych adresów.</li>}
          {screens.map((s) => (
            <li key={s.id} className="list-group-item d-flex flex-column gap-2">
              <div className="d-flex flex-wrap align-items-center gap-2">
                <strong className="me-1">{s.name}</strong>
                <span className="badge text-bg-light border">{s.kind === "OVERLAY" ? "nakładka transmisji" : "ekran sali"}</span>
                <select className="form-select form-select-sm w-auto ms-auto" style={{ maxWidth: 380 }} aria-label={`Posiedzenie na ekranie ${s.name}`} value={s.meetingId ?? ""}
                  onChange={async (e) => { if (await send("PATCH", `/api/screens/${s.id}`, { meetingId: e.target.value || null })) { notify.success("Zmieniono posiedzenie na ekranie"); await reloadScreens(); } }}>
                  <option value="">Bez posiedzenia</option>
                  {meetings.map((m) => <option key={m.id} value={m.id}>{m.label} ({dateText(m.date)})</option>)}
                </select>
              </div>
              <div className="d-flex flex-wrap gap-1">
                <button className="btn btn-sm" onClick={async () => { await navigator.clipboard.writeText(link(s)); notify.success("Skopiowano adres"); }}>Kopiuj adres</button>
                <a className="btn btn-sm" href={link(s)} target="_blank" rel="noreferrer">Otwórz</a>
                <button className="btn btn-sm" onClick={async () => {
                  if (!(await ask({ title: "Nowy adres ekranu?", message: "Dotychczasowy adres przestanie działać. Trzeba będzie otworzyć nowy na urządzeniu w sali lub w programie transmisji.", confirmLabel: "Utwórz nowy adres" }))) return;
                  if (await send("PATCH", `/api/screens/${s.id}`, { regenerateToken: true })) { notify.success("Utworzono nowy adres"); await reloadScreens(); }
                }}>Nowy adres</button>
                <button className="btn btn-sm btn-outline-danger" onClick={async () => {
                  if (!(await ask({ title: `Usunąć „${s.name}”?`, message: "Adres przestanie działać.", confirmLabel: "Usuń", danger: true }))) return;
                  if (await send("DELETE", `/api/screens/${s.id}`)) await reloadScreens();
                }}>Usuń</button>
              </div>
            </li>
          ))}
        </ul>
        <div className="card-footer bg-body-tertiary">
          <div className="d-flex flex-wrap gap-2 align-items-end">
            <div className="flex-grow-1" style={{ minWidth: 220 }}>
              <label className="form-label small mb-1" htmlFor="sc-name">Nazwa</label>
              <input id="sc-name" className="form-control form-control-sm" value={name} maxLength={200} placeholder="np. Sala obrad, ekran główny" onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <label className="form-label small mb-1" htmlFor="sc-kind">Rodzaj</label>
              <select id="sc-kind" className="form-select form-select-sm" value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="DISPLAY">ekran sali</option>
                <option value="OVERLAY">nakładka transmisji</option>
              </select>
            </div>
            <button className="btn btn-sm btn-primary" disabled={!name.trim()} onClick={async () => {
              if (await send("POST", "/api/screens", { name: name.trim(), kind })) { setName(""); await reloadScreens(); }
            }}>Dodaj</button>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header"><strong>Plansze</strong></div>
        {slides.length === 0 ? <div className="card-body text-body-secondary">Brak plansz.</div> : (
          <div className="card-body">
            <div className="row g-3">
              {slides.map((sl) => (
                <div key={sl.id} className="col-12 col-sm-6 col-lg-4">
                  <div className="border rounded p-2 d-flex flex-column gap-2 h-100">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={sl.imageUrl} alt={sl.name} style={{ width: "100%", aspectRatio: "16 / 9", objectFit: "contain", background: "#f3f4f6" }} />
                    <input className="form-control form-control-sm" defaultValue={sl.name} maxLength={200} aria-label="Nazwa planszy"
                      onBlur={async (e) => { const v = e.currentTarget.value.trim(); if (v && v !== sl.name && await send("PATCH", `/api/display-slides/${sl.id}`, { name: v })) await reloadSlides(); }} />
                    <button className="btn btn-sm btn-outline-danger align-self-start" onClick={async () => {
                      if (!(await ask({ title: `Usunąć planszę „${sl.name}”?`, confirmLabel: "Usuń", danger: true }))) return;
                      if (await send("DELETE", `/api/display-slides/${sl.id}`)) await reloadSlides();
                    }}>Usuń</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="card-footer bg-body-tertiary">
          <div className="d-flex flex-wrap gap-2 align-items-end">
            <div className="flex-grow-1" style={{ minWidth: 200 }}>
              <label className="form-label small mb-1" htmlFor="sl-name">Nazwa</label>
              <input id="sl-name" className="form-control form-control-sm" value={slideName} maxLength={200} onChange={(e) => setSlideName(e.target.value)} />
            </div>
            <div>
              <label className="form-label small mb-1" htmlFor="sl-file">Obraz (JPG, PNG, WEBP)</label>
              <input id="sl-file" ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="form-control form-control-sm" />
            </div>
            <button className="btn btn-sm btn-primary" disabled={busy || !slideName.trim()} onClick={upload}>Wgraj</button>
          </div>
        </div>
      </div>
    </div>
  );
}
