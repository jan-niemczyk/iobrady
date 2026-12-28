"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ask, notify, notifyFailure } from "@/lib/feedback";
import {
  LIMITS, TEMPLATES, checkPlan, fitSectors, newItemId, sanitizeItems, seatNumbers, templateItems,
  type PlanItem, type SectorKind, type TemplateKey,
} from "@/lib/roomPlan";
import { RoomPlanPreview } from "@/components/operator/RoomPlanPreview";

interface LayoutInfo {
  id: string; name: string; version: number; approved: boolean;
  roomId: string; roomName: string; isDefault: boolean;
  draft: PlanItem[]; approvedItems: PlanItem[] | null;
}

type AddKind = "ROW" | "ARC" | "SEAT" | "DESK" | "ROUND" | "PODIUM";
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const copy = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

async function send(method: string, url: string, body?: unknown) {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) { await notifyFailure(r); return null; }
  return r.json().catch(() => ({}));
}

/**
 * Projektant sali (rozdz. 18.3): rzut z góry, narzędzia, zaznaczenie, cofanie i ponawianie.
 * Obsługa myszą i dotykiem (zdarzenia wskaźnika) oraz klawiaturą (strzałki, Delete, Escape, Enter).
 * Plan nie zawiera osób: rozmieszczenie robi się osobno dla posiedzenia.
 */
