"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CardHeader, PageContainer, PageHeader } from "../ui";
import { ask, notify, notifyFailure } from "@/lib/feedback";
import { NumberCard } from "./DraftDetailClient";
import { PUBLICATION } from "./RegistersClient";

type Res = {
  id: string; number: string; seq: number; title: string; adoptedAt: string; organ: string; publication: string; publishedAt: string | null; publicationRef: string | null;
  draft: { id: string; number: string; title: string } | null; meeting: { id: string; name: string; number: string | null } | null;
  vote: { id: string; number: number | null; title: string; yes: number | null; no: number | null; abstain: number | null; passed: boolean | null; item: string | null } | null;
  files: { id: string; role: string; fileName: string; sizeBytes: number; createdAt: string }[];
  numberLog: { oldNumber: string; newNumber: string; reason: string; createdAt: string }[];
};
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw" }) : "-");
const ROLE: [string, string][] = [["FINAL", "Ostateczny dokument"], ["SIGNED", "Podpisany plik"], ["ATTACHMENT", "Załączniki"]];

export function ResolutionDetailClient({ id, enabled }: { id: string; enabled: boolean }) {
  const [r, setR] = useState<Res | null>(null);
  const [ref, setRef] = useState("");
  const load = useCallback(async () => {
    const x = await fetch(`/api/resolutions/${id}`, { cache: "no-store" });
    if (!x.ok) { await notifyFailure(x); return; }
    const j = await x.json(); setR(j); setRef(j.publicationRef ?? "");
  }, [id]);
  useEffect(() => { load(); }, [load]);
  async function patch(body: unknown, ok: string) {
    const x = await fetch(`/api/resolutions/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!x.ok) { await notifyFailure(x); return; }
    notify.success(ok); load();
  }
  async function upload(role: string, file: File) {
    const fd = new FormData(); fd.append("file", file); fd.append("role", role);
    const x = await fetch(`/api/resolutions/${id}/files`, { method: "POST", body: fd });
    if (!x.ok) { await notifyFailure(x); return; }
    load();
  }
  if (!r) return <PageContainer><p className="text-body-secondary">Wczytywanie…</p></PageContainer>;
  return (
    <PageContainer size="lg">
      <PageHeader kicker={<><Link href="/resolutions">Uchwały</Link> - uchwała nr {r.number}</>} title={r.title} />
      <div className="row g-3">
        <div className="col-12 col-lg-7 d-flex flex-column gap-3">
          <div className="card">
            <CardHeader title="Dane uchwały" />
            <div className="card-body">
              <dl className="row mb-0 small">
                <dt className="col-sm-4">Organ</dt><dd className="col-sm-8">{r.organ}</dd>
                <dt className="col-sm-4">Data podjęcia</dt><dd className="col-sm-8">{fmt(r.adoptedAt)}</dd>
                <dt className="col-sm-4">Posiedzenie</dt><dd className="col-sm-8">{r.meeting ? <Link href={`/meetings/${r.meeting.id}`}>{r.meeting.number ? `${r.meeting.number} - ` : ""}{r.meeting.name}</Link> : "-"}</dd>
                <dt className="col-sm-4">Projekt</dt><dd className="col-sm-8">{r.draft ? <Link href={`/resolutions/drafts/${r.draft.id}`}>nr {r.draft.number}</Link> : "-"}</dd>
                <dt className="col-sm-4">Głosowanie</dt>
                <dd className="col-sm-8">{r.vote ? <>nr {r.vote.number}{r.vote.item ? `, ${r.vote.item}` : ""}: za {r.vote.yes ?? 0}, przeciw {r.vote.no ?? 0}, wstrzymało się {r.vote.abstain ?? 0} - {r.vote.passed ? "przyjęto" : "odrzucono"}</> : "-"}</dd>
              </dl>
            </div>
          </div>
          <div className="card">
            <CardHeader title="Publikacja" />
            <div className="card-body d-flex flex-column gap-2">
              <div>Stan: <strong>{PUBLICATION[r.publication]}</strong>{r.publishedAt ? ` (${fmt(r.publishedAt)})` : ""}</div>
              {enabled && (
                <div className="d-flex flex-wrap gap-2 align-items-center">
                  <input className="form-control form-control-sm" style={{ maxWidth: 320 }} aria-label="Miejsce publikacji" placeholder="np. Dz. Urz. Woj. poz. 1234" maxLength={300} value={ref} onChange={(e) => setRef(e.target.value)} />
                  {r.publication !== "SUBMITTED" && <button className="btn btn-sm" onClick={() => patch({ publication: "SUBMITTED", publicationRef: ref || null }, "Oznaczono przekazanie do publikacji.")}>Przekazana do publikacji</button>}
                  {r.publication !== "PUBLISHED" && <button className="btn btn-sm btn-primary" onClick={() => patch({ publication: "PUBLISHED", publicationRef: ref || null }, "Oznaczono publikację.")}>Opublikowana</button>}
                  {r.publication !== "UNPUBLISHED" && <button className="btn btn-sm" onClick={async () => { if (await ask({ title: "Cofnąć stan publikacji?", message: `Uchwała nr ${r.number}`, confirmLabel: "Cofnij" })) patch({ publication: "UNPUBLISHED" }, "Cofnięto stan publikacji."); }}>Nieopublikowana</button>}
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="col-12 col-lg-5 d-flex flex-column gap-3">
          {ROLE.map(([role, label]) => {
            const list = r.files.filter((f) => f.role === role);
            return (
              <div key={role} className="card">
                <CardHeader title={label} />
                <ul className="list-group list-group-flush">
                  {list.length === 0 && <li className="list-group-item small text-body-secondary">Brak.</li>}
                  {list.map((f) => (
                    <li key={f.id} className="list-group-item small d-flex gap-2 align-items-center">
                      <a href={`/api/register-files/${f.id}`} className="text-break">{f.fileName}</a>
                      <span className="text-body-secondary">{fmt(f.createdAt)}</span>
                      {enabled && <button className="btn btn-sm ms-auto" onClick={async () => {
                        if (!(await ask({ title: "Usunąć plik?", message: f.fileName, confirmLabel: "Usuń", danger: true }))) return;
                        const x = await fetch(`/api/register-files/${f.id}`, { method: "DELETE" }); if (!x.ok) await notifyFailure(x); load();
                      }}>Usuń</button>}
                    </li>
                  ))}
                </ul>
                {enabled && <div className="card-body"><label className="btn btn-sm mb-0">Dodaj plik<input type="file" hidden accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg,.webp" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(role, f); e.target.value = ""; }} /></label></div>}
              </div>
            );
          })}
          <NumberCard number={r.number} seq={r.seq} log={r.numberLog} enabled={enabled} onChange={(seq, reason) => patch({ number: { seq, reason } }, "Zmieniono numer.")} />
        </div>
      </div>
    </PageContainer>
  );
}
