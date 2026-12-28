"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CardHeader, PageContainer, PageHeader } from "./ui";
import { ask, notify, notifyFailure } from "@/lib/feedback";
import { IconArrowLeft } from "@/components/ui/Icon";
import { EditPresence, resolveConflict } from "./EditPresence";

type Section = { discussion?: string; findings?: string };
type Texts = { intro: string | null; closing: string | null; recorder: string | null; chair: string | null; sections: Record<string, Section> };
type Att = { id: string; number: number; title: string; kind: string; source: string | null; agendaItemIds: string[]; confidential: boolean; fileName: string | null };
type Data = {
  updatedAt: string;
  texts: Texts;
  defaults: { intro: string; closing: string };
  points: { id: string; label: string; title: string; isSubItem: boolean; discussion: string; lead: boolean; votes: string[] }[];
  hasAdhoc: boolean;
  attachments: Att[];
  candidates: { opinions: { id: string; label: string }[]; resolutions: { id: string; label: string; hasDocument: boolean }[]; materials: { id: string; label: string }[] };
  problems: { level: "error" | "warning"; text: string }[];
  versions: { version: number; approvedAt: string; approvedBy: string | null; approvalVoteId: string | null; signed: { fileName: string; at: string | null } | null }[];
  approvalVotes: { id: string; label: string }[];
};

const REF = /\[\[zal:([a-z0-9]+)\]\]/g;
const KIND_LABEL: Record<string, string> = { ATTENDANCE: "dokument iOBRADY", VOTES_REPORT: "dokument iOBRADY", OPINION: "opinia", RESOLUTION: "uchwała", ATTACHMENT: "materiał posiedzenia", REGISTER_FILE: "materiał projektu" };
const dt = (iso: string) => new Date(iso).toLocaleString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Warsaw" });

/** Pole redakcji z wstawianiem odwołania „załącznik nr N do protokołu” (numer śledzi kolejność). */
function RefText({ id, label, value, onChange, placeholder, atts, rows = 4 }: { id: string; label: string; value: string; onChange: (v: string) => void; placeholder?: string; atts: Att[]; rows?: number }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const insert = (aid: string) => {
    const el = ref.current;
    const tok = `[[zal:${aid}]]`;
    const s = el?.selectionStart ?? value.length, e = el?.selectionEnd ?? value.length;
    onChange(value.slice(0, s) + tok + value.slice(e));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(s + tok.length, s + tok.length); });
  };
  const hasRefs = REF.test(value); REF.lastIndex = 0;
  const preview = value.replace(REF, (_m, x: string) => { const a = atts.find((y) => y.id === x); return a ? `«załącznik nr ${a.number} do protokołu»` : "«USUNIĘTY ZAŁĄCZNIK»"; });
  return (
    <div>
      <div className="d-flex align-items-end gap-2 mb-1">
        <label className="form-label mb-0" htmlFor={id}>{label}</label>
        {atts.length > 0 && (
          <div className="dropdown ms-auto">
            <button type="button" className="btn btn-sm dropdown-toggle" data-bs-toggle="dropdown" aria-expanded="false">Odwołanie do załącznika</button>
            <ul className="dropdown-menu dropdown-menu-end">
              {atts.map((a) => <li key={a.id}><button type="button" className="dropdown-item" onClick={() => insert(a.id)}>{a.number}. {a.title}</button></li>)}
            </ul>
          </div>
        )}
      </div>
      <textarea ref={ref} id={id} className="form-control" rows={rows} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      {hasRefs && <div className={`small mt-1 ${preview.includes("USUNIĘTY") ? "text-danger" : "text-body-secondary"}`} style={{ whiteSpace: "pre-wrap" }}>{preview}</div>}
    </div>
  );
}

