"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ask, notify, notifyFailure } from "@/lib/feedback";
import { PageContainer, PageHeader } from "@/components/operator/ui";
import { autoAssign, seatNumbers, seatsOf, type PlanItem, type SeatAssignments } from "@/lib/roomPlan";

interface Participant { userId: string; name: string; hasVotingRight: boolean; group: { id: string; name: string; shortName: string | null } | null }
interface SeatingData {
  room: { id: string; name: string; defaultLayoutId: string | null } | null;
  roomLayoutId: string | null;
  layout: { id: string; name: string; version: number; items: PlanItem[] } | null;
  assignments: SeatAssignments;
  participants: Participant[];
  voteOpen: boolean;
}
interface RoomRow { id: string; name: string; defaultLayoutId: string | null; layouts: { id: string; name: string; approvedAt: string | null }[] }

type Mode = "BY_GROUP" | "ALPHA" | "LIST" | "FILL";
const NONE = "__none__";

async function send(method: string, url: string, body?: unknown) {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) { await notifyFailure(r); return null; }
  return r.json().catch(() => ({}));
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

/**
 * Rozmieszczenie uczestników posiedzenia (rozdz. 18.4). Przydział miejsc nie wpływa na prawo głosu.
 * Ręcznie: wybierz osobę i wskaż miejsce (albo przeciągnij); dwa kolejne miejsca zamieniają osoby.
 */
