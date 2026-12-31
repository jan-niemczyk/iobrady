"use client";

import { TermFilter } from "@/components/operator/TermFilter";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PageContainer, PageHeader } from "../ui";
import { notify, notifyFailure } from "@/lib/feedback";
import { RichEditor } from "@/components/RichEditor";
import { IconDownload } from "@/components/ui/Icon";
import { uploadDraftFile } from "./DraftDetailClient";

type Unit = { id: string; name: string };
type DraftRow = { id: string; number: string; title: string; proposer: string; presenter: string | null; submittedAt: string; status: string; organ: string | null; committees: string[]; opinions: number; resolution: { id: string; number: string } | null };
type ResRow = { id: string; number: string; title: string; adoptedAt: string; organ: string | null; publication: string; draft: { id: string; number: string } | null; meeting: { id: string; name: string; number: string | null } | null; hasFinal: boolean; hasSigned: boolean };
type Tab = "drafts" | "resolutions" | "numbers";

export const DRAFT_STATUS: Record<string, string> = {
  REGISTERED: "zarejestrowany", REFERRED: "skierowany do komisji", PENDING: "oczekuje na rozpatrzenie",
  ADOPTED: "przyjęty", REJECTED: "odrzucony", WITHDRAWN: "wycofany",
};
export const PUBLICATION: Record<string, string> = { UNPUBLISHED: "nieopublikowana", SUBMITTED: "przekazana do publikacji", PUBLISHED: "opublikowana" };
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw" }) : "-");

export function RegistersClient({ enabled, mainOrgan, term, bodies, committees }: { enabled: boolean; mainOrgan: string; term: string | null; bodies: Unit[]; committees: Unit[] }) {
  const [tab, setTab] = useState<Tab>("drafts");
  const organs: Unit[] = [{ id: "main", name: mainOrgan || "Organ główny" }, ...bodies, ...committees];
  return (
    <PageContainer size="xl">
      <PageHeader title="Projekty uchwał i uchwały" />
      {!enabled && <div className="alert alert-warning">Moduł wyłączony - rejestry są dostępne tylko do odczytu. Włączysz go w <Link href="/settings">Ustawieniach</Link>.</div>}
      <ul className="nav nav-tabs mb-3">
        {([["drafts", "Projekty uchwał"], ["resolutions", "Uchwały"], ["numbers", "Numeracja"]] as [Tab, string][]).map(([k, l]) => (
          <li key={k} className="nav-item"><button type="button" className={`nav-link${tab === k ? " active" : ""}`} aria-current={tab === k ? "page" : undefined} onClick={() => setTab(k)}>{l}</button></li>
        ))}
      </ul>
      {tab === "drafts" && <Drafts enabled={enabled} organs={organs} committees={committees} term={term} />}
      {tab === "resolutions" && <Resolutions organs={organs} term={term} />}
      {tab === "numbers" && <Numbers enabled={enabled} organs={organs} />}
    </PageContainer>
  );
}

type F = { organ?: string; rok?: string; kadencja?: string; stan?: string; q?: string; kadencja_organu?: string };
function useList<T>(url: string, f: F, tick: number) {
  const [rows, setRows] = useState<T[] | null>(null);
  const qs = useMemo(() => new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString(), [f]);
  useEffect(() => {
    let alive = true; setRows(null);
    fetch(`${url}?${qs}`, { cache: "no-store" }).then(async (r) => {
      if (!r.ok) { await notifyFailure(r); if (alive) setRows([]); return; }
      const d = await r.json(); if (alive) setRows(d);
    });
    return () => { alive = false; };
  }, [url, qs, tick]);
  return { rows, qs };
}

