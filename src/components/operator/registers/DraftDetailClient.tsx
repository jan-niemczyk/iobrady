"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CardHeader, PageContainer, PageHeader } from "../ui";
import { ask, notify, notifyFailure } from "@/lib/feedback";
import { RichEditor } from "@/components/RichEditor";
import { RichTextView } from "@/components/RichTextView";
import { DRAFT_STATUS } from "./RegistersClient";

type Unit = { id: string; name: string };
type Opinion = {
  id: string; organ: string; orgUnitId: string; date: string; decision: string | null; yes: number | null; no: number | null; abstain: number | null; content: string | null;
  vote: { id: string; number: number | null; title: string; meetingId: string; meetingName: string; status: string } | null;
  target: { id: string; label: string; title: string; meetingId: string; meetingName: string } | null;
  superseded: boolean; withdrawn: boolean; supersededAt: string | null; createdAt: string;
};
type Draft = {
  id: string; number: string; title: string; proposer: string; presenter: string | null; submittedAt: string; status: string;
  orgUnit: Unit | null; content: string; justification: string; version: number; finalVoteId: string | null;
  versions: { id: string; version: number; title: string; createdAt: string }[];
  referrals: { id: string; name: string; referredAt: string }[];
  files: { id: string; fileName: string; sizeBytes: number; draftVersion: number | null; createdAt: string }[];
  agendaItems: { id: string; label: string; title: string; meeting: { id: string; name: string; number: string | null; scheduledAt: string } }[];
  votes: { id: string; number: number | null; title: string; status: string; closedAt: string | null; scopeLabel: string | null; yes: number | null; no: number | null; abstain: number | null; passed: boolean | null; version: number | null; meeting: { id: string; name: string; number: string | null }; item: string | null }[];
  opinions: Opinion[];
  resolution: { id: string; number: string; adoptedAt: string } | null;
  numberLog: { oldNumber: string; newNumber: string; reason: string; user: string | null; createdAt: string }[];
};

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw" }) : "-");
const DECISION: Record<string, string> = { POSITIVE: "pozytywna", NEGATIVE: "negatywna", OTHER: "inna" };
const json = (method: string, body: unknown) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export function DraftDetailClient({ id, enabled, committees }: { id: string; enabled: boolean; committees: Unit[] }) {
  const [d, setD] = useState<Draft | null>(null);
  const [editing, setEditing] = useState(false);
  const load = useCallback(async () => {
    const r = await fetch(`/api/resolutions/drafts/${id}`, { cache: "no-store" });
    if (!r.ok) { await notifyFailure(r); return; }
    setD(await r.json());
  }, [id]);
  useEffect(() => { load(); }, [load]);
  async function patch(body: unknown, ok?: string) {
    const r = await fetch(`/api/resolutions/drafts/${id}`, json("PATCH", body));
    if (!r.ok) { await notifyFailure(r); return false; }
    if (ok) notify.success(ok);
    await load(); return true;
  }
  if (!d) return <PageContainer><p className="text-body-secondary">Wczytywanie…</p></PageContainer>;
  const closedVotes = d.votes.filter((v) => v.status === "CLOSED" && v.passed !== null);
  const decided = d.status === "ADOPTED" || d.status === "REJECTED";

  return (
    <PageContainer size="xl">
      <PageHeader
        kicker={<><Link href="/resolutions">Projekty uchwał</Link> - projekt nr {d.number}</>}
        title={d.title}
        actions={enabled && (
          <>
            {!editing && <button className="btn" onClick={() => setEditing(true)}>Edytuj</button>}
            {!decided && d.status !== "WITHDRAWN" && d.status !== "PENDING" && <button className="btn" onClick={() => patch({ status: "PENDING" }, "Projekt oczekuje na rozpatrzenie.")}>Oczekuje na rozpatrzenie</button>}
            {!decided && d.status !== "WITHDRAWN" && (
              <button className="btn btn-outline-danger" onClick={async () => { if (await ask({ title: "Wycofać projekt?", message: `Projekt nr ${d.number}. Numer pozostaje zajęty.`, confirmLabel: "Wycofaj", danger: true })) patch({ status: "WITHDRAWN" }, "Projekt wycofano."); }}>Wycofaj</button>
            )}
            {d.status === "WITHDRAWN" && <button className="btn" onClick={() => patch({ status: d.referrals.length ? "REFERRED" : "REGISTERED" }, "Przywrócono projekt.")}>Przywróć</button>}
          </>
        )}
      />
      <div className="row g-3">
        <div className="col-12 col-xl-8 d-flex flex-column gap-3">
          {editing ? <EditForm d={d} onCancel={() => setEditing(false)} onSave={async (b) => { if (await patch({ fields: b }, "Zapisano.")) setEditing(false); }} /> : (
            <div className="card">
              <CardHeader title={`Treść - wersja ${d.version}`} />
              <div className="card-body">
                <dl className="row mb-3 small">
                  <dt className="col-sm-3">Stan</dt><dd className="col-sm-9 fw-semibold">{DRAFT_STATUS[d.status]}</dd>
                  <dt className="col-sm-3">Wnioskodawca</dt><dd className="col-sm-9">{d.proposer}</dd>
                  <dt className="col-sm-3">Data zgłoszenia</dt><dd className="col-sm-9">{fmt(d.submittedAt)}</dd>
                  <dt className="col-sm-3">Referent</dt><dd className="col-sm-9">{d.presenter || "-"}</dd>
                  <dt className="col-sm-3">Organ</dt><dd className="col-sm-9">{d.orgUnit?.name ?? "organ główny"}</dd>
                </dl>
                {d.content.trim() ? <div style={{ maxWidth: "80ch" }}><RichTextView text={d.content} /></div> : <p className="text-body-secondary small mb-0">Bez treści - w załączniku.</p>}
                {d.justification.trim() && <><h3 className="fs-6 fw-semibold mt-3">Uzasadnienie</h3><div style={{ maxWidth: "80ch" }}><RichTextView text={d.justification} /></div></>}
                {d.versions.length > 1 && <div className="small text-body-secondary mt-3">Wersje: {d.versions.map((v) => `${v.version} (${fmt(v.createdAt)})`).join(", ")}</div>}
              </div>
            </div>
          )}

          <Votes d={d} enabled={enabled} closedVotes={closedVotes} patch={patch} />
          <Opinions d={d} enabled={enabled} committees={committees} reload={load} />
        </div>

        <div className="col-12 col-xl-4 d-flex flex-column gap-3">
          {(d.status === "ADOPTED" || d.resolution) && (
            <div className="card">
              <CardHeader title="Uchwała" />
              <div className="card-body">
                {d.resolution
                  ? <div>Uchwała nr <Link href={`/resolutions/${d.resolution.id}`} className="fw-semibold">{d.resolution.number}</Link> z {fmt(d.resolution.adoptedAt)}</div>
                  : enabled && <button className="btn btn-primary" onClick={async () => {
                    const r = await fetch(`/api/resolutions/drafts/${id}/resolution`, { method: "POST" });
                    if (!r.ok) { await notifyFailure(r); return; }
                    const j = await r.json(); notify.success(`Uchwała nr ${j.number}.`); load();
                  }}>Utwórz wpis w rejestrze uchwał</button>}
              </div>
            </div>
          )}
          <Referrals d={d} enabled={enabled} committees={committees} patch={patch} />
          <div className="card">
            <CardHeader title="Punkty posiedzeń" />
            <ul className="list-group list-group-flush">
              {d.agendaItems.length === 0 && <li className="list-group-item small text-body-secondary">Projekt nie jest jeszcze w porządku obrad.</li>}
              {d.agendaItems.map((a) => (
                <li key={a.id} className="list-group-item small"><Link href={`/meetings/${a.meeting.id}`}>{a.meeting.number ? `${a.meeting.number} - ` : ""}{a.meeting.name}</Link>, {a.label} <span className="text-body-secondary">({fmt(a.meeting.scheduledAt)})</span></li>
              ))}
            </ul>
          </div>
          <Files d={d} enabled={enabled} reload={load} />
          <NumberCard number={d.number} log={d.numberLog} enabled={enabled} onChange={(value, reason) => patch({ number: { value, reason } }, "Zmieniono numer.")} />
        </div>
      </div>
    </PageContainer>
  );
}