export function SeatingClient({ meetingId, meetingLabel }: { meetingId: string; meetingLabel: string }) {
  const [data, setData] = useState<SeatingData | null>(null);
  const [rooms, setRooms] = useState<RoomRow[]>([]);
  const [asg, setAsg] = useState<SeatAssignments>({ seats: {}, locked: [], blocked: [] });
  const [history, setHistory] = useState<SeatAssignments[]>([]);
  const [dirty, setDirty] = useState(false);
  const [pickPerson, setPickPerson] = useState<string | null>(null);
  const [pickSeat, setPickSeat] = useState<string | null>(null);
  const [preview, setPreview] = useState<SeatAssignments | null>(null);
  const [mode, setMode] = useState<Mode>("BY_GROUP");
  const [groupOrder, setGroupOrder] = useState<string[]>([]);
  const [filter, setFilter] = useState("");

  const load = useCallback(async () => {
    const [s, r] = await Promise.all([fetch(`/api/meetings/${meetingId}/seating`, { cache: "no-store" }), fetch("/api/rooms", { cache: "no-store" })]);
    if (s.ok) {
      const d = (await s.json()) as SeatingData;
      setData(d); setAsg(d.assignments); setHistory([]); setDirty(false); setPreview(null);
      const gs: string[] = [];
      for (const p of d.participants) { const g = p.group?.id ?? NONE; if (!gs.includes(g)) gs.push(g); }
      const size = (g: string) => d.participants.filter((p) => (p.group?.id ?? NONE) === g).length;
      setGroupOrder(gs.sort((a, b) => (a === NONE ? 1 : b === NONE ? -1 : size(b) - size(a))));
    }
    if (r.ok) setRooms((await r.json()).rooms);
  }, [meetingId]);
  useEffect(() => { void load(); }, [load]);

  const items = useMemo(() => data?.layout?.items ?? [], [data]);
  const seats = useMemo(() => seatsOf(items), [items]);
  const nums = useMemo(() => seatNumbers(items), [items]);
  const shown = preview ?? asg;
  const personOf = useMemo(() => new Map(Object.entries(shown.seats)), [shown]);
  const seatOfPerson = useMemo(() => new Map(Object.entries(shown.seats).map(([s, u]) => [u, s])), [shown]);
  const byId = useMemo(() => new Map((data?.participants ?? []).map((p) => [p.userId, p])), [data]);

  if (!data) return <PageContainer size="xl"><div className="text-body-secondary">Wczytywanie...</div></PageContainer>;

  const readOnly = data.voteOpen;
  const change = (next: SeatAssignments) => { setHistory((h) => [...h.slice(-59), asg]); setAsg(next); setDirty(true); };
  const assign = (seatId: string, userId: string) => {
    const seats = { ...asg.seats };
    const prevSeat = Object.entries(seats).find(([, u]) => u === userId)?.[0];
    const occupant = seats[seatId];
    if (prevSeat) delete seats[prevSeat];
    if (occupant && prevSeat) seats[prevSeat] = occupant;
    seats[seatId] = userId;
    change({ ...asg, seats, blocked: asg.blocked.filter((b) => b !== seatId) });
  };
  const swap = (a: string, b: string) => {
    const seats = { ...asg.seats };
    const ua = seats[a], ub = seats[b];
    delete seats[a]; delete seats[b];
    if (ua) seats[b] = ua;
    if (ub) seats[a] = ub;
    change({ ...asg, seats });
  };
  const clickSeat = (sid: string) => {
    if (readOnly || preview) return;
    if (pickPerson) { assign(sid, pickPerson); setPickPerson(null); return; }
    if (pickSeat && pickSeat !== sid) { swap(pickSeat, sid); setPickSeat(null); return; }
    setPickSeat(pickSeat === sid ? null : sid);
  };
  const runAuto = () => {
    const people = data.participants.map((p, i) => ({ userId: p.userId, groupId: p.group?.id ?? null, sortKey: p.name, listOrder: i }));
    const next = autoAssign(items, people, asg, mode, groupOrder.map((g) => (g === NONE ? null : g)));
    setPreview(next);
  };
  const diffCount = preview ? new Set([...Object.keys(preview.seats), ...Object.keys(asg.seats)].filter((s) => preview.seats[s] !== asg.seats[s])).size : 0;
  const save = async () => {
    const r = await send("PATCH", `/api/meetings/${meetingId}/seating`, { seatAssignments: asg });
    if (r) { notify.success("Zapisano rozmieszczenie"); setDirty(false); setHistory([]); }
  };
  const setRoom = async (body: Record<string, unknown>) => {
    if (dirty && !(await ask({ title: "Porzucić niezapisane zmiany?", confirmLabel: "Porzuć" }))) return;
    if (await send("PATCH", `/api/meetings/${meetingId}/seating`, body)) await load();
  };

  const unassigned = data.participants.filter((p) => !seatOfPerson.has(p.userId));
  const freeSeats = seats.filter((s) => !personOf.has(s.id) && !shown.blocked.includes(s.id) && !s.noVote).length;
  const lacking = Math.max(0, unassigned.length - freeSeats);
  const room = rooms.find((r) => r.id === data.room?.id);
  const selSeat = pickSeat ? seats.find((s) => s.id === pickSeat) : null;
  const designerHref = data.layout ? `/settings/rooms/${data.layout.id}?meeting=${meetingId}` : null;

  // Granice rzutu.
  const xs = seats.map((s) => s.x), ys = seats.map((s) => s.y);
  const vb = seats.length ? [Math.min(...xs) - 50, Math.min(...ys) - 50, Math.max(...xs) - Math.min(...xs) + 100, Math.max(...ys) - Math.min(...ys) + 100] : [-600, -360, 1200, 720];
  const r = seats.length > 170 ? 11 : seats.length > 90 ? 14 : 18;

  return (
    <PageContainer size="xl">
      <PageHeader kicker={<a href={`/meetings/${meetingId}`}>{meetingLabel}</a>} title="Sala i rozmieszczenie" />

      {readOnly && <div className="alert alert-warning py-2">Trwa głosowanie. Rozmieszczenie można zmienić po jego zamknięciu.</div>}

      <div className="card mb-3"><div className="card-body d-flex flex-wrap gap-2 align-items-end">
        <div>
          <label className="form-label small mb-1" htmlFor="st-room">Sala</label>
          <select id="st-room" className="form-select form-select-sm" value={data.room?.id ?? ""} disabled={readOnly} onChange={(e) => void setRoom({ roomId: e.target.value || null })}>
            <option value="">Bez sali</option>
            {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </div>
        {room && (
          <div>
            <label className="form-label small mb-1" htmlFor="st-layout">Plan</label>
            <select id="st-layout" className="form-select form-select-sm" value={data.roomLayoutId ?? ""} disabled={readOnly} onChange={(e) => void setRoom({ roomLayoutId: e.target.value || null })}>
              <option value="">Domyślny plan sali{room.defaultLayoutId ? ` (${room.layouts.find((l) => l.id === room.defaultLayoutId)?.name ?? ""})` : ""}</option>
              {room.layouts.filter((l) => l.approvedAt).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </div>
        )}
        <div className="ms-auto d-flex gap-1">
          {designerHref && <a className="btn btn-sm" href={designerHref}>Projektant sali</a>}
          <a className="btn btn-sm" href="/settings/rooms">Sale i plany</a>
        </div>
      </div></div>

      {!data.room ? <div className="card"><div className="card-body text-body-secondary">Wybierz salę posiedzenia.</div></div>
        : !data.layout ? <div className="card"><div className="card-body text-body-secondary">Sala nie ma zatwierdzonego planu.</div></div>
        : (
        <div className="row g-3">
          <div className="col-12 col-lg-4 col-xxl-3">
            <div className="card mb-3"><div className="card-body d-flex flex-column gap-2">
              <label className="form-label small mb-0" htmlFor="st-mode">Rozmieść automatycznie</label>
              <select id="st-mode" className="form-select form-select-sm" value={mode} onChange={(e) => setMode(e.target.value as Mode)} disabled={readOnly}>
                <option value="BY_GROUP">Według grup politycznych</option>
                <option value="ALPHA">Alfabetycznie</option>
                <option value="LIST">Według listy uczestników</option>
                <option value="FILL">Uzupełnij pozostałe</option>
              </select>
              {mode === "BY_GROUP" && (
                <ul className="list-group list-group-flush small">
                  {groupOrder.map((g, i) => {
                    const p = data.participants.find((x) => (x.group?.id ?? NONE) === g);
                    const label = g === NONE ? "Niezrzeszeni" : (p?.group?.shortName || p?.group?.name || "");
                    const n = data.participants.filter((x) => (x.group?.id ?? NONE) === g).length;
                    const mv = (d: number) => { const o = [...groupOrder]; const j = i + d; if (j < 0 || j >= o.length) return; [o[i], o[j]] = [o[j], o[i]]; setGroupOrder(o); };
                    return (
                      <li key={g} className="list-group-item px-0 d-flex align-items-center gap-2">
                        <span className="flex-grow-1">{label}</span><span className="fw-semibold">{n}</span>
                        <button className="btn btn-sm py-0 px-1" disabled={i === 0} aria-label={`${label} w lewo`} onClick={() => mv(-1)}>&larr;</button>
                        <button className="btn btn-sm py-0 px-1" disabled={i === groupOrder.length - 1} aria-label={`${label} w prawo`} onClick={() => mv(1)}>&rarr;</button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <button className="btn btn-sm align-self-start" disabled={readOnly || !!preview} onClick={runAuto}>Pokaż propozycję</button>
              <div className="small text-body-secondary">Zablokowane przypisania zostają na miejscu.</div>
            </div></div>

            <div className="card"><div className="card-body d-flex flex-column gap-2">
              <input className="form-control form-control-sm" placeholder="Szukaj osoby" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Szukaj osoby" />
              <ul className="list-group list-group-flush small" style={{ maxHeight: 460, overflowY: "auto" }}>
                {data.participants.filter((p) => p.name.toLowerCase().includes(filter.toLowerCase())).map((p) => {
                  const sid = seatOfPerson.get(p.userId);
                  return (
                    <li key={p.userId} className="list-group-item px-1 py-1">
                      <button
                        type="button" draggable={!readOnly && !preview}
                        onDragStart={(e) => e.dataTransfer.setData("text/plain", p.userId)}
                        className={`btn btn-sm w-100 text-start d-flex align-items-center gap-2${pickPerson === p.userId ? " btn-primary" : ""}`}
                        disabled={readOnly || !!preview}
                        aria-pressed={pickPerson === p.userId}
                        onClick={() => { setPickSeat(null); setPickPerson(pickPerson === p.userId ? null : p.userId); }}
                      >
                        <span className="flex-grow-1 text-truncate">{p.name}{p.group ? <span className="text-body-secondary"> ({p.group.shortName || p.group.name})</span> : null}</span>
                        <span className={sid ? "fw-semibold" : "text-warning-emphasis"}>{sid ? `m. ${nums.get(sid)}` : "bez miejsca"}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div></div>
          </div>

          <div className="col-12 col-lg-8 col-xxl-9">
            {preview && (
              <div className="alert alert-info py-2 d-flex flex-wrap align-items-center gap-2">
                <span>Propozycja rozmieszczenia: zmiany na {diffCount} miejscach.</span>
                <button className="btn btn-sm btn-primary ms-auto" onClick={() => { change(preview); setPreview(null); }}>Zastosuj</button>
                <button className="btn btn-sm" onClick={() => setPreview(null)}>Odrzuć</button>
              </div>
            )}
            <div className="card">
              <svg viewBox={vb.join(" ")} style={{ width: "100%", display: "block", background: "#F7F9FB", maxHeight: "64vh" }} role="group" aria-label="Plan sali z rozmieszczeniem">
                {items.filter((i) => i.k === "desk" || i.k === "oval").map((d) => (
                  <g key={d.id} transform={`translate(${d.x} ${d.y}) rotate(${d.a})`} aria-hidden>
                    {d.k === "oval" ? <ellipse rx={d.w / 2} ry={d.h / 2} fill={d.ring ? "none" : "#EEF0F4"} stroke="#DCE0E7" strokeWidth={d.ring ? 6 : 1.5} />
                      : <rect x={-d.w / 2} y={-d.h / 2} width={d.w} height={d.h} rx={5} fill="#EEF0F4" stroke="#DCE0E7" strokeWidth={1.5} />}
                  </g>
                ))}
                {seats.map((s) => {
                  const uid = personOf.get(s.id);
                  const p = uid ? byId.get(uid) : null;
                  const blocked = shown.blocked.includes(s.id);
                  const locked = shown.locked.includes(s.id);
                  const changed = preview && preview.seats[s.id] !== asg.seats[s.id];
                  const fill = blocked ? "#C9CED6" : s.noVote ? "#EEF0F3" : p ? "#0B2A4A" : "#FFFFFF";
                  const label = `Miejsce ${nums.get(s.id)}: ${p ? p.name : blocked ? "zablokowane" : "wolne"}${locked ? ", przypisanie zablokowane" : ""}`;
                  return (
                    <g key={s.id} transform={`translate(${s.x} ${s.y})`} role="button" tabIndex={0} aria-label={label} style={{ cursor: readOnly ? "default" : "pointer" }}
                      onClick={() => clickSeat(s.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); clickSeat(s.id); } }}
                      onDragOver={(e) => { if (!readOnly && !preview) e.preventDefault(); }}
                      onDrop={(e) => { e.preventDefault(); const u = e.dataTransfer.getData("text/plain"); if (u && byId.has(u)) assign(s.id, u); }}>
                      <title>{label}</title>
                      <circle r={r} fill={fill} stroke={pickSeat === s.id ? "#1B4FB7" : changed ? "#B8860B" : locked ? "#1F7A3A" : "#9AA3B0"} strokeWidth={pickSeat === s.id || changed || locked ? 4 : 1.5} />
                      <text y={r * 0.32} fontSize={r * 0.8} fontWeight={600} textAnchor="middle" fill={p && !blocked ? "#fff" : "#3A3F49"} pointerEvents="none">{p ? initials(p.name) : nums.get(s.id)}</text>
                    </g>
                  );
                })}
              </svg>
              <div className="card-footer small d-flex flex-wrap gap-3 align-items-center">
                <span>Miejsca: <strong>{seats.length}</strong></span>
                <span>Przypisano: <strong>{Object.keys(shown.seats).length}</strong></span>
                <span className={unassigned.length ? "text-warning-emphasis" : ""}>Bez miejsca: <strong>{unassigned.length}</strong></span>
                {lacking > 0 && <span className="text-danger">Brakuje miejsc: <strong>{lacking}</strong></span>}
                <div className="ms-auto d-flex gap-1">
                  <button className="btn btn-sm" disabled={!history.length || !!preview} onClick={() => { setAsg(history[history.length - 1]); setHistory((h) => h.slice(0, -1)); setDirty(true); }}>Cofnij</button>
                  <button className="btn btn-sm btn-primary" disabled={!dirty || readOnly || !!preview} onClick={save}>Zapisz rozmieszczenie</button>
                </div>
              </div>
            </div>
            {selSeat && !preview && (
              <div className="card mt-2"><div className="card-body py-2 d-flex flex-wrap align-items-center gap-2 small">
                <strong>Miejsce {nums.get(selSeat.id)}</strong>
                <span>{asg.seats[selSeat.id] ? byId.get(asg.seats[selSeat.id])?.name : asg.blocked.includes(selSeat.id) ? "zablokowane" : "wolne"}</span>
                <span className="text-body-secondary">Wskaż drugie miejsce, aby zamienić osoby.</span>
                <div className="ms-auto d-flex gap-1">
                  {asg.seats[selSeat.id] && <button className="btn btn-sm" onClick={() => { const seats = { ...asg.seats }; delete seats[selSeat.id]; change({ ...asg, seats, locked: asg.locked.filter((l) => l !== selSeat.id) }); setPickSeat(null); }}>Zwolnij</button>}
                  {asg.seats[selSeat.id] && <button className="btn btn-sm" onClick={() => change({ ...asg, locked: asg.locked.includes(selSeat.id) ? asg.locked.filter((l) => l !== selSeat.id) : [...asg.locked, selSeat.id] })}>{asg.locked.includes(selSeat.id) ? "Odblokuj przypisanie" : "Zablokuj przypisanie"}</button>}
                  {!asg.seats[selSeat.id] && <button className="btn btn-sm" onClick={() => change({ ...asg, blocked: asg.blocked.includes(selSeat.id) ? asg.blocked.filter((l) => l !== selSeat.id) : [...asg.blocked, selSeat.id] })}>{asg.blocked.includes(selSeat.id) ? "Odblokuj miejsce" : "Zablokuj miejsce"}</button>}
                </div>
              </div></div>
            )}
          </div>
        </div>
      )}
    </PageContainer>
  );
}
