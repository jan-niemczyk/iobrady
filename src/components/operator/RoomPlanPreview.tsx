"use client";

import { useMemo, useState } from "react";
import { Modal } from "@/components/operator/Modal";
import { RoomPlanView, planTiles, type PlanSeat } from "@/components/presentation/RoomPlanView";
import { seatNumbers, seatsOf, type PlanItem, type SeatState } from "@/lib/roomPlan";

export interface PlanPrefs { tiles: string; scale: number; dot: number; numbers: boolean; tables: boolean }

/**
 * Podgląd planu sali z przykładowymi danymi (rozdz. 18.2-18.3). Prywatny: niczego nie zmienia
 * na ekranie sali ani w głosowaniu. Pozwala sprawdzić układ w docelowych proporcjach 16:9 i 4:3.
 */
export function RoomPlanPreview({ items, prefs, onPrefs, onClose, title = "Podgląd planu sali" }: {
  items: PlanItem[];
  prefs: PlanPrefs;
  onPrefs?: (p: PlanPrefs) => void;
  onClose: () => void;
  title?: string;
}) {
  const [p, setP] = useState(prefs);
  const [aspect, setAspect] = useState<"16:9" | "4:3">("16:9");
  const [phase, setPhase] = useState<"CHOICES" | "PARTICIPATION" | "HIDDEN" | "RESULT">("CHOICES");
  const update = (patch: Partial<PlanPrefs>) => { const n = { ...p, ...patch }; setP(n); onPrefs?.(n); };

  const sample = useMemo(() => {
    const seats = seatsOf(items);
    const nums = seatNumbers(items);
    const n = seats.length;
    const excluded = Math.round(n * 0.04), absent = Math.round(n * 0.06);
    const eligible = n - excluded, present = eligible - absent;
    const cast = phase === "RESULT" ? Math.round(present * 0.95) : Math.floor(present * 0.85);
    const rank = seats.map((_, i) => (i * 17 + 7) % Math.max(1, n));
    const states: SeatState[] = seats.map((s, i) => {
      if (s.noVote) return "OUTSIDE";
      const j = rank[i];
      if (j >= n - excluded) return "EXCLUDED";
      if (j >= present) return "ABSENT";
      if (j >= cast) return "NOT_CAST";
      if (phase === "PARTICIPATION") return "CAST";
      const k = (j * 19 + 3) % 43;
      return k < 27 ? "YES" : k < 37 ? "NO" : "ABSTAIN";
    });
    const planSeats: PlanSeat[] = seats.map((s, i) => ({ x: s.x, y: s.y, n: nums.get(s.id) ?? "", st: states[i] }));
    const c = (st: SeatState) => states.filter((x) => x === st).length;
    return { planSeats, eligible, present, cast, yes: c("YES"), no: c("NO"), abstain: c("ABSTAIN") };
  }, [items, phase]);

  const tiles = planTiles({
    results: phase === "CHOICES" || phase === "RESULT",
    eligible: sample.eligible, present: sample.present, cast: sample.cast,
    yes: sample.yes, no: sample.no, abstain: sample.abstain,
    majLabel: "W. bezwzględna", majValue: Math.floor(sample.eligible / 2) + 1,
    showCast: phase !== "HIDDEN",
  });
  const desks = items.filter((i) => i.k === "desk" || i.k === "oval").map((d) => ({ k: d.k, x: d.x, y: d.y, w: d.w, h: d.h, a: d.a, ring: d.ring }));

  return (
    <Modal title={title} onClose={onClose} size="xl">
      <div className="d-flex flex-wrap gap-3 align-items-end mb-3 small">
        <div>
          <label className="form-label mb-1" htmlFor="pv-phase">Stan</label>
          <select id="pv-phase" className="form-select form-select-sm" value={phase} onChange={(e) => setPhase(e.target.value as typeof phase)}>
            <option value="CHOICES">W trakcie, odpowiedzi widoczne</option>
            <option value="PARTICIPATION">W trakcie, tylko oddanie głosu</option>
            <option value="HIDDEN">W trakcie, licznik wyłączony</option>
            <option value="RESULT">Wynik po zamknięciu</option>
          </select>
        </div>
        <div>
          <label className="form-label mb-1" htmlFor="pv-aspect">Ekran</label>
          <select id="pv-aspect" className="form-select form-select-sm" value={aspect} onChange={(e) => setAspect(e.target.value as typeof aspect)}>
            <option value="16:9">16:9</option>
            <option value="4:3">4:3</option>
          </select>
        </div>
        <div>
          <label className="form-label mb-1" htmlFor="pv-tiles">Liczniki</label>
          <select id="pv-tiles" className="form-select form-select-sm" value={p.tiles} onChange={(e) => update({ tiles: e.target.value })}>
            <option value="AUTO">Automatycznie</option>
            <option value="LEFT">Po lewej</option>
            <option value="TOP">Nad planem</option>
          </select>
        </div>
        <div style={{ width: 150 }}>
          <label className="form-label mb-1" htmlFor="pv-scale">Rozmiar planu {p.scale}%</label>
          <input id="pv-scale" type="range" className="form-range" min={40} max={100} step={5} value={p.scale} onChange={(e) => update({ scale: Number(e.target.value) })} />
        </div>
        <div style={{ width: 150 }}>
          <label className="form-label mb-1" htmlFor="pv-dot">Średnica kół {p.dot}%</label>
          <input id="pv-dot" type="range" className="form-range" min={20} max={100} step={5} value={p.dot} onChange={(e) => update({ dot: Number(e.target.value) })} />
        </div>
        <div className="form-check mb-1">
          <input id="pv-num" type="checkbox" className="form-check-input" checked={p.numbers} onChange={(e) => update({ numbers: e.target.checked })} />
          <label htmlFor="pv-num" className="form-check-label">Numery miejsc</label>
        </div>
        <div className="form-check mb-1">
          <input id="pv-tab" type="checkbox" className="form-check-input" checked={p.tables} onChange={(e) => update({ tables: e.target.checked })} />
          <label htmlFor="pv-tab" className="form-check-label">Stoły</label>
        </div>
      </div>
      <div style={{ width: "100%", aspectRatio: aspect === "16:9" ? "16 / 9" : "4 / 3", maxHeight: "68vh", margin: "0 auto", border: "1px solid #dee2e6", background: "#fff", padding: "1.5% 3%", overflow: "hidden" }}>
        <RoomPlanView
          live={phase !== "RESULT"} number={12} title="Przyjęcie protokołu z poprzedniej sesji Rady"
          tiles={tiles} seats={phase === "HIDDEN" ? [] : sample.planSeats} desks={desks} showPlan={phase !== "HIDDEN"}
          tilesMode={p.tiles} scale={p.scale} dot={p.dot} numbers={p.numbers} tables={p.tables}
        />
      </div>
    </Modal>
  );
}
