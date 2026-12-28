"use client";

import { useState } from "react";
import { ask, notify, notifyFailure } from "@/lib/feedback";

export interface ProfileRow {
  id: string; name: string; description: string | null;
  firstSec: number | null; secondSec: number | null; nextSec: number | null; adVocemSec: number | null; adVocemShared: boolean;
  maxRegular: number | null; maxAdVocem: number | null; personTotalSec: number | null; discussionBudgetSec: number | null; clubBudgetSec: number | null;
  enforcement: string; guestsCounted: boolean; active: boolean;
}
type Unit = { id: string; name: string; discussionProfileId: string | null };

const SEC_FIELDS = [
  ["firstSec", "Pierwsza wypowiedź"], ["secondSec", "Druga wypowiedź"], ["nextSec", "Kolejne wypowiedzi"], ["adVocemSec", "Ad vocem"],
  ["personTotalSec", "Łączny czas osoby"], ["discussionBudgetSec", "Czas całej dyskusji"], ["clubBudgetSec", "Czas klubu w dyskusji"],
] as const;
const COUNT_FIELDS = [["maxRegular", "Zgłoszeń osoby"], ["maxAdVocem", "Ad vocem osoby"]] as const;

/** "m:ss" albo minuty -> sekundy; puste - bez limitu. */
function parseTime(v: string): number | null | undefined {
  const t = v.trim();
  if (!t) return null;
  const m = /^(\d{1,4})(?::(\d{1,2}))?$/.exec(t);
  if (!m) return undefined;
  return Number(m[1]) * 60 + (m[2] ? Number(m[2]) : 0);
}
const showTime = (s: number | null) => (s == null ? "" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);

const EMPTY: Omit<ProfileRow, "id"> = { name: "", description: null, firstSec: null, secondSec: null, nextSec: null, adVocemSec: null, adVocemShared: false, maxRegular: null, maxAdVocem: null, personTotalSec: null, discussionBudgetSec: null, clubBudgetSec: null, enforcement: "WARN", guestsCounted: false, active: true };

