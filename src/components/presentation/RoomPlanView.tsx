"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SEAT_STATE_COLOR, SEAT_STATE_LABEL, type SeatState } from "@/lib/roomPlan";

/**
 * Plan sali na ekranie prezentacji (rozdz. 18.5-18.6) - wariant tablicy imiennej.
 * Nagłówek: „TRWA GŁOSOWANIE” z pulsującą kropką albo „GŁOSOWANIE NR 12”, pod nim tytuł.
 * Kafelki po lewej (16:9, układy zbliżone do kwadratu) albo nad planem (4:3 przy szerokiej sali).
 * Stan miejsca rozróżnia wyłącznie kolor koła; koła mają jedną średnicę przez całe głosowanie.
 */

const C = { ink: "#0F1115", ink2: "#3A3F49", ink3: "#7A8092", accent: "#1B4FB7", yes: "#1F7A3A", no: "#C8102E", abstain: "#B8860B", rule: "rgba(15,17,21,0.10)", pillNo: "rgba(200,16,46,0.10)" };
const FONT = `var(--pres-font, 'Outfit', system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif)`;

export interface PlanSeat { x: number; y: number; n: string; st: SeatState }
export interface PlanDesk { k: string; x: number; y: number; w: number; h: number; a: number; ring?: boolean }
export interface PlanTile { label: string; value: number; color: string }

function antiOrphan(text: string): string {
  return text.replace(/(^|\s)(a|i|o|u|w|z|A|I|O|U|W|Z|do|na|we|po|za|ze|od|by|aż|iż|że|to|nr|im|tj|m|pkt|Pkt)\s/g, "$1$2\u00A0");
}

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 1600, h: 900 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth || 1600, h: el.clientHeight || 900 }));
    ro.observe(el);
    setSize({ w: el.clientWidth || 1600, h: el.clientHeight || 900 });
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

function luminanceDark(hex: string): boolean {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.35;
}

