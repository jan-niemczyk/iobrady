"use client";

import { useCallback, useEffect, useState } from "react";
import { ask, notify, notifyFailure } from "@/lib/feedback";
import { SEAT_RESTRICTIONS } from "@/lib/seats";

interface Person {
  userId: string; name: string; present: boolean; connected: boolean;
  restrictions: string[]; hasVotingRight: boolean; excluded: boolean;
}
interface Seat {
  member: Person; representedEntity: string | null; deputy: Person | null;
  proxy: (Person & { replacesUserId: string | null; grantorKind: string | null; grantorName: string; replacesName: string }) | null;
  manualUserId: string | null; actingUserId: string; actingReason: "MANUAL" | "AUTO" | null;
  rules: { allowDeputies: boolean; allowProxies: boolean; proxyAuto: boolean; grantors: string[] };
}
interface Overview { enabled: boolean; seats: Seat[]; history: { at: string; description: string; by: string; member: string | null }[] }

const GRANTOR: Record<string, string> = { MEMBER: "członek", DEPUTY: "zastępca", ENTITY: "reprezentowany podmiot" };

/**
 * Rozwijany wiersz „Zastępstwa i upoważnienia” w składzie posiedzenia (etap 3/8): czyje miejsce,
 * kto upoważnił, kogo zastępuje, obecność, łączność i osoba wykonująca prawo głosu.
 */