export function ProtocolEditorClient({ meetingId, meetingNumber, meetingName }: { meetingId: string; meetingNumber: string; meetingName: string }) {
  const [d, setD] = useState<Data | null>(null);
  const [texts, setTexts] = useState<Texts | null>(null);
  const [save, setSave] = useState<"idle" | "dirty" | "saving" | "saved" | "error">("idle");
  const [busy, setBusy] = useState<string | null>(null);
  const [recipient, setRecipient] = useState(false);
  const [openPts, setOpenPts] = useState<string | null>(null);
  const base = `/api/meetings/${meetingId}/protocol`;
  // Wersja, którą edytujemy (kontrola konfliktu przy autozapisie).
  const version = useRef<string | null>(null);
  const force = useRef(false);

  const load = useCallback(async (replaceTexts = false) => {
    const r = await fetch(base, { cache: "no-store" });
    if (!r.ok) { void notifyFailure(r, "Nie udało się wczytać protokołu."); return; }
    const j = (await r.json()) as Data;
    setD(j);
    version.current = j.updatedAt;
    setTexts((t) => (replaceTexts ? j.texts : t ?? j.texts));
  }, [base]);
  useEffect(() => { void load(); }, [load]);

  // Autozapis redakcji.
  useEffect(() => {
    if (save !== "dirty" || !texts) return;
    const h = setTimeout(async () => {
      setSave("saving");
      const r = await fetch(base, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...texts, ...(force.current ? {} : { baseUpdatedAt: version.current }) }) });
      force.current = false;
      const c = await resolveConflict(r);
      if (c === "reload") { await load(true); setSave("idle"); return; }
      if (c === "overwrite") { force.current = true; setSave("dirty"); return; }
      if (c === "keep") { setSave("error"); return; }
      setSave(r.ok ? "saved" : "error");
      if (r.ok) version.current = (await r.json()).updatedAt ?? version.current;
      else void notifyFailure(r, "Nie zapisano zmian.");
    }, 900);
    return () => clearTimeout(h);
  }, [texts, save, base]);

  if (!d || !texts) return <PageContainer><div className="text-body-secondary">Wczytywanie…</div></PageContainer>;
  const atts = d.attachments;
  const set = (patch: Partial<Texts>) => { setTexts({ ...texts, ...patch }); setSave("dirty"); };
  const setSec = (key: string, patch: Section) => set({ sections: { ...texts.sections, [key]: { ...texts.sections[key], ...patch } } });

  async function call(key: string, url: string, init: RequestInit, ok?: string) {
    setBusy(key);
    try {
      const r = await fetch(url, init);
      if (!r.ok) { void notifyFailure(r, "Nie udało się wykonać operacji."); return false; }
      if (ok) notify.success(ok);
      await load();
      return true;
    } finally { setBusy(null); }
  }
  const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const addGen = (source: string, sourceId?: string) => call(`add-${source}`, `${base}/attachments`, json("POST", { kind: "GENERATED", source, sourceId }));
  const addMat = (ref: string) => call("add-mat", `${base}/attachments`, json("POST", { kind: "MATERIAL", ref }));
  const patchAtt = (a: Att, body: object) => call(`att-${a.id}`, `${base}/attachments/${a.id}`, json("PATCH", body));
  async function upload(files: FileList | null) {
    const f = files?.[0]; if (!f) return;
    const fd = new FormData(); fd.append("file", f);
    await call("upload", `${base}/attachments`, { method: "POST", body: fd });
  }
  async function remove(a: Att) {
    const used = [texts!.intro, texts!.closing, ...Object.values(texts!.sections).flatMap((s) => [s.discussion, s.findings])].some((t) => t?.includes(`[[zal:${a.id}]]`));
    const okd = await ask({ title: `Usunąć załącznik nr ${a.number}?`, message: `${a.title}${used ? "\n\nOdwołania do niego w treści zostaną oznaczone do poprawy." : ""}\nKolejne załączniki otrzymają nowe numery.`, confirmLabel: "Usuń", danger: true });
    if (okd) await call(`att-${a.id}`, `${base}/attachments/${a.id}`, { method: "DELETE" });
  }
  async function approve() {
    if (save === "dirty" || save === "saving") { notify.warning("Trwa zapis zmian.", "Spróbuj za chwilę."); return; }
    const okd = await ask({ title: "Zatwierdzić protokół?", message: `Zostanie utrwalona wersja nr ${(d!.versions[0]?.version ?? 0) + 1}: treść, kolejność, numery i tytuły załączników oraz kopie plików. Późniejsze zmiany materiałów nie zmienią tej wersji.`, confirmLabel: "Zatwierdź" });
    if (!okd) return;
    setBusy("approve");
    try {
      const r = await fetch(`${base}/approve`, { method: "POST" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { notify.error(j.error ?? "Nie zatwierdzono.", (j.problems ?? []).filter((p: { level: string }) => p.level === "error").map((p: { text: string }) => p.text).join("\n")); await load(); return; }
      notify.success(`Zatwierdzono wersję nr ${j.version}.`);
      await load();
    } finally { setBusy(null); }
  }
  const exp = (format: string, version?: number) => `${base}/export?format=${format}${version ? `&version=${version}` : ""}${recipient ? "&recipient=1" : ""}`;
  const errors = d.problems.filter((p) => p.level === "error");
  const warnings = d.problems.filter((p) => p.level === "warning");
  const ptLabel = (id: string) => d.points.find((p) => p.id === id)?.label ?? "";

  return (
    <PageContainer size="xl">
      <PageHeader
        kicker={<Link href={`/meetings/${meetingId}`} className="text-decoration-none"><IconArrowLeft /> Posiedzenie nr {meetingNumber}</Link>}
        title="Protokół z posiedzenia"
        description={meetingName}
        actions={<>
          <EditPresence resource={`protocol:${meetingId}`} />
          <span className="small text-body-secondary" aria-live="polite">{save === "saving" ? "Zapisywanie…" : save === "saved" ? "Zapisano" : save === "error" ? "Błąd zapisu" : save === "dirty" ? "Niezapisane zmiany" : ""}</span>
          <div className="dropdown">
            <button type="button" className="btn dropdown-toggle" data-bs-toggle="dropdown" aria-expanded="false">Pobierz projekt</button>
            <ul className="dropdown-menu dropdown-menu-end">
              <li><a className="dropdown-item" href={exp("pdf")}>Protokół ze spisem (PDF)</a></li>
              <li><a className="dropdown-item" href={exp("docx")}>Protokół ze spisem (DOCX)</a></li>
              <li><a className="dropdown-item" href={exp("merged")}>Komplet z załącznikami (PDF)</a></li>
              <li><a className="dropdown-item" href={exp("zip")}>Paczka z oryginałami (ZIP)</a></li>
              <li><hr className="dropdown-divider" /></li>
              <li className="px-3"><label className="form-check mb-0 small"><input type="checkbox" className="form-check-input" checked={recipient} onChange={(e) => setRecipient(e.target.checked)} /> <span className="form-check-label">Dla odbiorcy (bez załączników chronionych)</span></label></li>
            </ul>
          </div>
          <button type="button" className="btn btn-primary" disabled={busy === "approve"} onClick={approve}>{busy === "approve" ? "Zatwierdzanie…" : "Zatwierdź wersję"}</button>
        </>}
      />

      {(errors.length > 0 || warnings.length > 0) && (
        <div className="card mb-4">
          <CardHeader title={`Do poprawy przed zatwierdzeniem (${errors.length})`} tone={errors.length ? "danger" : undefined} />
          <ul className="list-unstyled mb-0 p-3 d-flex flex-column gap-1 small">
            {errors.map((p, i) => <li key={`e${i}`} className="text-danger">{p.text}</li>)}
            {warnings.map((p, i) => <li key={`w${i}`}>{p.text}</li>)}
          </ul>
        </div>
      )}

      <div className="row g-4">
        <div className="col-12 col-xl-8 d-flex flex-column gap-4">
          <div className="card">
            <CardHeader title="Część wstępna" />
            <div className="card-body d-flex flex-column gap-3">
              <RefText id="p-intro" label="Treść" value={texts.intro ?? ""} onChange={(v) => set({ intro: v })} placeholder={d.defaults.intro} atts={atts} />
            </div>
          </div>

          {d.points.map((p) => (
            <div className="card" key={p.id}>
              <CardHeader title={<span>{p.label}{p.label !== p.title ? `. ${p.title}` : ""}</span>} sub={p.votes.length ? p.votes.join("; ") : undefined} />
              <div className="card-body d-flex flex-column gap-3">
                <RefText id={`d-${p.id}`} label="Przebieg dyskusji" value={texts.sections[p.id]?.discussion ?? ""} onChange={(v) => setSec(p.id, { discussion: v })} placeholder={p.discussion} atts={atts} rows={p.lead ? 4 : 2} />
                <RefText id={`f-${p.id}`} label="Ustalenia" value={texts.sections[p.id]?.findings ?? ""} onChange={(v) => setSec(p.id, { findings: v })} atts={atts} rows={2} />
              </div>
            </div>
          ))}

          {d.hasAdhoc && (
            <div className="card">
              <CardHeader title="Poza porządkiem obrad" />
              <div className="card-body d-flex flex-column gap-3">
                <RefText id="d-adhoc" label="Przebieg" value={texts.sections.adhoc?.discussion ?? ""} onChange={(v) => setSec("adhoc", { discussion: v })} atts={atts} rows={2} />
                <RefText id="f-adhoc" label="Ustalenia" value={texts.sections.adhoc?.findings ?? ""} onChange={(v) => setSec("adhoc", { findings: v })} atts={atts} rows={2} />
              </div>
            </div>
          )}

          <div className="card">
            <CardHeader title="Zakończenie i podpisy" />
            <div className="card-body d-flex flex-column gap-3">
              <RefText id="p-closing" label="Treść" value={texts.closing ?? ""} onChange={(v) => set({ closing: v })} placeholder={d.defaults.closing} atts={atts} rows={2} />
              <div className="row g-3">
                <div className="col-md-6"><label className="form-label" htmlFor="p-rec">Protokołował(a)</label><input id="p-rec" className="form-control" value={texts.recorder ?? ""} onChange={(e) => set({ recorder: e.target.value })} /></div>
                <div className="col-md-6"><label className="form-label" htmlFor="p-chair">Przewodniczący(a) obrad</label><input id="p-chair" className="form-control" value={texts.chair ?? ""} onChange={(e) => set({ chair: e.target.value })} /></div>
              </div>
            </div>
          </div>
        </div>

        <div className="col-12 col-xl-4 d-flex flex-column gap-4">
          <div className="card">
            <CardHeader title={`Załączniki (${atts.length})`} />
            <ol className="list-unstyled mb-0">
              {atts.map((a, i) => (
                <li key={a.id} className="border-bottom p-3 d-flex flex-column gap-2">
                  <div className="d-flex gap-2 align-items-start">
                    <span className="fw-semibold pt-1" style={{ minWidth: 26 }}>{a.number}.</span>
                    <input className="form-control form-control-sm" aria-label={`Tytuł załącznika nr ${a.number}`} defaultValue={a.title} key={`${a.id}-${a.title}`}
                      onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== a.title) void patchAtt(a, { title: v }); else e.target.value = a.title; }} />
                  </div>
                  <div className="d-flex flex-wrap align-items-center gap-2 small ps-4 ms-2">
                    <span className="text-body-secondary">{a.source ? KIND_LABEL[a.source] ?? a.source : "plik dodany"}{a.fileName ? `: ${a.fileName}` : ""}</span>
                    {a.agendaItemIds.length > 0 && <span>{a.agendaItemIds.map(ptLabel).filter(Boolean).join(", ")}</span>}
                    {a.confidential && <span className="badge text-bg-light border">chroniony</span>}
                  </div>
                  <div className="d-flex flex-wrap gap-1 ps-4 ms-2">
                    <button type="button" className="btn btn-sm" aria-label={`Przenieś wyżej: ${a.title}`} disabled={i === 0 || !!busy} onClick={() => patchAtt(a, { move: "up" })}>Wyżej</button>
                    <button type="button" className="btn btn-sm" aria-label={`Przenieś niżej: ${a.title}`} disabled={i === atts.length - 1 || !!busy} onClick={() => patchAtt(a, { move: "down" })}>Niżej</button>
                    <button type="button" className="btn btn-sm" aria-expanded={openPts === a.id} onClick={() => setOpenPts(openPts === a.id ? null : a.id)}>Punkty</button>
                    <button type="button" className="btn btn-sm" onClick={() => patchAtt(a, { confidential: !a.confidential })}>{a.confidential ? "Zdejmij ochronę" : "Chroniony"}</button>
                    <button type="button" className="btn btn-sm text-danger ms-auto" onClick={() => remove(a)}>Usuń</button>
                  </div>
                  {openPts === a.id && (
                    <fieldset className="ps-4 ms-2 small">
                      <legend className="visually-hidden">Punkty, których dotyczy załącznik nr {a.number}</legend>
                      {d.points.map((p) => (
                        <label key={p.id} className="form-check mb-0">
                          <input type="checkbox" className="form-check-input" checked={a.agendaItemIds.includes(p.id)}
                            onChange={(e) => patchAtt(a, { agendaItemIds: e.target.checked ? [...a.agendaItemIds, p.id] : a.agendaItemIds.filter((x) => x !== p.id) })} />
                          <span className="form-check-label">{p.label}{p.label !== p.title ? `. ${p.title}` : ""}</span>
                        </label>
                      ))}
                    </fieldset>
                  )}
                </li>
              ))}
            </ol>
            <div className="card-body d-flex flex-column gap-2">
              <div className="d-flex flex-wrap gap-2">
                <button type="button" className="btn btn-sm" disabled={!!busy || atts.some((a) => a.source === "ATTENDANCE")} onClick={() => addGen("ATTENDANCE")}>+ Lista obecności</button>
                <button type="button" className="btn btn-sm" disabled={!!busy || atts.some((a) => a.source === "VOTES_REPORT")} onClick={() => addGen("VOTES_REPORT")}>+ Raport z głosowań</button>
              </div>
              {d.candidates.opinions.length > 0 && (
                <select className="form-select form-select-sm" aria-label="Dodaj opinię komisji" value="" onChange={(e) => e.target.value && addGen("OPINION", e.target.value)}>
                  <option value="">+ Opinia komisji…</option>
                  {d.candidates.opinions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
              )}
              {d.candidates.resolutions.length > 0 && (
                <select className="form-select form-select-sm" aria-label="Dodaj podjętą uchwałę" value="" onChange={(e) => e.target.value && addGen("RESOLUTION", e.target.value)}>
                  <option value="">+ Podjęta uchwała…</option>
                  {d.candidates.resolutions.map((o) => <option key={o.id} value={o.id} disabled={!o.hasDocument}>{o.label}{o.hasDocument ? "" : " (brak dokumentu)"}</option>)}
                </select>
              )}
              {d.candidates.materials.length > 0 && (
                <select className="form-select form-select-sm" aria-label="Dodaj materiał" value="" onChange={(e) => e.target.value && addMat(e.target.value)}>
                  <option value="">+ Materiał posiedzenia lub projektu…</option>
                  {d.candidates.materials.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
              )}
              <label className="btn btn-sm align-self-start mb-0">{busy === "upload" ? "Wgrywanie…" : "+ Własny plik"}
                <input type="file" className="visually-hidden" accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg,.webp" onChange={(e) => { void upload(e.target.files); e.target.value = ""; }} />
              </label>
            </div>
          </div>

          <div className="card">
            <CardHeader title="Wersje zatwierdzone" />
            {d.versions.length === 0 ? <div className="card-body small text-body-secondary">Brak.</div> : (
              <ul className="list-unstyled mb-0">
                {d.versions.map((v) => (
                  <li key={v.version} className="border-bottom p-3 d-flex flex-column gap-2">
                    <div><strong>Wersja {v.version}</strong> <span className="small text-body-secondary">{dt(v.approvedAt)}{v.approvedBy ? `, ${v.approvedBy}` : ""}</span></div>
                    <div className="d-flex flex-wrap gap-1">
                      <a className="btn btn-sm" href={exp("pdf", v.version)}>PDF</a>
                      <a className="btn btn-sm" href={exp("docx", v.version)}>DOCX</a>
                      <a className="btn btn-sm" href={exp("merged", v.version)}>Komplet PDF</a>
                      <a className="btn btn-sm" href={exp("zip", v.version)}>ZIP</a>
                    </div>
                    <select className="form-select form-select-sm" aria-label={`Głosowanie przyjmujące protokół, wersja ${v.version}`} value={v.approvalVoteId ?? ""}
                      onChange={(e) => call(`v-${v.version}`, `${base}/versions/${v.version}`, json("PATCH", { approvalVoteId: e.target.value || null }), "Zapisano powiązanie.")}>
                      <option value="">Bez głosowania przyjmującego</option>
                      {d.approvalVotes.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                    </select>
                    <div className="d-flex flex-wrap align-items-center gap-2 small">
                      {v.signed
                        ? <a href={`${base}/versions/${v.version}/signed`}>Podpisany: {v.signed.fileName}</a>
                        : <span className="text-body-secondary">Bez podpisanego pliku</span>}
                      <label className="btn btn-sm mb-0 ms-auto">{v.signed ? "Zmień" : "Dołącz podpisany"}
                        <input type="file" className="visually-hidden" accept=".pdf" onChange={async (e) => {
                          const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
                          const fd = new FormData(); fd.append("file", f);
                          await call(`s-${v.version}`, `${base}/versions/${v.version}/signed`, { method: "POST", body: fd }, "Dołączono podpisany plik.");
                        }} />
                      </label>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </PageContainer>
  );
}