export function RoomPlanView({
  live, number, title, scopeLabel, tiles, seats, desks, showPlan,
  tilesMode = "AUTO", scale = 100, dot = 60, numbers = false, tables = true,
}: {
  live: boolean;
  number: number | null;
  title: string;
  scopeLabel?: string | null;
  tiles: PlanTile[];
  seats: PlanSeat[];
  desks: PlanDesk[];
  /** false - plan ukryty (licznik oddanych głosów wyłączony): bez rezerwowania miejsca. */
  showPlan: boolean;
  tilesMode?: string;
  scale?: number;
  dot?: number;
  numbers?: boolean;
  tables?: boolean;
}) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const u = w / 1600;
  const titleRef = useRef<HTMLDivElement>(null);
  // Tytuł 42 px (przy szerokości 1600), do trzech wierszy; dopiero dłuższy stopniowo zmniejszamy.
  const [titlePx, setTitlePx] = useState(42);
  useEffect(() => { setTitlePx(42); }, [title, w]);
  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    const lh = titlePx * u * 1.15;
    if (el.scrollHeight > lh * 3 + 2 && titlePx > 28) setTitlePx(titlePx - 2);
  }, [titlePx, u, title]);

  // Granice planu w jednostkach planu.
  const many = seats.length > 150;
  const drawDesks = tables && !many;
  const showNumbers = numbers && !many;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const s of seats) { minX = Math.min(minX, s.x - 42); maxX = Math.max(maxX, s.x + 42); minY = Math.min(minY, s.y - 42); maxY = Math.max(maxY, s.y + 42); }
  if (drawDesks) for (const d of desks) {
    const a = (d.a * Math.PI) / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
    const rx = (d.w * c + d.h * s) / 2 + 4, ry = (d.h * c + d.w * s) / 2 + 4;
    minX = Math.min(minX, d.x - rx); maxX = Math.max(maxX, d.x + rx); minY = Math.min(minY, d.y - ry); maxY = Math.max(maxY, d.y + ry);
  }
  if (!seats.length) { minX = -100; maxX = 100; minY = -100; maxY = 100; }
  const planW = maxX - minX, planH = maxY - minY;
  const squareish = planW / planH < 1.3;
  const side = showPlan && (tilesMode === "LEFT" || (tilesMode === "AUTO" && (w / Math.max(1, h) >= 1.5 || squareish)));

  const gap = 14 * u;
  const tileFs = 25 * u;
  const tileNum = (side ? 70 : 54) * u;
  const twoRows = !side && (tiles.length === 5 || (tiles.length === 4 && w / Math.max(1, h) < 1.5));
  const rows: PlanTile[][] = side ? tiles.map((t) => [t]) : twoRows ? [tiles.slice(0, 2), tiles.slice(2)] : [tiles];

  const tileBox = (t: PlanTile, key: string) => (
    <div key={key} style={{
      flex: 1, minWidth: 0, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 * u,
      border: `${Math.max(1, 1.7 * u)}px solid ${C.rule}`, borderRadius: 12 * u, background: "#fff",
      padding: `${(side ? 18 : 12) * u}px ${24 * u}px`,
    }}>
      <span style={{ fontSize: tileFs, fontWeight: 600, letterSpacing: "0.085em", textTransform: "uppercase", color: C.ink3, whiteSpace: "nowrap" }}>{t.label}</span>
      <span style={{ fontSize: tileNum, fontWeight: 600, color: t.color, fontVariantNumeric: "tabular-nums", lineHeight: 1 }}>{t.value}</span>
    </div>
  );

  const tilesEl = (
    <div style={{ display: "flex", flexDirection: "column", gap, justifyContent: side ? "center" : "flex-start", width: side ? "33%" : "100%", flexShrink: 0 }}>
      {rows.map((r, i) => <div key={i} style={{ display: "flex", gap, flex: side ? "0 1 auto" : undefined, maxWidth: !showPlan && tiles.length <= 3 ? 1100 * u : undefined }}>{r.map((t, j) => tileBox(t, `${i}-${j}`))}</div>)}
    </div>
  );

  // Pole planu: mierzone, żeby średnica kół była w pikselach ekranu niezależnie od skali planu.
  const [boxRef, box] = useSize<HTMLDivElement>();
  const fit = Math.min(box.w / planW, box.h / planH) || 1;
  const k = Math.max(0.4, Math.min(1, scale / 100));
  let minDist = Infinity;
  for (let i = 0; i < seats.length; i++) for (let j = 0; j < i; j++) minDist = Math.min(minDist, Math.hypot(seats[i].x - seats[j].x, seats[i].y - seats[j].y));
  if (!Number.isFinite(minDist)) minDist = 60;
  // Promień w jednostkach planu: wybrana średnica w pikselach, ograniczona odstępami między miejscami.
  const rPx = (29 * u * dot) / 100;
  const r = Math.min(minDist * 0.405, (drawDesks ? 26 : 35), rPx / (fit * k));
  const vbW = planW / k, vbH = planH / k;
  const vbX = minX - (vbW - planW) / 2, vbY = minY - (vbH - planH) / 2;

  return (
    <div ref={ref} style={{ fontFamily: FONT, display: "flex", flexDirection: "column", width: "100%", height: "100%", minHeight: 0, background: "#fff", color: C.ink }}>
      <div style={{ flexShrink: 0, marginBottom: 18 * u }}>
        <div style={{ marginBottom: 10 * u }}>
          {live ? (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10 * u, padding: `${5 * u}px ${14 * u}px`, borderRadius: 999, background: C.pillNo, color: C.no, fontSize: 18 * u, fontWeight: 600, letterSpacing: "0.15em", textTransform: "uppercase" }}>
              <span className="pulse-dot" aria-hidden style={{ width: 10 * u, height: 10 * u, borderRadius: "50%", background: C.no, display: "inline-block", animation: "rpPulse 1.4s ease-in-out infinite" }} />
              Trwa głosowanie
            </span>
          ) : (
            <span style={{ fontSize: 24 * u, fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase", color: C.ink3 }}>
              {number != null ? `Głosowanie nr ${number}` : "Głosowanie"}
            </span>
          )}
        </div>
        {scopeLabel && <div style={{ fontSize: 24 * u, fontWeight: 700, marginBottom: 4 * u }}>{scopeLabel}</div>}
        <div ref={titleRef} style={{ fontSize: titlePx * u, fontWeight: 600, lineHeight: 1.15, textAlign: "left", overflowWrap: "break-word" }}>{antiOrphan(title)}</div>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: side ? "row" : "column", gap: (side ? 48 : 22) * u }}>
        {tilesEl}
        {/* Pole zawsze w drzewie (pomiar), ale przy ukrytym planie nie zajmuje miejsca i nie ma treści. */}
        <div ref={boxRef} style={{ flex: 1, minWidth: 0, minHeight: 0, position: "relative", display: showPlan ? "block" : "none" }}>
          {showPlan && (
            <svg viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`} preserveAspectRatio="xMidYMid meet" style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} role="group" aria-label="Plan sali">
              {drawDesks && desks.map((d, i) => (
                <g key={`d${i}`} transform={`translate(${d.x} ${d.y}) rotate(${d.a})`} aria-hidden>
                  {d.k === "oval"
                    ? <ellipse rx={d.w / 2} ry={d.h / 2} fill={d.ring ? "none" : "#F1F3F6"} stroke="#DCE0E7" strokeWidth={d.ring ? 9 : 2} />
                    : <rect x={-d.w / 2} y={-d.h / 2} width={d.w} height={d.h} rx={Math.min(7, d.h / 2)} fill="#EEF0F4" stroke="#DCE0E7" strokeWidth={1.8} />}
                </g>
              ))}
              {seats.map((s, i) => {
                const fill = SEAT_STATE_COLOR[s.st];
                return (
                  <g key={i} transform={`translate(${s.x} ${s.y})`} role="img" aria-label={`Miejsce ${s.n}: ${SEAT_STATE_LABEL[s.st]}`}>
                    <circle r={r} fill={fill} stroke="#D5D9E0" strokeWidth={Math.max(0.8, r * 0.06)} />
                    {showNumbers && (
                      <text y={r * 0.32} fontSize={r * (s.n.length > 2 ? 0.72 : 0.86)} fontWeight={600} textAnchor="middle" fill={luminanceDark(fill) ? "#fff" : C.ink} aria-hidden>{s.n}</text>
                    )}
                  </g>
                );
              })}
            </svg>
          )}
        </div>
      </div>
      <style>{`@keyframes rpPulse{0%,100%{opacity:1}50%{opacity:.35}}`}</style>
    </div>
  );
}

/** Kafelki planu wg stanu głosowania (rozdz. 18.6): przy widocznych wynikach cztery liczniki i próg. */
export function planTiles(opts: {
  results: boolean; eligible: number; present: number; cast: number;
  yes: number; no: number; abstain: number; majLabel: string | null; majValue: number | null; showCast: boolean;
}): PlanTile[] {
  if (!opts.results) {
    return [
      { label: "Uprawnionych", value: opts.eligible, color: C.ink },
      { label: "Obecnych", value: opts.present, color: C.yes },
      ...(opts.showCast ? [{ label: "Oddało głos", value: opts.cast, color: C.accent }] : []),
    ];
  }
  return [
    { label: "Głosowało", value: opts.cast, color: C.accent },
    ...(opts.majLabel && opts.majValue != null ? [{ label: opts.majLabel, value: opts.majValue, color: C.ink2 }] : []),
    { label: "Za", value: opts.yes, color: C.yes },
    { label: "Przeciw", value: opts.no, color: C.no },
    { label: "Wstrzymało się", value: opts.abstain, color: C.abstain },
  ];
}