export function RoomDesigner({ layout, meetingId }: { layout: LayoutInfo; meetingId: string | null }) {
  const [items, setItems] = useState<PlanItem[]>(layout.draft);
  const [name, setName] = useState(layout.name);
  const [sel, setSel] = useState<string[]>([]);
  const [back, setBack] = useState<PlanItem[][]>([]);
  const [ahead, setAhead] = useState<PlanItem[][]>([]);
  const [snap, setSnap] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [approved, setApproved] = useState(layout.approvedItems);
  const [version, setVersion] = useState(layout.version);
  const [preview, setPreview] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ pid: number; start: { x: number; y: number }; base: PlanItem[]; ids: string[]; moved: boolean } | null>(null);

  const check = useMemo(() => checkPlan(items), [items]);
  const bad = useMemo(() => new Set([...check.collisions, ...check.onTables]), [check]);
  const nums = useMemo(() => seatNumbers(items), [items]);
  const selected = items.filter((i) => sel.includes(i.id));
  const differs = !approved || JSON.stringify(approved) !== JSON.stringify(items);

  const commit = useCallback((next: PlanItem[], before?: PlanItem[]) => {
    setBack((b) => [...b.slice(-59), copy(before ?? items)]);
    setAhead([]);
    setItems(next);
    setDirty(true);
  }, [items]);
  const undo = () => { if (!back.length) return; setAhead((a) => [...a, copy(items)]); setItems(back[back.length - 1]); setBack((b) => b.slice(0, -1)); setSel([]); setDirty(true); };
  const redo = () => { if (!ahead.length) return; setBack((b) => [...b, copy(items)]); setItems(ahead[ahead.length - 1]); setAhead((a) => a.slice(0, -1)); setSel([]); setDirty(true); };

  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); } };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  // ─── przesuwanie ───────────────────────────────────────────
  const moveSel = (base: PlanItem[], ids: string[], dx: number, dy: number) => {
    const s = base.filter((i) => ids.includes(i.id));
    if (!s.length) return base;
    dx = clamp(dx, -LIMITS.x + 20 - Math.min(...s.map((i) => i.x)), LIMITS.x - 20 - Math.max(...s.map((i) => i.x)));
    dy = clamp(dy, -LIMITS.y + 20 - Math.min(...s.map((i) => i.y)), LIMITS.y - 20 - Math.max(...s.map((i) => i.y)));
    return base.map((i) => (ids.includes(i.id) ? { ...i, x: i.x + dx, y: i.y + dy } : i));
  };
  const point = (e: React.PointerEvent) => {
    const svg = svgRef.current!;
    const m = svg.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  };
  const onDown = (e: React.PointerEvent, id: string | null) => {
    if (e.button !== 0) return;
    if (!id) { setSel([]); return; }
    e.stopPropagation();
    if (e.shiftKey) { setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id])); return; }
    const ids = sel.includes(id) ? sel : [id];
    setSel(ids);
    svgRef.current?.setPointerCapture(e.pointerId);
    drag.current = { pid: e.pointerId, start: point(e), base: copy(items), ids, moved: false };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.pid !== e.pointerId) return;
    const p = point(e);
    let dx = p.x - d.start.x, dy = p.y - d.start.y;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    d.moved = true;
    if (snap) {
      const o = d.base.find((i) => i.id === d.ids[0])!;
      dx = Math.round((o.x + dx) / 20) * 20 - o.x;
      dy = Math.round((o.y + dy) / 20) * 20 - o.y;
    }
    setItems(moveSel(d.base, d.ids, dx, dy));
  };
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.pid !== e.pointerId) return;
    drag.current = null;
    if (d.moved) { setBack((b) => [...b.slice(-59), d.base]); setAhead([]); setDirty(true); }
  };
  const onKey = (e: React.KeyboardEvent) => {
    const dir = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key];
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); removeSel(); return; }
    if (e.key === "Escape") { setSel([]); return; }
    if ((e.key === "Enter" || e.key === "[" || e.key === "]") && items.length) {
      e.preventDefault();
      const i = items.findIndex((x) => x.id === sel[0]);
      const n = (i + (e.key === "[" ? -1 : 1) + items.length) % items.length;
      setSel([items[n < 0 ? 0 : n].id]);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
    if (!dir || !sel.length) return;
    e.preventDefault();
    const f = e.shiftKey ? 10 : 1;
    commit(moveSel(items, sel, dir[0] * f, dir[1] * f));
  };

  // ─── operacje na zaznaczeniu ───────────────────────────────
  const removeSel = () => { if (sel.length) { commit(items.filter((i) => !sel.includes(i.id))); setSel([]); } };
  const rotateSel = (deg: number) => {
    if (!selected.length) return;
    const cx = selected.reduce((a, b) => a + b.x, 0) / selected.length, cy = selected.reduce((a, b) => a + b.y, 0) / selected.length;
    const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    const next = items.map((i) => {
      if (!sel.includes(i.id)) return i;
      const x = selected.length === 1 ? i.x : cx + (i.x - cx) * c - (i.y - cy) * s;
      const y = selected.length === 1 ? i.y : cy + (i.x - cx) * s + (i.y - cy) * c;
      return { ...i, x, y, a: ((i.a + deg) % 360 + 360) % 360 };
    });
    if (next.some((i) => Math.abs(i.x) > LIMITS.x || Math.abs(i.y) > LIMITS.y)) { notify.warning("Zaznaczenie wychodzi poza plan", "Przesuń je bliżej środka przed obrotem."); return; }
    commit(next);
  };
  const alignSel = (axis: "x" | "y") => {
    if (selected.length < 2) return;
    const v = selected.reduce((a, b) => a + b[axis], 0) / selected.length;
    commit(items.map((i) => (sel.includes(i.id) ? { ...i, [axis]: v } : i)));
  };
  const duplicateSel = () => {
    if (!selected.length) return;
    const clones = selected.map((i) => ({ ...copy(i), id: newItemId(), label: undefined, x: clamp(i.x + 40, -LIMITS.x, LIMITS.x), y: clamp(i.y + 40, -LIMITS.y, LIMITS.y) }));
    if (items.length + clones.length > LIMITS.maxItems) return;
    commit([...items, ...clones]);
    setSel(clones.map((c) => c.id));
  };
  const setProp = (patch: Partial<PlanItem>) => {
    if (selected.length !== 1) return;
    commit(items.map((i) => (i.id === sel[0] ? { ...i, ...patch } : i)));
  };
  const rotatePlan = () => {
    const next = items.map((i) => ({ ...i, x: -i.y, y: i.x, a: ((i.a + 90) % 360 + 360) % 360 }));
    if (next.some((i) => Math.abs(i.x) > LIMITS.x || Math.abs(i.y) > LIMITS.y)) { notify.warning("Plan nie mieści się po obrocie", "Zmniejsz rozstaw albo przesuń elementy."); return; }
    commit(next);
  };
  const renumber = () => commit(items.map((i) => (i.k === "seat" ? { ...i, label: undefined } : i)));

  // ─── dodawanie ─────────────────────────────────────────────
  const [addKind, setAddKind] = useState<AddKind>("ROW");
  const [qty, setQty] = useState(8);
  const [spacing, setSpacing] = useState(60);
  const [radius, setRadius] = useState(300);
  const [arcDeg, setArcDeg] = useState(120);
  const [dw, setDw] = useState(200);
  const [dh, setDh] = useState(60);
  const add = () => {
    let arr: PlanItem[] = [];
    if (addKind === "ROW" || addKind === "SEAT") {
      const n = addKind === "SEAT" ? 1 : clamp(qty, 1, 60);
      const sp = Math.min(spacing, 1080 / Math.max(1, n - 1));
      arr = Array.from({ length: n }, (_, i) => ({ id: newItemId(), k: "seat" as const, x: (i - (n - 1) / 2) * sp, y: 0, a: 0, w: 0, h: 0 }));
    } else if (addKind === "ARC") {
      const n = clamp(qty, 2, 80), span = (clamp(arcDeg, 10, 360) * Math.PI) / 180, r = clamp(radius, 40, 600);
      const full = arcDeg >= 360;
      arr = Array.from({ length: n }, (_, i) => {
        const t = full ? (i / n) * span - Math.PI / 2 : (i / (n - 1) - 0.5) * span;
        return { id: newItemId(), k: "seat" as const, x: r * Math.sin(t), y: (full ? 0 : r * 0.5) - r * Math.cos(t), a: (t * 180) / Math.PI, w: 0, h: 0 };
      });
    } else if (addKind === "DESK") arr = [{ id: newItemId(), k: "desk", x: 0, y: 0, a: 0, w: clamp(dw, 10, 1200), h: clamp(dh, 6, 720) }];
    else if (addKind === "ROUND") arr = [{ id: newItemId(), k: "oval", x: 0, y: 0, a: 0, w: clamp(dw, 20, 700), h: clamp(dw, 20, 700) }];
    else arr = [{ id: newItemId(), k: "podium", x: 0, y: -LIMITS.y + 60, a: 0, w: 80, h: 40 }];
    // Wolne miejsce: przesuwamy w dół, aż przestanie kolidować z istniejącymi miejscami.
    const seats = items.filter((i) => i.k === "seat");
    if (arr[0].k === "seat") {
      for (let off = -300; off <= 300; off += 35) {
        const fits = arr.every((o) => Math.abs(o.y + off) <= LIMITS.y - 10 && seats.every((v) => Math.hypot(o.x - v.x, o.y + off - v.y) > 33));
        if (fits) { arr = arr.map((o) => ({ ...o, y: o.y + off })); break; }
      }
    }
    arr = arr.map((o) => ({ ...o, x: clamp(o.x, -LIMITS.x, LIMITS.x), y: clamp(o.y, -LIMITS.y, LIMITS.y) }));
    if (items.length + arr.length > LIMITS.maxItems || (arr[0].k === "seat" && check.seatCount + arr.length > LIMITS.maxSeats)) {
      notify.warning("Za dużo elementów", `Plan może mieć do ${LIMITS.maxSeats} miejsc.`); return;
    }
    commit([...items, ...arr]);
    setSel(arr.map((a) => a.id));
    svgRef.current?.focus({ preventScroll: true });
  };

  // ─── szablony i sektory ────────────────────────────────────
  const [tpl, setTpl] = useState<TemplateKey>("hemicycle");
  const [tplTables, setTplTables] = useState(true);
  const loadTemplate = async () => {
    if (items.length && !(await ask({ title: "Zastąpić plan szablonem?", message: "Obecny układ można przywrócić przyciskiem Cofnij.", confirmLabel: "Wczytaj szablon" }))) return;
    commit(templateItems(tpl, tplTables)); setSel([]);
  };
  const [groups, setGroups] = useState<{ groupId: string | null; name: string; count: number }[] | null>(null);
  const [secKind, setSecKind] = useState<SectorKind>("HEMICYCLE");
  const [secRows, setSecRows] = useState(4);
  const [aisle, setAisle] = useState<0 | 1 | 2>(1);
  const [secDesks, setSecDesks] = useState(true);
  const loadGroups = async () => {
    const r = await fetch(`/api/rooms/group-counts${meetingId ? `?meetingId=${meetingId}` : ""}`, { cache: "no-store" });
    if (r.ok) setGroups((await r.json()).groups);
  };
  const moveGroup = (i: number, d: number) => {
    if (!groups) return;
    const j = i + d;
    if (j < 0 || j >= groups.length) return;
    const g = [...groups]; [g[i], g[j]] = [g[j], g[i]]; setGroups(g);
  };
  const generate = async () => {
    if (!groups?.length) return;
    const res = fitSectors(groups.map((g) => g.count), secRows, secKind, aisle, secDesks);
    if (!res) { notify.warning("Układ się nie mieści", "Zmniejsz przejścia albo wybierz rzędy proste."); return; }
    if (res.rows !== secRows && !(await ask({ title: "Inna liczba rzędów", message: `Bez kolizji układ wymaga ${res.rows} rzędów zamiast ${secRows}.`, confirmLabel: "Zastosuj" }))) return;
    commit(res.items); setSecRows(res.rows); setSel([]);
  };

  // ─── zapis ─────────────────────────────────────────────────
  const save = async () => {
    const r = await send("PATCH", `/api/room-layouts/${layout.id}`, { name: name.trim() || layout.name, draftItems: items });
    if (r) { setDirty(false); notify.success("Zapisano szkic"); }
    return !!r;
  };
  const approve = async () => {
    if (check.collisions.length || check.onTables.length || check.duplicateNumbers.length) {
      notify.error("Plan ma błędy", "Popraw miejsca oznaczone na czerwono i powtórzone numery."); return;
    }
    if (check.gaps.length && !(await ask({ title: "Przerwy w numeracji", message: `Brakuje numerów: ${check.gaps.slice(0, 15).join(", ")}${check.gaps.length > 15 ? "..." : ""}. Zatwierdzić mimo to?`, confirmLabel: "Zatwierdź" }))) return;
    if (!(await save())) return;
    const r = await send("POST", `/api/room-layouts/${layout.id}/approve`);
    if (r) { setApproved(copy(items)); setVersion(r.version); notify.success("Zatwierdzono plan", `Wersja ${r.version}. Trwające głosowanie zachowuje poprzedni układ.`); }
  };
  const variant = async () => {
    const r = await send("POST", `/api/rooms/${layout.roomId}/layouts`, { name: `${name.trim() || layout.name} (wariant)`, from: "FILE", items });
    if (r?.layoutId) window.location.href = `/settings/rooms/${r.layoutId}${meetingId ? `?meeting=${meetingId}` : ""}`;
  };
  const download = () => {
    // Tylko geometria i numeracja - bez składu osobowego, głosowań i klubów.
    const data = { name: name.trim() || layout.name, items: items.map(({ id, k, x, y, a, w, h, label, noVote, ring }) => ({ id, k, x, y, a, w, h, label, noVote, ring })) };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `plan-sali-${(name || "uklad").replace(/[^A-Za-z0-9_-]+/g, "-")}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  const fileRef = useRef<HTMLInputElement>(null);
  const loadFile = async (f: File) => {
    try {
      if (f.size > 500_000) throw new Error();
      const v = JSON.parse(await f.text());
      const s = sanitizeItems(v.items);
      if (!s) throw new Error();
      commit(s.map((i) => ({ ...i, sector: undefined }))); setSel([]);
    } catch { notify.error("Nie udało się odczytać pliku", "Wybierz plik układu zapisany w projektancie."); }
  };

  const seatR = check.seatCount > 170 ? 9 : check.seatCount > 90 ? 12 : 15;
  const backHref = meetingId ? `/meetings/${meetingId}/seating` : "/settings/rooms";

  return (
    <div className="container-fluid py-3" style={{ maxWidth: 1600 }}>
      <div className="d-flex flex-wrap align-items-center gap-2 mb-3">
        <a href={backHref} className="small">{meetingId ? "Rozmieszczenie" : "Sale i plany"}</a>
        <span className="text-body-secondary small">/ {layout.roomName}</span>
        <input className="form-control form-control-sm fw-semibold" style={{ maxWidth: 320 }} value={name} maxLength={200} aria-label="Nazwa planu" onChange={(e) => { setName(e.target.value); setDirty(true); }} />
        <span className="small text-body-secondary">{approved ? `zatwierdzona wersja ${version}${differs ? ", szkic zmieniony" : ""}` : "szkic, niezatwierdzony"}</span>
        <div className="ms-auto d-flex flex-wrap gap-1">
          <button className="btn btn-sm" onClick={undo} disabled={!back.length}>Cofnij</button>
          <button className="btn btn-sm" onClick={redo} disabled={!ahead.length}>Ponów</button>
          <button className="btn btn-sm" onClick={() => setPreview(true)} disabled={!check.seatCount}>Podgląd</button>
          <div className="dropdown">
            <button className="btn btn-sm dropdown-toggle" data-bs-toggle="dropdown" aria-expanded="false">Plik</button>
            <ul className="dropdown-menu dropdown-menu-end">
              <li><button className="dropdown-item" onClick={download} disabled={!items.length}>Pobierz układ</button></li>
              <li><button className="dropdown-item" onClick={() => fileRef.current?.click()}>Wczytaj z pliku</button></li>
              <li><button className="dropdown-item" onClick={variant}>Utwórz kolejny wariant</button></li>
            </ul>
          </div>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void loadFile(f); }} />
          <button className="btn btn-sm" onClick={save} disabled={!dirty}>Zapisz szkic</button>
          <button className="btn btn-sm btn-primary" onClick={approve} disabled={!check.seatCount || (!differs && !dirty)}>Zatwierdź</button>
        </div>
      </div>

      <div className="row g-3">
        {/* Narzędzia */}
        <div className="col-12 col-xl-3 d-flex flex-column gap-3">
          <div className="card"><div className="card-body d-flex flex-column gap-2">
            <label className="form-label small mb-0" htmlFor="rd-tpl">Szablon</label>
            <select id="rd-tpl" className="form-select form-select-sm" value={tpl} onChange={(e) => setTpl(e.target.value as TemplateKey)}>
              {TEMPLATES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
            <div className="form-check">
              <input id="rd-tplt" type="checkbox" className="form-check-input" checked={tplTables} onChange={(e) => setTplTables(e.target.checked)} />
              <label htmlFor="rd-tplt" className="form-check-label small">ze stołami</label>
            </div>
            <div className="d-flex gap-1">
              <button className="btn btn-sm" onClick={loadTemplate}>Wczytaj szablon</button>
              <button className="btn btn-sm" disabled={!items.length} onClick={() => { commit([]); setSel([]); }}>Wyczyść</button>
            </div>
          </div></div>

          <div className="card"><div className="card-body d-flex flex-column gap-2">
            <label className="form-label small mb-0" htmlFor="rd-kind">Dodaj do planu</label>
            <select id="rd-kind" className="form-select form-select-sm" value={addKind} onChange={(e) => setAddKind(e.target.value as AddKind)}>
              <option value="ROW">Rząd miejsc</option>
              <option value="ARC">Łuk miejsc</option>
              <option value="SEAT">Pojedyncze miejsce</option>
              <option value="DESK">Stół prostokątny</option>
              <option value="ROUND">Stół okrągły</option>
              <option value="PODIUM">Mównica</option>
            </select>
            {(addKind === "ROW" || addKind === "ARC") && (
              <div className="row g-2">
                <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-qty">Liczba miejsc</label><input id="rd-qty" type="number" className="form-control form-control-sm" min={1} max={80} value={qty} onChange={(e) => setQty(Number(e.target.value))} /></div>
                {addKind === "ROW" && <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-sp">Rozstaw</label><input id="rd-sp" type="number" className="form-control form-control-sm" min={25} max={300} value={spacing} onChange={(e) => setSpacing(Number(e.target.value))} /></div>}
                {addKind === "ARC" && <>
                  <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-r">Promień</label><input id="rd-r" type="number" className="form-control form-control-sm" min={40} max={600} value={radius} onChange={(e) => setRadius(Number(e.target.value))} /></div>
                  <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-deg">Kąt (°)</label><input id="rd-deg" type="number" className="form-control form-control-sm" min={10} max={360} value={arcDeg} onChange={(e) => setArcDeg(Number(e.target.value))} /></div>
                </>}
              </div>
            )}
            {(addKind === "DESK" || addKind === "ROUND") && (
              <div className="row g-2">
                <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-w">{addKind === "ROUND" ? "Średnica" : "Szerokość"}</label><input id="rd-w" type="number" className="form-control form-control-sm" min={10} max={1200} value={dw} onChange={(e) => setDw(Number(e.target.value))} /></div>
                {addKind === "DESK" && <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-h">Głębokość</label><input id="rd-h" type="number" className="form-control form-control-sm" min={6} max={720} value={dh} onChange={(e) => setDh(Number(e.target.value))} /></div>}
              </div>
            )}
            <button className="btn btn-sm align-self-start" onClick={add}>Dodaj element</button>
          </div></div>

          <details className="card" onToggle={(e) => { if ((e.currentTarget as HTMLDetailsElement).open && !groups) void loadGroups(); }}>
            <summary className="card-body py-2 fw-semibold small">Generuj sektory</summary>
            <div className="card-body pt-0 d-flex flex-column gap-2">
              {!groups ? <div className="small text-body-secondary">Wczytywanie...</div> : groups.length === 0 ? <div className="small text-body-secondary">Brak uczestników z przynależnością.</div> : (
                <>
                  <ul className="list-group list-group-flush small">
                    {groups.map((g, i) => (
                      <li key={g.groupId ?? "none"} className="list-group-item px-0 d-flex align-items-center gap-2">
                        <span className="flex-grow-1">{g.name}</span>
                        <span className="fw-semibold" style={{ fontVariantNumeric: "tabular-nums" }}>{g.count}</span>
                        <button className="btn btn-sm py-0 px-1" disabled={i === 0} aria-label={`Przesuń ${g.name} w lewo`} onClick={() => moveGroup(i, -1)}>&larr;</button>
                        <button className="btn btn-sm py-0 px-1" disabled={i === groups.length - 1} aria-label={`Przesuń ${g.name} w prawo`} onClick={() => moveGroup(i, 1)}>&rarr;</button>
                      </li>
                    ))}
                  </ul>
                  <div className="small">Łącznie {groups.reduce((s, g) => s + g.count, 0)} miejsc, od lewej do prawej.</div>
                  <div className="row g-2">
                    <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-sk">Układ</label>
                      <select id="rd-sk" className="form-select form-select-sm" value={secKind} onChange={(e) => setSecKind(e.target.value as SectorKind)}>
                        <option value="HEMICYCLE">Hemicykl</option><option value="FAN">Wachlarz</option><option value="ROWS">Rzędy proste</option>
                      </select></div>
                    <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-sr">Rzędy</label><input id="rd-sr" type="number" className="form-control form-control-sm" min={1} max={18} value={secRows} onChange={(e) => setSecRows(Number(e.target.value))} /></div>
                    <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-sa">Przejścia</label>
                      <select id="rd-sa" className="form-select form-select-sm" value={aisle} onChange={(e) => setAisle(Number(e.target.value) as 0 | 1 | 2)}>
                        <option value={0}>Wąskie</option><option value={1}>Średnie</option><option value={2}>Szerokie</option>
                      </select></div>
                    <div className="col-6 d-flex align-items-end"><div className="form-check"><input id="rd-sd" type="checkbox" className="form-check-input" checked={secDesks} onChange={(e) => setSecDesks(e.target.checked)} /><label htmlFor="rd-sd" className="form-check-label small">Stoły</label></div></div>
                  </div>
                  <button className="btn btn-sm align-self-start" onClick={generate}>Generuj sektory</button>
                </>
              )}
            </div>
          </details>
        </div>

        {/* Rzut sali */}
        <div className="col-12 col-xl-6">
          <div className="card">
            <svg
              ref={svgRef} viewBox="-600 -360 1200 720" tabIndex={0} role="application" aria-label="Rzut sali"
              style={{ width: "100%", display: "block", touchAction: "none", outline: "none", background: "#F7F9FB", cursor: drag.current ? "grabbing" : "default" }}
              onPointerDown={(e) => onDown(e, null)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onKeyDown={onKey}
            >
              <defs><pattern id="rd-grid" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="0" cy="0" r="1.6" fill="#CDD8E4" /></pattern></defs>
              <rect x={-600} y={-360} width={1200} height={720} fill="url(#rd-grid)" />
              {items.filter((i) => i.k !== "seat").map((d) => {
                const active = sel.includes(d.id);
                return (
                  <g key={d.id} transform={`translate(${d.x} ${d.y}) rotate(${d.a})`} onPointerDown={(e) => onDown(e, d.id)} style={{ cursor: "move" }}>
                    {d.k === "oval"
                      ? <ellipse rx={d.w / 2} ry={d.h / 2} fill={d.ring ? "none" : "#E3E9F0"} stroke={active ? "#1B4FB7" : "#ABBACC"} strokeWidth={d.ring ? 6 : active ? 3 : 1.5} />
                      : d.k === "podium"
                        ? <><rect x={-d.w / 2} y={-d.h / 2} width={d.w} height={d.h} rx={6} fill="#F3E9D2" stroke={active ? "#1B4FB7" : "#C9B58A"} strokeWidth={active ? 3 : 1.5} /><text y={5} fontSize={13} textAnchor="middle" fill="#6B5A2E">mównica</text></>
                        : <rect x={-d.w / 2} y={-d.h / 2} width={d.w} height={d.h} rx={5} fill="#E3E9F0" stroke={active ? "#1B4FB7" : "#B4C3D2"} strokeWidth={active ? 3 : 1.5} />}
                  </g>
                );
              })}
              {items.filter((i) => i.k === "seat").map((s) => {
                const active = sel.includes(s.id);
                const fill = bad.has(s.id) ? "#C8102E" : active ? "#1B4FB7" : s.noVote ? "#8A909C" : "#0B2A4A";
                const n = nums.get(s.id) ?? "";
                return (
                  <g key={s.id} transform={`translate(${s.x} ${s.y})`} onPointerDown={(e) => onDown(e, s.id)} style={{ cursor: "move" }} aria-label={`Miejsce ${n}`}>
                    <line x1={0} y1={0} x2={0} y2={seatR + 7} stroke={fill} strokeWidth={2} transform={`rotate(${s.a})`} opacity={0.5} />
                    <circle r={seatR} fill={fill} stroke={active ? "#8DBAFF" : "#fff"} strokeWidth={active ? 4 : 1} />
                    <text y={seatR * 0.31} fontSize={seatR * (n.length > 2 ? 0.73 : 0.91)} fontWeight={600} fill="#fff" textAnchor="middle" pointerEvents="none">{n}</text>
                  </g>
                );
              })}
            </svg>
            <div className="card-footer small d-flex flex-wrap gap-3 align-items-center">
              <span>Miejsca: <strong>{check.seatCount}</strong></span>
              <span>Stoły: <strong>{items.filter((i) => i.k === "desk" || i.k === "oval").length}</strong></span>
              <div className="form-check mb-0 ms-auto">
                <input id="rd-snap" type="checkbox" className="form-check-input" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
                <label htmlFor="rd-snap" className="form-check-label">Przyciągaj do siatki</label>
              </div>
            </div>
          </div>
          <div className="mt-2 small" role="status">
            {check.collisions.length > 0 && <div className="text-danger">Miejsca zbyt blisko siebie: {check.collisions.length}.</div>}
            {check.onTables.length > 0 && <div className="text-danger">Miejsca na stołach: {check.onTables.length}.</div>}
            {check.duplicateNumbers.length > 0 && <div className="text-danger">Powtórzone numery: {check.duplicateNumbers.slice(0, 12).join(", ")}.</div>}
            {check.gaps.length > 0 && <div className="text-warning-emphasis">Przerwy w numeracji: {check.gaps.slice(0, 15).join(", ")}{check.gaps.length > 15 ? "..." : ""}.</div>}
          </div>
        </div>

        {/* Właściwości */}
        <div className="col-12 col-xl-3">
          <div className="card"><div className="card-body d-flex flex-column gap-2">
            <div className="fw-semibold small">
              {selected.length === 0 ? "Brak zaznaczenia" : selected.length === 1 ? (selected[0].k === "seat" ? `Miejsce ${nums.get(selected[0].id)}` : selected[0].k === "podium" ? "Mównica" : "Stół") : `Zaznaczono: ${selected.length}`}
            </div>
            {selected.length === 1 && (
              <div className="row g-2">
                <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-px">X</label><input id="rd-px" type="number" className="form-control form-control-sm" value={Math.round(selected[0].x)} onChange={(e) => setProp({ x: clamp(Number(e.target.value), -LIMITS.x, LIMITS.x) })} /></div>
                <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-py">Y</label><input id="rd-py" type="number" className="form-control form-control-sm" value={Math.round(selected[0].y)} onChange={(e) => setProp({ y: clamp(Number(e.target.value), -LIMITS.y, LIMITS.y) })} /></div>
                {selected[0].k === "seat" ? <>
                  <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-pl">Numer</label><input id="rd-pl" className="form-control form-control-sm" maxLength={8} placeholder={nums.get(selected[0].id)} value={selected[0].label ?? ""} onChange={(e) => setProp({ label: e.target.value.trim() || undefined })} /></div>
                  <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-pa">Kierunek (°)</label><input id="rd-pa" type="number" className="form-control form-control-sm" value={Math.round(selected[0].a)} onChange={(e) => setProp({ a: ((Number(e.target.value) % 360) + 360) % 360 })} /></div>
                  <div className="col-12"><div className="form-check"><input id="rd-nv" type="checkbox" className="form-check-input" checked={!!selected[0].noVote} onChange={(e) => setProp({ noVote: e.target.checked || undefined })} /><label htmlFor="rd-nv" className="form-check-label small">Miejsce bez prawa głosu</label></div></div>
                </> : <>
                  <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-pw">Szerokość</label><input id="rd-pw" type="number" className="form-control form-control-sm" min={6} max={1200} value={Math.round(selected[0].w)} onChange={(e) => setProp({ w: clamp(Number(e.target.value), 6, 1200) })} /></div>
                  <div className="col-6"><label className="form-label small mb-0" htmlFor="rd-ph">Głębokość</label><input id="rd-ph" type="number" className="form-control form-control-sm" min={6} max={720} value={Math.round(selected[0].h)} onChange={(e) => setProp({ h: clamp(Number(e.target.value), 6, 720) })} /></div>
                </>}
              </div>
            )}
            <div className="d-flex flex-wrap gap-1">
              <button className="btn btn-sm" disabled={!selected.length} onClick={() => rotateSel(-15)}>Obróć -15°</button>
              <button className="btn btn-sm" disabled={!selected.length} onClick={() => rotateSel(15)}>Obróć +15°</button>
              <button className="btn btn-sm" disabled={selected.length < 2} onClick={() => alignSel("y")}>Wyrównaj poziomo</button>
              <button className="btn btn-sm" disabled={selected.length < 2} onClick={() => alignSel("x")}>Wyrównaj pionowo</button>
              <button className="btn btn-sm" disabled={!selected.length} onClick={duplicateSel}>Kopiuj</button>
              <button className="btn btn-sm" disabled={!items.length} onClick={() => setSel(items.filter((i) => i.k === "seat").map((i) => i.id))}>Zaznacz miejsca</button>
              <button className="btn btn-sm btn-outline-danger" disabled={!selected.length} onClick={removeSel}>Usuń</button>
            </div>
          </div></div>
          <div className="card mt-3"><div className="card-body d-flex flex-column gap-1">
            <div className="fw-semibold small">Cały plan</div>
            <div className="d-flex flex-wrap gap-1">
              <button className="btn btn-sm" disabled={!items.length} onClick={rotatePlan}>Obróć o 90°</button>
              <button className="btn btn-sm" disabled={!check.seatCount} onClick={renumber}>Numeruj od nowa</button>
              <button className="btn btn-sm" disabled={!items.some((i) => i.k === "desk" || i.k === "oval")} onClick={() => commit(items.filter((i) => i.k !== "desk" && i.k !== "oval"))}>Usuń stoły</button>
            </div>
          </div></div>
        </div>
      </div>

      {preview && (
        <RoomPlanPreview items={items} prefs={{ tiles: "AUTO", scale: 100, dot: 60, numbers: false, tables: true }} onClose={() => setPreview(false)} title="Podgląd z przykładowymi danymi" />
      )}
    </div>
  );
}