function EditForm({ d, onCancel, onSave }: { d: Draft; onCancel: () => void; onSave: (b: Record<string, unknown>) => void }) {
  const [v, setV] = useState({ title: d.title, proposer: d.proposer, presenter: d.presenter ?? "", submittedAt: d.submittedAt.slice(0, 10), content: d.content, justification: d.justification });
  const set = (k: keyof typeof v, x: string) => setV((p) => ({ ...p, [k]: x }));
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); onSave({ ...v, presenter: v.presenter || null }); }}>
      <CardHeader title="Edycja projektu" />
      <div className="card-body row g-3">
        <div className="col-12"><label className="form-label" htmlFor="ed-title">Tytuł</label><input id="ed-title" className="form-control" required maxLength={1000} value={v.title} onChange={(e) => set("title", e.target.value)} /></div>
        <div className="col-12 col-md-5"><label className="form-label" htmlFor="ed-prop">Wnioskodawca</label><input id="ed-prop" className="form-control" required maxLength={300} value={v.proposer} onChange={(e) => set("proposer", e.target.value)} /></div>
        <div className="col-6 col-md-3"><label className="form-label" htmlFor="ed-date">Data zgłoszenia</label><input id="ed-date" type="date" className="form-control" required value={v.submittedAt} onChange={(e) => set("submittedAt", e.target.value)} /></div>
        <div className="col-6 col-md-4"><label className="form-label" htmlFor="ed-pres">Referent</label><input id="ed-pres" className="form-control" maxLength={300} value={v.presenter} onChange={(e) => set("presenter", e.target.value)} /></div>
        <div className="col-12"><RichEditor id="ed-content" label="Treść" value={v.content} onChange={(x) => set("content", x)} minHeight={180} /></div>
        <div className="col-12"><RichEditor id="ed-just" label="Uzasadnienie" value={v.justification} onChange={(x) => set("justification", x)} minHeight={120} /></div>
        <div className="col-12 d-flex gap-2"><button className="btn btn-primary">Zapisz</button><button type="button" className="btn" onClick={onCancel}>Anuluj</button></div>
      </div>
    </form>
  );
}