export function DiscussionProfilesClient({ initial, units }: { initial: ProfileRow[]; units: Unit[] }) {
  const [profiles, setProfiles] = useState(initial);
  const [unitMap, setUnitMap] = useState(() => new Map(units.map((u) => [u.id, u.discussionProfileId])));
  const [editing, setEditing] = useState<string | "new" | null>(null);

  async function reload() {
    const r = await fetch("/api/discussion-profiles", { cache: "no-store" });
    if (r.ok) setProfiles((await r.json()).profiles);
  }
  async function setUnit(unitId: string, profileId: string) {
    const r = await fetch(`/api/org-units/${unitId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ discussionProfileId: profileId || null }) });
    if (!r.ok) { await notifyFailure(r); return; }
    setUnitMap((m) => new Map(m).set(unitId, profileId || null));
    notify.success("Zapisano profil grupy");
  }

  return (
    <>
      <div className="card mb-3">
        <div className="card-header d-flex align-items-center">
          <strong className="me-auto">Profile</strong>
          <button className="btn btn-sm btn-primary" onClick={() => setEditing("new")}>Nowy profil</button>
        </div>
        {profiles.length === 0 && editing !== "new" && <div className="card-body text-body-secondary">Brak profili.</div>}
        <ul className="list-group list-group-flush">
          {editing === "new" && <li className="list-group-item"><ProfileForm value={{ id: "", ...EMPTY }} onCancel={() => setEditing(null)} onSaved={async () => { setEditing(null); await reload(); }} /></li>}
          {profiles.map((p) => (
            <li key={p.id} className="list-group-item">
              {editing === p.id ? (
                <ProfileForm value={p} onCancel={() => setEditing(null)} onSaved={async () => { setEditing(null); await reload(); }} />
              ) : (
                <div className="d-flex flex-wrap align-items-baseline gap-2">
                  <strong>{p.name}</strong>
                  {!p.active && <span className="badge text-bg-light border">nieaktywny</span>}
                  <span className="badge text-bg-light border">{p.enforcement === "BLOCK" ? "blokowanie" : "ostrzeganie"}</span>
                  <span className="small text-body-secondary flex-grow-1">{summary(p)}</span>
                  <button className="btn btn-sm" onClick={() => setEditing(p.id)}>Edytuj</button>
                  <button className="btn btn-sm btn-outline-danger" onClick={async () => {
                    if (!(await ask({ title: `Usunąć profil „${p.name}”?`, message: "Grupy, posiedzenia i punkty z tym profilem wrócą do profilu wyższego poziomu.", confirmLabel: "Usuń", danger: true }))) return;
                    const r = await fetch(`/api/discussion-profiles/${p.id}`, { method: "DELETE" });
                    if (!r.ok) { await notifyFailure(r); return; }
                    await reload();
                  }}>Usuń</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>

      {profiles.length > 0 && units.length > 0 && (
        <div className="card">
          <div className="card-header"><strong>Profil grupy</strong></div>
          <ul className="list-group list-group-flush">
            {units.map((u) => (
              <li key={u.id} className="list-group-item d-flex align-items-center gap-2">
                <span className="flex-grow-1">{u.name}</span>
                <select className="form-select form-select-sm w-auto" aria-label={`Profil dyskusji: ${u.name}`} value={unitMap.get(u.id) ?? ""} onChange={(e) => void setUnit(u.id, e.target.value)}>
                  <option value="">Bez profilu</option>
                  {profiles.filter((p) => p.active || p.id === unitMap.get(u.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function summary(p: ProfileRow): string {
  const parts: string[] = [];
  if (p.firstSec != null) parts.push(`wypowiedź ${showTime(p.firstSec)}${p.secondSec != null ? ` / ${showTime(p.secondSec)}` : ""}${p.nextSec != null ? ` / ${showTime(p.nextSec)}` : ""}`);
  if (p.adVocemSec != null) parts.push(`ad vocem ${showTime(p.adVocemSec)}${p.adVocemShared ? " (wspólny limit)" : ""}`);
  if (p.maxRegular != null) parts.push(`zgłoszeń: ${p.maxRegular}`);
  if (p.maxAdVocem != null) parts.push(`ad vocem: ${p.maxAdVocem}`);
  if (p.personTotalSec != null) parts.push(`osoba łącznie ${showTime(p.personTotalSec)}`);
  if (p.discussionBudgetSec != null) parts.push(`dyskusja ${showTime(p.discussionBudgetSec)}`);
  if (p.clubBudgetSec != null) parts.push(`klub ${showTime(p.clubBudgetSec)}`);
  return parts.join("; ") || "bez limitów";
}

function ProfileForm({ value, onCancel, onSaved }: { value: ProfileRow; onCancel: () => void; onSaved: () => void | Promise<void> }) {
  const [v, setV] = useState(value);
  const [times, setTimes] = useState<Record<string, string>>(() => Object.fromEntries(SEC_FIELDS.map(([k]) => [k, showTime(value[k])])));
  const [busy, setBusy] = useState(false);
  async function save() {
    const body: Record<string, unknown> = { name: v.name, description: v.description || null, adVocemShared: v.adVocemShared, maxRegular: v.maxRegular, maxAdVocem: v.maxAdVocem, enforcement: v.enforcement, guestsCounted: v.guestsCounted, active: v.active };
    for (const [k, label] of SEC_FIELDS) {
      const t = parseTime(times[k] ?? "");
      if (t === undefined) { notify.error("Nieprawidłowy czas", `${label}: wpisz minuty albo m:ss.`); return; }
      body[k] = t;
    }
    setBusy(true);
    const r = await fetch(value.id ? `/api/discussion-profiles/${value.id}` : "/api/discussion-profiles", { method: value.id ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setBusy(false);
    if (!r.ok) { await notifyFailure(r); return; }
    notify.success("Zapisano profil");
    await onSaved();
  }
  const num = (x: string) => (x.trim() === "" ? null : Math.max(0, Math.floor(Number(x))));
  return (
    <div className="d-flex flex-column gap-3 py-2">
      <div className="row g-2">
        <div className="col-12 col-md-5"><label className="form-label" htmlFor="dp-name">Nazwa</label><input id="dp-name" className="form-control" value={v.name} maxLength={200} onChange={(e) => setV({ ...v, name: e.target.value })} autoFocus /></div>
        <div className="col-12 col-md-7"><label className="form-label" htmlFor="dp-desc">Opis</label><input id="dp-desc" className="form-control" value={v.description ?? ""} maxLength={1000} onChange={(e) => setV({ ...v, description: e.target.value })} /></div>
      </div>
      <fieldset>
        <legend className="form-label fs-6">Czas (minuty albo m:ss; puste - bez limitu)</legend>
        <div className="row g-2">
          {SEC_FIELDS.map(([k, label]) => (
            <div key={k} className="col-6 col-md-3">
              <label className="form-label small mb-1" htmlFor={`dp-${k}`}>{label}</label>
              <input id={`dp-${k}`} className="form-control form-control-sm mono" inputMode="numeric" placeholder="bez limitu" value={times[k] ?? ""} onChange={(e) => setTimes({ ...times, [k]: e.target.value })} />
            </div>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="form-label fs-6">Liczba zgłoszeń w dyskusji</legend>
        <div className="row g-2">
          {COUNT_FIELDS.map(([k, label]) => (
            <div key={k} className="col-6 col-md-3">
              <label className="form-label small mb-1" htmlFor={`dp-${k}`}>{label}</label>
              <input id={`dp-${k}`} type="number" min={0} className="form-control form-control-sm mono" placeholder="bez limitu" value={v[k] ?? ""} onChange={(e) => setV({ ...v, [k]: num(e.target.value) })} />
            </div>
          ))}
        </div>
      </fieldset>
      <div className="d-flex flex-wrap gap-4">
        <div className="form-check"><input id="dp-shared" type="checkbox" className="form-check-input" checked={v.adVocemShared} onChange={(e) => setV({ ...v, adVocemShared: e.target.checked })} /><label className="form-check-label" htmlFor="dp-shared">Ad vocem we wspólnym limicie z wypowiedziami</label></div>
        <div className="form-check"><input id="dp-guests" type="checkbox" className="form-check-input" checked={v.guestsCounted} onChange={(e) => setV({ ...v, guestsCounted: e.target.checked })} /><label className="form-check-label" htmlFor="dp-guests">Limity obejmują gości</label></div>
        <div className="form-check"><input id="dp-active" type="checkbox" className="form-check-input" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /><label className="form-check-label" htmlFor="dp-active">Aktywny</label></div>
      </div>
      <div>
        <label className="form-label" htmlFor="dp-enf">Po przekroczeniu limitu</label>
        <select id="dp-enf" className="form-select w-auto" value={v.enforcement} onChange={(e) => setV({ ...v, enforcement: e.target.value })}>
          <option value="WARN">ostrzeżenie</option>
          <option value="BLOCK">blokada kolejnych zgłoszeń (prowadzący może dopuścić)</option>
        </select>
      </div>
      <div className="d-flex gap-2">
        <button className="btn btn-primary" disabled={busy || !v.name.trim()} onClick={save}>Zapisz</button>
        <button className="btn" onClick={onCancel}>Anuluj</button>
      </div>
    </div>
  );
}