function Filters({ organs, term, states, f, setF }: { organs: Unit[]; term: string | null; states: Record<string, string>; f: F; setF: (f: F) => void }) {
  const [v, setV] = useState<F>(f);
  const set = (k: keyof F, x: string) => setV((p) => ({ ...p, [k]: x }));
  return (
    <form className="card mb-3" onSubmit={(e) => { e.preventDefault(); setF(v); }}>
      <div className="card-body row g-2 align-items-end">
        <div className="col-12 col-md-3"><label className="form-label small" htmlFor="rg-organ">Organ</label>
          <select id="rg-organ" className="form-select form-select-sm" value={v.organ ?? ""} onChange={(e) => set("organ", e.target.value)}>
            <option value="">Wszystkie</option>{organs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select></div>
        <div className="col-6 col-md-1"><label className="form-label small" htmlFor="rg-year">Rok</label>
          <input id="rg-year" className="form-control form-control-sm" inputMode="numeric" maxLength={4} value={v.rok ?? ""} onChange={(e) => set("rok", e.target.value.replace(/\D/g, ""))} /></div>
        <div className="col-6 col-md-1"><label className="form-label small" htmlFor="rg-term">Kadencja</label>
          <input id="rg-term" className="form-control form-control-sm" maxLength={40} placeholder={term ?? ""} value={v.kadencja ?? ""} onChange={(e) => set("kadencja", e.target.value)} /></div>
        <TermFilter id="rg-organ-term" className="col-6 col-md-2" value={v.kadencja_organu ?? ""} onChange={(x) => set("kadencja_organu", x)} />
        <div className="col-6 col-md-2"><label className="form-label small" htmlFor="rg-state">Stan</label>
          <select id="rg-state" className="form-select form-select-sm" value={v.stan ?? ""} onChange={(e) => set("stan", e.target.value)}>
            <option value="">Wszystkie</option>{Object.entries(states).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="col-6 col-md-3"><label className="form-label small" htmlFor="rg-q">Szukaj</label>
          <input id="rg-q" className="form-control form-control-sm" maxLength={200} placeholder="numer, tytuł, wnioskodawca" value={v.q ?? ""} onChange={(e) => set("q", e.target.value)} /></div>
        <div className="col-12 col-md-2 d-flex gap-2"><button className="btn btn-sm btn-primary">Filtruj</button><button type="button" className="btn btn-sm" onClick={() => { setV({}); setF({}); }}>Wyczyść</button></div>
      </div>
    </form>
  );
}

function ExportButtons({ register, qs }: { register: "projekty" | "uchwaly"; qs: string }) {
  return (
    <div className="d-flex gap-2">
      <a className="btn btn-sm" href={`/api/resolutions/export?rejestr=${register}&format=docx${qs ? `&${qs}` : ""}`}><IconDownload /> DOCX</a>
      <a className="btn btn-sm" href={`/api/resolutions/export?rejestr=${register}&format=xlsx${qs ? `&${qs}` : ""}`}><IconDownload /> XLSX</a>
    </div>
  );
}

function Drafts({ enabled, organs, committees, term }: { enabled: boolean; organs: Unit[]; committees: Unit[]; term: string | null }) {
  const [f, setF] = useState<F>({});
  const [adding, setAdding] = useState(false);
  const { rows, qs } = useList<DraftRow>("/api/resolutions/drafts", f, 0);
  return (
    <>
      <Filters organs={organs} term={term} states={DRAFT_STATUS} f={f} setF={setF} />
      <div className="d-flex flex-wrap gap-2 justify-content-between align-items-center mb-2">
        {enabled ? <button className="btn btn-primary" onClick={() => setAdding((x) => !x)}>{adding ? "Anuluj" : "Zarejestruj projekt"}</button> : <span />}
        <ExportButtons register="projekty" qs={qs} />
      </div>
      {adding && <NewDraft organs={organs} committees={committees} />}
      <div className="card">
        <div className="table-responsive">
          <table className="table table-sm align-middle mb-0">
            <thead><tr><th scope="col">Nr</th><th scope="col">Tytuł</th><th scope="col">Wnioskodawca</th><th scope="col">Zgłoszono</th><th scope="col">Komisje</th><th scope="col">Stan</th><th scope="col">Uchwała</th></tr></thead>
            <tbody>
              {rows === null && <tr><td colSpan={7} className="text-body-secondary">Wczytywanie…</td></tr>}
              {rows?.length === 0 && <tr><td colSpan={7} className="text-body-secondary">Brak projektów.</td></tr>}
              {rows?.map((r) => (
                <tr key={r.id}>
                  <td className="text-nowrap fw-semibold"><Link href={`/resolutions/drafts/${r.id}`}>{r.number}</Link></td>
                  <td style={{ minWidth: 280 }}><Link href={`/resolutions/drafts/${r.id}`} className="text-reset">{r.title}</Link>{r.organ && <div className="small text-body-secondary">{r.organ}</div>}</td>
                  <td>{r.proposer}</td>
                  <td className="text-nowrap">{fmt(r.submittedAt)}</td>
                  <td className="small">{r.committees.join(", ") || "-"}{r.opinions > 0 && <div>opinie: {r.opinions}</div>}</td>
                  <td className="text-nowrap">{DRAFT_STATUS[r.status]}</td>
                  <td className="text-nowrap">{r.resolution ? <Link href={`/resolutions/${r.resolution.id}`}>{r.resolution.number}</Link> : "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function NewDraft({ organs, committees }: { organs: Unit[]; committees: Unit[] }) {
  const router = useRouter();
  const [v, setV] = useState({ title: "", proposer: "", submittedAt: new Date().toISOString().slice(0, 10), presenter: "", orgUnitId: "main", content: "", justification: "" });
  const [refer, setRefer] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [print, setPrint] = useState<File | null>(null);
  const [withText, setWithText] = useState(false);
  // Ponowienie tego samego zgłoszenia (np. po zerwanym połączeniu) zwraca ten sam wpis i numer.
  const [requestKey] = useState(() => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
  const set = (k: keyof typeof v, x: string) => setV((p) => ({ ...p, [k]: x }));
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true);
    const r = await fetch("/api/resolutions/drafts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...v, orgUnitId: v.orgUnitId === "main" ? null : v.orgUnitId, presenter: v.presenter || null, referTo: refer, requestKey }) });
    setBusy(false);
    if (!r.ok) { await notifyFailure(r); return; }
    const j = await r.json();
    if (print) await uploadDraftFile(j.id, print, "PRINT", "");
    notify.success(`Zarejestrowano projekt nr ${j.number}.`);
    router.push(`/resolutions/drafts/${j.id}`);
  }
  return (
    <form className="card mb-3" onSubmit={save}>
      <div className="card-body row g-3">
        <div className="col-12"><label className="form-label" htmlFor="nd-title">Tytuł</label><input id="nd-title" className="form-control" required maxLength={1000} value={v.title} onChange={(e) => set("title", e.target.value)} /></div>
        <div className="col-12 col-md-4"><label className="form-label" htmlFor="nd-prop">Wnioskodawca</label><input id="nd-prop" className="form-control" required maxLength={300} value={v.proposer} onChange={(e) => set("proposer", e.target.value)} /></div>
        <div className="col-6 col-md-2"><label className="form-label" htmlFor="nd-date">Data zgłoszenia</label><input id="nd-date" type="date" className="form-control" required value={v.submittedAt} onChange={(e) => set("submittedAt", e.target.value)} /></div>
        <div className="col-6 col-md-3"><label className="form-label" htmlFor="nd-pres">Referent</label><input id="nd-pres" className="form-control" maxLength={300} value={v.presenter} onChange={(e) => set("presenter", e.target.value)} /></div>
        <div className="col-12 col-md-3"><label className="form-label" htmlFor="nd-organ">Organ rozpatrujący</label>
          <select id="nd-organ" className="form-select" value={v.orgUnitId} onChange={(e) => set("orgUnitId", e.target.value)}>{organs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></div>
        {committees.length > 0 && (
          <fieldset className="col-12">
            <legend className="form-label fs-6">Skieruj do komisji</legend>
            <div className="d-flex flex-wrap gap-3">
              {committees.map((c) => (
                <label key={c.id} className="form-check mb-0"><input className="form-check-input" type="checkbox" checked={refer.includes(c.id)} onChange={(e) => setRefer((x) => e.target.checked ? [...x, c.id] : x.filter((y) => y !== c.id))} /> <span className="form-check-label">{c.name}</span></label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="col-12 col-md-6">
          <label className="form-label" htmlFor="nd-print">Druk (skan)</label>
          <input id="nd-print" type="file" className="form-control" accept=".pdf,.docx,.png,.jpg,.jpeg,.webp" onChange={(e) => setPrint(e.target.files?.[0] ?? null)} />
        </div>
        <div className="col-12">
          {!withText ? <button type="button" className="btn btn-sm" onClick={() => setWithText(true)}>Dodaj treść tekstową</button> : <>
            <RichEditor id="nd-content" label="Treść" value={v.content} onChange={(x) => set("content", x)} minHeight={160} />
            <div className="mt-3"><RichEditor id="nd-just" label="Uzasadnienie" value={v.justification} onChange={(x) => set("justification", x)} minHeight={120} /></div>
          </>}
        </div>
        <div className="col-12"><button className="btn btn-primary" disabled={busy}>Zarejestruj i nadaj numer</button></div>
      </div>
    </form>
  );
}

function Resolutions({ organs, term }: { organs: Unit[]; term: string | null }) {
  const [f, setF] = useState<F>({});
  const { rows, qs } = useList<ResRow>("/api/resolutions", f, 0);
  return (
    <>
      <Filters organs={organs} term={term} states={PUBLICATION} f={f} setF={setF} />
      <div className="d-flex justify-content-end mb-2"><ExportButtons register="uchwaly" qs={qs} /></div>
      <div className="card">
        <div className="table-responsive">
          <table className="table table-sm align-middle mb-0">
            <thead><tr><th scope="col">Nr</th><th scope="col">Tytuł</th><th scope="col">Podjęto</th><th scope="col">Posiedzenie</th><th scope="col">Projekt</th><th scope="col">Dokument</th><th scope="col">Publikacja</th></tr></thead>
            <tbody>
              {rows === null && <tr><td colSpan={7} className="text-body-secondary">Wczytywanie…</td></tr>}
              {rows?.length === 0 && <tr><td colSpan={7} className="text-body-secondary">Brak uchwał.</td></tr>}
              {rows?.map((r) => (
                <tr key={r.id}>
                  <td className="text-nowrap fw-semibold"><Link href={`/resolutions/${r.id}`}>{r.number}</Link></td>
                  <td style={{ minWidth: 280 }}><Link href={`/resolutions/${r.id}`} className="text-reset">{r.title}</Link>{r.organ && <div className="small text-body-secondary">{r.organ}</div>}</td>
                  <td className="text-nowrap">{fmt(r.adoptedAt)}</td>
                  <td>{r.meeting ? <Link href={`/meetings/${r.meeting.id}`}>{r.meeting.number ?? r.meeting.name}</Link> : "-"}</td>
                  <td className="text-nowrap">{r.draft ? <Link href={`/resolutions/drafts/${r.draft.id}`}>{r.draft.number}</Link> : "-"}</td>
                  <td className="small">{r.hasSigned ? "podpisany" : r.hasFinal ? "ostateczny" : <span className="text-danger">brak</span>}</td>
                  <td className="text-nowrap">{PUBLICATION[r.publication]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function Numbers({ enabled, organs }: { enabled: boolean; organs: Unit[] }) {
  const [organ, setOrgan] = useState("main");
  const [data, setData] = useState<Record<string, { next: number; period: string }> | null>(null);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [tick, setTick] = useState(0);
  useEffect(() => {
    setData(null);
    fetch(`/api/resolutions/counters?organ=${organ === "main" ? "" : organ}`, { cache: "no-store" }).then(async (r) => { if (r.ok) setData(await r.json()); else await notifyFailure(r); });
  }, [organ, tick]);
  async function save(kind: "DRAFT" | "RESOLUTION") {
    const next = Number(edit[kind]);
    const r = await fetch("/api/resolutions/counters", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, orgUnitId: organ === "main" ? null : organ, next }) });
    if (!r.ok) { await notifyFailure(r); return; }
    notify.success("Zapisano kolejny numer.");
    setEdit((e) => ({ ...e, [kind]: "" })); setTick((t) => t + 1);
  }
  return (
    <div className="card" style={{ maxWidth: 720 }}>
      <div className="card-body d-flex flex-column gap-3">
        <div><label className="form-label" htmlFor="num-organ">Organ</label>
          <select id="num-organ" className="form-select" value={organ} onChange={(e) => setOrgan(e.target.value)}>{organs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></div>
        {(["DRAFT", "RESOLUTION"] as const).map((k) => (
          <div key={k} className="d-flex flex-wrap align-items-end gap-2">
            <div>
              <div className="form-label mb-1">{k === "DRAFT" ? "Kolejny numer projektu" : "Kolejny numer uchwały"} {data?.[k] && <span className="text-body-secondary">({data[k].period})</span>}</div>
              <div className="fs-4 fw-semibold">{data?.[k]?.next ?? "-"}</div>
            </div>
            {enabled && data?.[k] && (
              <>
                <input className="form-control" style={{ width: "8rem" }} type="number" min={1} aria-label={k === "DRAFT" ? "Nowy kolejny numer projektu" : "Nowy kolejny numer uchwały"} value={edit[k] ?? ""} onChange={(e) => setEdit((x) => ({ ...x, [k]: e.target.value }))} />
                <button className="btn" disabled={!edit[k]} onClick={() => save(k)}>Ustaw</button>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