function Votes({ d, enabled, closedVotes, patch }: { d: Draft; enabled: boolean; closedVotes: Draft["votes"]; patch: (b: unknown, ok?: string) => Promise<boolean> }) {
  return (
    <div className="card">
      <CardHeader title="Głosowania" right={enabled && closedVotes.length > 0 && !d.resolution ? (
        <select className="form-select form-select-sm" style={{ maxWidth: 320 }} aria-label="Głosowanie końcowe" value={d.finalVoteId ?? ""}
          onChange={(e) => patch({ finalVoteId: e.target.value || null }, e.target.value ? "Ustalono głosowanie końcowe." : "Odłączono głosowanie końcowe.")}>
          <option value="">Głosowanie końcowe: nie wskazano</option>
          {closedVotes.map((v) => <option key={v.id} value={v.id}>Głosowanie końcowe: nr {v.number} ({v.meeting.number ?? v.meeting.name})</option>)}
        </select>
      ) : undefined} />
      <div className="table-responsive">
        <table className="table table-sm align-middle mb-0">
          <thead><tr><th scope="col">Nr</th><th scope="col">Posiedzenie</th><th scope="col">Przedmiot</th><th scope="col">Wersja</th><th scope="col">Za / przeciw / wstrz.</th><th scope="col">Wynik</th></tr></thead>
          <tbody>
            {d.votes.length === 0 && <tr><td colSpan={6} className="small text-body-secondary">Brak głosowań.</td></tr>}
            {d.votes.map((v) => (
              <tr key={v.id} className={v.id === d.finalVoteId ? "fw-semibold" : undefined}>
                <td>{v.number ?? "-"}</td>
                <td className="small"><Link href={`/meetings/${v.meeting.id}`}>{v.meeting.number ?? v.meeting.name}</Link>{v.item ? `, ${v.item}` : ""}{v.scopeLabel ? <div className="text-body-secondary">{v.scopeLabel}</div> : null}</td>
                <td className="small" style={{ minWidth: 220 }}>{v.title}{v.id === d.finalVoteId && <div>głosowanie końcowe</div>}</td>
                <td>{v.version ?? "-"}</td>
                <td className="text-nowrap">{v.status === "CLOSED" ? `${v.yes ?? 0} / ${v.no ?? 0} / ${v.abstain ?? 0}` : "-"}</td>
                <td className="text-nowrap">{v.status !== "CLOSED" ? "nie zamknięte" : v.passed ? "przyjęto" : v.passed === false ? "odrzucono" : "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Opinions({ d, enabled, committees, reload }: { d: Draft; enabled: boolean; committees: Unit[]; reload: () => void }) {
  const [adding, setAdding] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const current = d.opinions.filter((o) => !o.superseded);
  const history = d.opinions.filter((o) => o.superseded);
  const [v, setV] = useState({ orgUnitId: committees[0]?.id ?? "", decision: "POSITIVE", yes: "", no: "", abstain: "", content: "", opinionDate: new Date().toISOString().slice(0, 10), targetAgendaItemId: "" });
  const num = (x: string) => (x === "" ? null : Number(x));
  async function add(e: React.FormEvent) {
    e.preventDefault();
    const r = await fetch(`/api/resolutions/drafts/${d.id}/opinions`, json("POST", { ...v, yes: num(v.yes), no: num(v.no), abstain: num(v.abstain), content: v.content || null, targetAgendaItemId: v.targetAgendaItemId || null }));
    if (!r.ok) { await notifyFailure(r); return; }
    setAdding(false); reload();
  }
  async function change(o: Opinion, body: unknown, ok: string) {
    const r = await fetch(`/api/opinions/${o.id}`, json("PATCH", body));
    if (!r.ok) { await notifyFailure(r); return; }
    notify.success(ok); reload();
  }
  const line = (o: Opinion) => (
    <>
      <div className="fw-semibold">{o.organ} - opinia {o.decision ? DECISION[o.decision] : "bez rozstrzygnięcia"} <span className="fw-normal text-body-secondary">({fmt(o.date)})</span></div>
      {(o.yes != null || o.no != null) && <div className="small">za {o.yes ?? 0}, przeciw {o.no ?? 0}, wstrzymało się {o.abstain ?? 0}</div>}
      <div className="small text-body-secondary">
        {o.vote ? <>głosowanie nr {o.vote.number} - <Link href={`/meetings/${o.vote.meetingId}`}>{o.vote.meetingName}</Link></> : "wpis ręczny"}
        {o.target && <> - dołączona do: <Link href={`/meetings/${o.target.meetingId}`}>{o.target.meetingName}</Link>, {o.target.label}</>}
      </div>
      {o.content && <div className="small mt-1" style={{ whiteSpace: "pre-wrap" }}>{o.content}</div>}
    </>
  );
  return (
    <div className="card">
      <CardHeader title="Opinie komisji" right={enabled ? <button className="btn btn-sm" onClick={() => setAdding((x) => !x)}>{adding ? "Anuluj" : "Wpisz opinię"}</button> : undefined} />
      <ul className="list-group list-group-flush">
        {current.length === 0 && <li className="list-group-item small text-body-secondary">Brak opinii.</li>}
        {current.map((o) => (
          <li key={o.id} className="list-group-item">
            {line(o)}
            {enabled && (
              <div className="d-flex flex-wrap gap-2 mt-2">
                {d.votes.filter((x) => x.status === "CLOSED" && x.id !== o.vote?.id).length > 0 && (
                  <select className="form-select form-select-sm" style={{ maxWidth: 300 }} aria-label="Zastąp wynikiem innego głosowania" value=""
                    onChange={(e) => e.target.value && change(o, { voteId: e.target.value }, "Opinię zastąpiono wynikiem innego głosowania.")}>
                    <option value="">Zastąp wynikiem głosowania…</option>
                    {d.votes.filter((x) => x.status === "CLOSED" && x.id !== o.vote?.id).map((x) => <option key={x.id} value={x.id}>nr {x.number} - {x.meeting.number ?? x.meeting.name}</option>)}
                  </select>
                )}
                {d.agendaItems.length > 0 && (
                  <select className="form-select form-select-sm" style={{ maxWidth: 300 }} aria-label="Punkt docelowy" value={o.target?.id ?? ""}
                    onChange={(e) => change(o, { targetAgendaItemId: e.target.value || null }, "Zmieniono punkt docelowy opinii.")}>
                    <option value="">Bez punktu docelowego</option>
                    {d.agendaItems.map((a) => <option key={a.id} value={a.id}>{a.meeting.name}, {a.label}</option>)}
                  </select>
                )}
                <button className="btn btn-sm" onClick={async () => { if (await ask({ title: "Wycofać opinię?", message: `${o.organ}. Opinia zostanie w historii.`, confirmLabel: "Wycofaj" })) change(o, { withdraw: true }, "Wycofano opinię."); }}>Wycofaj</button>
              </div>
            )}
          </li>
        ))}
        {history.length > 0 && (
          <li className="list-group-item">
            <button type="button" className="btn btn-sm" aria-expanded={showHistory} onClick={() => setShowHistory((x) => !x)}>Historia opinii ({history.length})</button>
            {showHistory && history.map((o) => <div key={o.id} className="mt-2 text-body-secondary">{line(o)}<div className="small">{o.withdrawn ? "wycofana" : "zastąpiona"} {fmt(o.supersededAt)}</div></div>)}
          </li>
        )}
      </ul>
      {adding && (
        <form className="card-body border-top row g-2" onSubmit={add}>
          <div className="col-12 col-md-6"><label className="form-label small" htmlFor="op-unit">Komisja</label>
            <select id="op-unit" className="form-select form-select-sm" value={v.orgUnitId} onChange={(e) => setV({ ...v, orgUnitId: e.target.value })}>{committees.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
          <div className="col-6 col-md-3"><label className="form-label small" htmlFor="op-dec">Rozstrzygnięcie</label>
            <select id="op-dec" className="form-select form-select-sm" value={v.decision} onChange={(e) => setV({ ...v, decision: e.target.value })}><option value="POSITIVE">pozytywna</option><option value="NEGATIVE">negatywna</option><option value="OTHER">inna</option></select></div>
          <div className="col-6 col-md-3"><label className="form-label small" htmlFor="op-date">Data</label><input id="op-date" type="date" className="form-control form-control-sm" value={v.opinionDate} onChange={(e) => setV({ ...v, opinionDate: e.target.value })} /></div>
          {(["yes", "no", "abstain"] as const).map((k) => (
            <div key={k} className="col-4 col-md-2"><label className="form-label small" htmlFor={`op-${k}`}>{k === "yes" ? "Za" : k === "no" ? "Przeciw" : "Wstrz."}</label><input id={`op-${k}`} type="number" min={0} className="form-control form-control-sm" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>
          ))}
          {d.agendaItems.length > 0 && (
            <div className="col-12 col-md-6"><label className="form-label small" htmlFor="op-target">Punkt docelowy</label>
              <select id="op-target" className="form-select form-select-sm" value={v.targetAgendaItemId} onChange={(e) => setV({ ...v, targetAgendaItemId: e.target.value })}>
                <option value="">Bez punktu</option>{d.agendaItems.map((a) => <option key={a.id} value={a.id}>{a.meeting.name}, {a.label}</option>)}
              </select></div>
          )}
          <div className="col-12"><label className="form-label small" htmlFor="op-content">Treść opinii</label><textarea id="op-content" className="form-control form-control-sm" rows={3} maxLength={20000} value={v.content} onChange={(e) => setV({ ...v, content: e.target.value })} /></div>
          <div className="col-12"><button className="btn btn-sm btn-primary" disabled={!v.orgUnitId}>Zapisz opinię</button></div>
        </form>
      )}
    </div>
  );
}

function Referrals({ d, enabled, committees, patch }: { d: Draft; enabled: boolean; committees: Unit[]; patch: (b: unknown, ok?: string) => Promise<boolean> }) {
  const ids = d.referrals.map((r) => r.id);
  return (
    <div className="card">
      <CardHeader title="Skierowano do komisji" />
      <div className="card-body d-flex flex-column gap-1">
        {committees.length === 0 && <span className="small text-body-secondary">Brak komisji.</span>}
        {committees.map((c) => (
          <label key={c.id} className="form-check mb-0">
            <input className="form-check-input" type="checkbox" disabled={!enabled} checked={ids.includes(c.id)}
              onChange={(e) => patch({ referTo: e.target.checked ? [...ids, c.id] : ids.filter((x) => x !== c.id) })} />
            <span className="form-check-label">{c.name}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

function Files({ d, enabled, reload }: { d: Draft; enabled: boolean; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  async function upload(file: File) {
    setBusy(true);
    const fd = new FormData(); fd.append("file", file);
    const r = await fetch(`/api/resolutions/drafts/${d.id}/files`, { method: "POST", body: fd });
    setBusy(false);
    if (!r.ok) { await notifyFailure(r); return; }
    reload();
  }
  return (
    <div className="card">
      <CardHeader title="Załączniki" />
      <ul className="list-group list-group-flush">
        {d.files.map((f) => (
          <li key={f.id} className="list-group-item small d-flex gap-2 align-items-center">
            <a href={`/api/register-files/${f.id}`} className="text-break">{f.fileName}</a>
            {f.draftVersion && <span className="text-body-secondary">wersja {f.draftVersion}</span>}
            {enabled && <button className="btn btn-sm ms-auto" onClick={async () => {
              if (!(await ask({ title: "Usunąć załącznik?", message: f.fileName, confirmLabel: "Usuń", danger: true }))) return;
              const r = await fetch(`/api/register-files/${f.id}`, { method: "DELETE" }); if (!r.ok) await notifyFailure(r); reload();
            }}>Usuń</button>}
          </li>
        ))}
      </ul>
      {enabled && (
        <div className="card-body">
          <label className="btn btn-sm mb-0">{busy ? "Wysyłanie…" : "Dodaj plik"}<input type="file" hidden accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg,.webp" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} /></label>
        </div>
      )}
    </div>
  );
}

export function NumberCard({ number, log, enabled, onChange }: { number: string; log: { oldNumber: string; newNumber: string; reason: string; user?: string | null; createdAt: string }[]; enabled: boolean; onChange: (value: string, reason: string) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(number);
  const [reason, setReason] = useState("");
  return (
    <div className="card">
      <CardHeader title={`Numer ${number}`} right={enabled ? <button className="btn btn-sm" onClick={() => setOpen((x) => !x)}>{open ? "Anuluj" : "Zmień numer"}</button> : undefined} />
      {open && (
        <form className="card-body d-flex flex-column gap-2" onSubmit={(e) => { e.preventDefault(); onChange(value.trim(), reason.trim()); setOpen(false); setReason(""); }}>
          <input className="form-control form-control-sm" aria-label="Nowy numer" required maxLength={60} value={value} onChange={(e) => setValue(e.target.value)} />
          <input className="form-control form-control-sm" aria-label="Uzasadnienie zmiany" placeholder="Uzasadnienie" required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          <div><button className="btn btn-sm btn-primary">Zapisz numer</button></div>
        </form>
      )}
      {log.length > 0 && (
        <ul className="list-group list-group-flush">
          {log.map((n, i) => <li key={i} className="list-group-item small">{fmt(n.createdAt)}: {n.oldNumber} na {n.newNumber}{n.user ? ` (${n.user})` : ""} - {n.reason}</li>)}
        </ul>
      )}
    </div>
  );
}
