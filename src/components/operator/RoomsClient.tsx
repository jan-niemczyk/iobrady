"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ask, notify, notifyFailure } from "@/lib/feedback";
import { TEMPLATES } from "@/lib/roomPlan";

interface LayoutRow { id: string; name: string; version: number; approvedAt: string | null; updatedAt: string }
interface RoomRow { id: string; name: string; defaultLayoutId: string | null; layouts: LayoutRow[] }

async function send(method: string, url: string, body?: unknown) {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) { await notifyFailure(r); return null; }
  return r.json().catch(() => ({}));
}

/** Sale obrad i warianty planów (rozdz. 18.3). */
export function RoomsClient() {
  const [rooms, setRooms] = useState<RoomRow[] | null>(null);
  const [name, setName] = useState("");
  const load = useCallback(async () => {
    const r = await fetch("/api/rooms", { cache: "no-store" });
    if (r.ok) setRooms((await r.json()).rooms);
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (!rooms) return <div className="text-body-secondary">Wczytywanie...</div>;
  return (
    <div className="d-flex flex-column gap-3">
      {rooms.length === 0 && <div className="card"><div className="card-body text-body-secondary">Brak sal.</div></div>}
      {rooms.map((room) => <RoomCard key={room.id} room={room} rooms={rooms} reload={load} />)}
      <div className="card">
        <div className="card-body d-flex gap-2 align-items-end flex-wrap">
          <div className="flex-grow-1" style={{ minWidth: 240 }}>
            <label className="form-label small mb-1" htmlFor="room-name">Nowa sala</label>
            <input id="room-name" className="form-control form-control-sm" value={name} maxLength={200} placeholder="np. Sala obrad Rady" onChange={(e) => setName(e.target.value)} />
          </div>
          <button className="btn btn-sm btn-primary" disabled={!name.trim()} onClick={async () => { if (await send("POST", "/api/rooms", { name: name.trim() })) { setName(""); await load(); } }}>Dodaj salę</button>
        </div>
      </div>
    </div>
  );
}

function RoomCard({ room, rooms, reload }: { room: RoomRow; rooms: RoomRow[]; reload: () => Promise<void> }) {
  const [from, setFrom] = useState("TEMPLATE:hemicycle");
  const [withTables, setWithTables] = useState(true);
  const [layoutName, setLayoutName] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const create = async (body: Record<string, unknown>) => {
    const r = await send("POST", `/api/rooms/${room.id}/layouts`, body);
    if (r?.layoutId) window.location.href = `/settings/rooms/${r.layoutId}`;
  };
  const allLayouts = rooms.flatMap((r) => r.layouts.map((l) => ({ ...l, room: r.name })));
  return (
    <div className="card">
      <div className="card-header d-flex align-items-center gap-2">
        <input className="form-control form-control-sm fw-semibold border-0 bg-transparent px-0" style={{ maxWidth: 420 }} defaultValue={room.name} aria-label="Nazwa sali"
          onBlur={async (e) => { const v = e.currentTarget.value.trim(); if (v && v !== room.name) { await send("PATCH", `/api/rooms/${room.id}`, { name: v }); await reload(); } }} />
        <button className="btn btn-sm btn-outline-danger ms-auto" onClick={async () => {
          if (!(await ask({ title: `Usunąć salę „${room.name}”?`, message: "Usunięte zostaną wszystkie plany tej sali. Głosowania zachowują swoje migawki.", confirmLabel: "Usuń", danger: true }))) return;
          if (await send("DELETE", `/api/rooms/${room.id}`)) await reload();
        }}>Usuń salę</button>
      </div>
      <ul className="list-group list-group-flush">
        {room.layouts.length === 0 && <li className="list-group-item text-body-secondary">Brak planów.</li>}
        {room.layouts.map((l) => (
          <li key={l.id} className="list-group-item d-flex flex-wrap align-items-center gap-2">
            <a href={`/settings/rooms/${l.id}`} className="fw-semibold">{l.name}</a>
            {room.defaultLayoutId === l.id && <span className="badge text-bg-primary">domyślny</span>}
            <span className="small text-body-secondary">{l.approvedAt ? `wersja ${l.version}` : "szkic, niezatwierdzony"}</span>
            <div className="ms-auto d-flex gap-1">
              {room.defaultLayoutId !== l.id && l.approvedAt && (
                <button className="btn btn-sm" onClick={async () => { if (await send("PATCH", `/api/rooms/${room.id}`, { defaultLayoutId: l.id })) await reload(); }}>Ustaw jako domyślny</button>
              )}
              <a className="btn btn-sm" href={`/settings/rooms/${l.id}`}>Projektant</a>
              <button className="btn btn-sm btn-outline-danger" onClick={async () => {
                if (!(await ask({ title: `Usunąć plan „${l.name}”?`, confirmLabel: "Usuń", danger: true }))) return;
                if (await send("DELETE", `/api/room-layouts/${l.id}`)) await reload();
              }}>Usuń</button>
            </div>
          </li>
        ))}
      </ul>
      <div className="card-footer bg-body-tertiary">
        <div className="d-flex flex-wrap gap-2 align-items-end">
          <div style={{ minWidth: 200 }} className="flex-grow-1">
            <label className="form-label small mb-1" htmlFor={`ln-${room.id}`}>Nazwa planu</label>
            <input id={`ln-${room.id}`} className="form-control form-control-sm" value={layoutName} maxLength={200} onChange={(e) => setLayoutName(e.target.value)} />
          </div>
          <div>
            <label className="form-label small mb-1" htmlFor={`lf-${room.id}`}>Punkt wyjścia</label>
            <select id={`lf-${room.id}`} className="form-select form-select-sm" value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="EMPTY">Pusty plan</option>
              <optgroup label="Szablon">
                {TEMPLATES.map((t) => <option key={t.key} value={`TEMPLATE:${t.key}`}>{t.label}</option>)}
              </optgroup>
              {allLayouts.length > 0 && (
                <optgroup label="Kopia zapisanego układu">
                  {allLayouts.map((l) => <option key={l.id} value={`COPY:${l.id}`}>{l.room}: {l.name}</option>)}
                </optgroup>
              )}
            </select>
          </div>
          {from.startsWith("TEMPLATE:") && (
            <div className="form-check mb-1">
              <input id={`lt-${room.id}`} type="checkbox" className="form-check-input" checked={withTables} onChange={(e) => setWithTables(e.target.checked)} />
              <label htmlFor={`lt-${room.id}`} className="form-check-label small">ze stołami</label>
            </div>
          )}
          <button className="btn btn-sm btn-primary" disabled={!layoutName.trim()} onClick={() => {
            const [kind, ref] = from.split(":");
            void create({ name: layoutName.trim(), from: kind, template: kind === "TEMPLATE" ? ref : undefined, copyOf: kind === "COPY" ? ref : undefined, withTables });
          }}>Utwórz plan</button>
          <button className="btn btn-sm" disabled={!layoutName.trim()} onClick={() => fileRef.current?.click()}>Wczytaj z pliku</button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={async (e) => {
            const f = e.target.files?.[0]; e.target.value = "";
            if (!f) return;
            if (f.size > 500_000) { notify.error("Plik jest za duży", "Maksymalnie 500 kB."); return; }
            try {
              const v = JSON.parse(await f.text());
              await create({ name: layoutName.trim(), from: "FILE", items: v.items });
            } catch { notify.error("Nie udało się odczytać pliku", "Wybierz plik układu zapisany w projektancie."); }
          }} />
        </div>
      </div>
    </div>
  );
}