export function SeatPanel({ meetingId, memberUserId, available, onChanged }: {
  meetingId: string; memberUserId: string;
  available: { id: string; name: string; email: string }[];
  onChanged: () => void;
}) {
  const [data, setData] = useState<Overview | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [form, setForm] = useState({ userId: "", firstName: "", lastName: "", email: "", replacesUserId: "", grantorKind: "MEMBER", noVote: false });
  const [password, setPassword] = useState<string | null>(null);
  const [entity, setEntity] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/meetings/${meetingId}/seats`, { cache: "no-store" });
    if (!r.ok) { await notifyFailure(r); return; }
    setData(await r.json());
  }, [meetingId]);
  useEffect(() => { void load(); }, [load]);

  async function post(body: object, okMsg: string, reloadTable = false) {
    setBusy(true);
    const r = await fetch(`/api/meetings/${meetingId}/seats`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setBusy(false);
    if (!r.ok) { await notifyFailure(r); return null; }
    const d = await r.json();
    notify.success(okMsg, d.fromNextVote ? "Obowiązuje od następnego głosowania." : undefined);
    await load();
    if (reloadTable && !d.password) onChanged();
    return d;
  }

  const seat = data?.seats.find((s) => s.member.userId === memberUserId);
  if (!data) return <div className="small text-body-secondary py-2">Wczytywanie…</div>;
  if (!seat) return <div className="small py-2">Ta osoba nie ma miejsca członka w tym posiedzeniu.</div>;

  const people: { role: string; p: Person; replaces?: string; grantor?: string }[] = [
    { role: "Członek (właściciel miejsca)", p: seat.member },
    ...(seat.deputy ? [{ role: "Stały zastępca", p: seat.deputy, replaces: seat.member.name }] : []),
    ...(seat.proxy ? [{ role: "Upoważniony na posiedzenie", p: seat.proxy, replaces: seat.proxy.replacesName, grantor: `${GRANTOR[seat.proxy.grantorKind ?? ""] ?? ""}: ${seat.proxy.grantorName}` }] : []),
  ];
  const online = (p: Person) => p.connected;
  const choices = [seat.member, seat.deputy, seat.proxy].filter((x): x is Person => !!x);
  const grantors = seat.rules.grantors.filter((g) => g !== "DEPUTY" || seat.deputy).filter((g) => g !== "ENTITY" || seat.representedEntity);
  const history = data.history.filter((h) => h.member === memberUserId).slice(0, 20);

  async function chooseActive(value: string) {
    const target = value === "" ? null : value;
    const who = choices.find((c) => c.userId === target);
    if (!(await ask({
      title: target ? `Głos z miejsca: ${who?.name}?` : "Reprezentacja automatyczna?",
      message: `Miejsce: ${seat!.member.name}. Od następnego otwieranego głosowania.`,
      confirmLabel: "Potwierdź",
    }))) return;
    await post({ action: "active", memberUserId, activeUserId: target }, "Zapisano reprezentanta miejsca.");
  }

  async function saveProxy(e: React.FormEvent) {
    e.preventDefault();
    const person = mode === "existing" ? { userId: form.userId } : { firstName: form.firstName, lastName: form.lastName, email: form.email };
    const d = await post({
      action: "proxy", memberUserId, person, grantorKind: form.grantorKind,
      replacesUserId: form.replacesUserId || null, restrictions: form.noVote ? ["VOTE"] : [],
    }, seat!.proxy ? "Zmieniono upoważnienie." : "Dodano upoważnienie.", true);
    if (d?.password) setPassword(d.password);
  }

  return (
    <div className="py-2 d-flex flex-column gap-3" data-seat={memberUserId}>
      <div className="table-responsive">
        <table className="table table-sm align-middle mb-0">
          <thead>
            <tr><th>Osoba</th><th>Rola</th><th>Zastępuje</th><th>Upoważnił</th><th>Obecność</th><th>Łączność</th><th>Prawa</th><th>Głos</th></tr>
          </thead>
          <tbody>
            {people.map(({ role, p, replaces, grantor }) => (
              <tr key={p.userId}>
                <td className="fw-medium">{p.name}</td>
                <td className="small">{role}</td>
                <td className="small">{replaces ?? "-"}</td>
                <td className="small">{grantor ?? "-"}</td>
                <td className="small">{p.present ? "obecny" : "nieobecny"}</td>
                <td className="small">{online(p) ? "połączony" : "rozłączony"}</td>
                <td className="small">
                  {p.userId === seat.member.userId ? "pełne" : (
                    <div className="d-flex flex-wrap column-gap-3 row-gap-1" style={{ maxWidth: 300 }}>
                      {SEAT_RESTRICTIONS.map(([k, label]) => (
                        <label key={k} className="d-inline-flex align-items-center gap-1">
                          <input type="checkbox" className="form-check-input m-0" disabled={busy}
                            aria-label={`${label}: ${p.name}`} checked={!p.restrictions.includes(k)}
                            onChange={(e) => {
                              const next = e.target.checked ? p.restrictions.filter((x) => x !== k) : [...p.restrictions, k];
                              void post({ action: "restrictions", userId: p.userId, restrictions: next }, "Zapisano prawa.");
                            }} />
                          {label}
                        </label>
                      ))}
                    </div>
                  )}
                </td>
                <td>{seat.actingUserId === p.userId && <span className="badge text-bg-success fw-normal">głosuje</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="d-flex flex-wrap align-items-end gap-3">
        <div>
          <label className="form-label small mb-1" htmlFor={`seat-active-${memberUserId}`}>Głosuje z miejsca</label>
          <select id={`seat-active-${memberUserId}`} className="form-select form-select-sm" disabled={busy || choices.length < 2}
            value={seat.manualUserId ?? ""} onChange={(e) => void chooseActive(e.target.value)}>
            <option value="">automatycznie</option>
            {choices.map((c) => <option key={c.userId} value={c.userId}>{c.name}</option>)}
          </select>
        </div>
        <div>
          <label className="form-label small mb-1" htmlFor={`seat-entity-${memberUserId}`}>Reprezentowany podmiot</label>
          <div className="input-group input-group-sm">
            <input id={`seat-entity-${memberUserId}`} className="form-control" maxLength={200} value={entity ?? seat.representedEntity ?? ""}
              onChange={(e) => setEntity(e.target.value)} />
            {entity !== null && entity !== (seat.representedEntity ?? "") && (
              <button type="button" className="btn" disabled={busy}
                onClick={async () => { await post({ action: "entity", memberUserId, representedEntity: entity || null }, "Zapisano podmiot."); setEntity(null); }}>Zapisz</button>
            )}
          </div>
        </div>
        {seat.proxy && (
          <button type="button" className="btn btn-sm btn-outline-danger" disabled={busy}
            onClick={async () => {
              if (await ask({ title: "Cofnąć upoważnienie?", message: `${seat.proxy!.name} przestanie reprezentować miejsce ${seat.member.name} od następnego głosowania.`, confirmLabel: "Cofnij", danger: true }))
                await post({ action: "revoke", memberUserId }, "Cofnięto upoważnienie.", true);
            }}>Cofnij upoważnienie</button>
        )}
      </div>

      {seat.rules.allowProxies && grantors.length > 0 && (
        <form className="border rounded p-2 d-flex flex-column gap-2" onSubmit={saveProxy}>
          <div className="fw-medium small">{seat.proxy ? "Zmień osobę upoważnioną" : "Dodaj osobę upoważnioną"}</div>
          <div className="d-flex gap-3 small">
            <label className="d-inline-flex align-items-center gap-1"><input type="radio" className="form-check-input m-0" checked={mode === "existing"} onChange={() => setMode("existing")} /> istniejąca osoba</label>
            <label className="d-inline-flex align-items-center gap-1"><input type="radio" className="form-check-input m-0" checked={mode === "new"} onChange={() => setMode("new")} /> nowa osoba</label>
          </div>
          {mode === "existing" ? (
            <select className="form-select form-select-sm" aria-label="Osoba upoważniona" required value={form.userId} onChange={(e) => setForm({ ...form, userId: e.target.value })}>
              <option value="">wybierz…</option>
              {available.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}
            </select>
          ) : (
            <div className="row g-2">
              <div className="col-sm-4"><input className="form-control form-control-sm" required placeholder="Imię" aria-label="Imię" value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} /></div>
              <div className="col-sm-4"><input className="form-control form-control-sm" required placeholder="Nazwisko" aria-label="Nazwisko" value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} /></div>
              <div className="col-sm-4"><input className="form-control form-control-sm" required type="text" autoCapitalize="none" placeholder="Login lub e-mail" aria-label="Login lub e-mail" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
            </div>
          )}
          <div className="row g-2">
            <div className="col-sm-4">
              <label className="form-label small mb-1" htmlFor="seat-f1">Zastępuje</label>
              <select id="seat-f1" className="form-select form-select-sm" value={form.replacesUserId} onChange={(e) => setForm({ ...form, replacesUserId: e.target.value })}>
                <option value="">{seat.member.name} (członek)</option>
                {seat.deputy && <option value={seat.deputy.userId}>{seat.deputy.name} (zastępca)</option>}
              </select>
            </div>
            <div className="col-sm-4">
              <label className="form-label small mb-1" htmlFor="seat-f2">Upoważnia</label>
              <select id="seat-f2" className="form-select form-select-sm" value={form.grantorKind} onChange={(e) => setForm({ ...form, grantorKind: e.target.value })}>
                {grantors.map((g) => <option key={g} value={g}>{GRANTOR[g]}</option>)}
              </select>
            </div>
            <div className="col-sm-4 d-flex align-items-end">
              <label className="small d-inline-flex align-items-center gap-1"><input type="checkbox" className="form-check-input m-0" checked={form.noVote} onChange={(e) => setForm({ ...form, noVote: e.target.checked })} /> udział bez głosu</label>
            </div>
          </div>
          <div><button className="btn btn-sm btn-primary" disabled={busy}>{seat.proxy ? "Zmień" : "Dodaj"}</button></div>
          {password && (
            <div className="alert alert-warning py-2 mb-0 small" role="status">
              Hasło nowego konta (jednorazowo): <span className="mono user-select-all">{password}</span>
              <button type="button" className="btn btn-sm btn-link ms-2 p-0" onClick={() => { setPassword(null); onChanged(); }}>Zamknij</button>
            </div>
          )}
        </form>
      )}

      {history.length > 0 && (
        <div className="small">
          <div className="fw-medium mb-1">Historia</div>
          <ul className="list-unstyled mb-0">
            {history.map((h, i) => <li key={i}>{new Date(h.at).toLocaleString("pl-PL")} - {h.description}{h.by ? ` (${h.by})` : ""}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
