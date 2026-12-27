"use client";

import { useCallback, useEffect, useState } from "react";
import { ask, notifyFailure, readUserError } from "@/lib/feedback";

// Ściąga prowadzącego i notatki obsługi przy punkcie (rozdz. 11). Prywatne notatki użytkownika
// prowadzi osobny moduł (AgendaItemNote). Nic z tego nie jest publikowane.

type Kind = "CHAIR_HINT" | "SHARED" | "PROTOCOL" | "SPEECH";
interface Memo {
  id: string; kind: Kind; content: string; steps: string[]; doneSteps: number[];
  speakerName: string | null; isQuote: boolean; author: string; mine: boolean; recipients: string[];
}
const KIND_LABEL: Record<Kind, string> = {
  CHAIR_HINT: "Wskazówki dla prowadzącego",
  SHARED: "Notatka dla obsługi",
  PROTOCOL: "Do protokołu",
  SPEECH: "Zapis wypowiedzi",
};

export function AgendaMemosModal({ item, onClose }: { item: { id: string; number: string; title: string; unnumbered?: boolean }; onClose: () => void }) {
  const [memos, setMemos] = useState<Memo[] | null>(null);
  const [staff, setStaff] = useState<{ id: string; name: string }[]>([]);
  const [kind, setKind] = useState<Kind>("CHAIR_HINT");
  const [content, setContent] = useState("");
  const [to, setTo] = useState<string[]>([]);
  const [speaker, setSpeaker] = useState("");
  const [quote, setQuote] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch(`/api/agenda/${item.id}/memos`, { cache: "no-store" });
    if (!r.ok) return;
    const j = await r.json(); setMemos(j.memos); setStaff(j.staff);
  }, [item.id]);
  useEffect(() => { load(); }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await fetch(`/api/agenda/${item.id}/memos`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, content, recipientIds: to, speakerName: speaker || null, isQuote: quote }),
    });
    setBusy(false);
    if (!r.ok) { notifyFailure("Nie zapisano", await readUserError(r)); return; }
    setContent(""); setSpeaker(""); setQuote(false); setTo([]);
    load();
  }
  async function remove(m: Memo) {
    if (!(await ask({ title: "Usunąć notatkę?", message: m.content.slice(0, 200), confirmLabel: "Usuń", danger: true }))) return;
    await fetch(`/api/memos/${m.id}`, { method: "DELETE" });
    load();
  }

  return (
    <>
      <div className="modal-backdrop show" />
      <div className="modal d-block" tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="memos-title" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="modal-dialog modal-dialog-scrollable modal-lg">
          <div className="modal-content">
            <div className="modal-header">
              <h2 id="memos-title" className="modal-title fs-5">{item.unnumbered ? "" : `Pkt ${item.number}. `}{item.title}</h2>
              <button type="button" className="btn-close" aria-label="Zamknij" onClick={onClose} />
            </div>
            <div className="modal-body d-flex flex-column gap-4">
              {(Object.keys(KIND_LABEL) as Kind[]).map((k) => {
                const list = (memos ?? []).filter((m) => m.kind === k);
                if (list.length === 0) return null;
                return (
                  <section key={k}>
                    <h3 className="fs-6 fw-semibold mb-2">{KIND_LABEL[k]}</h3>
                    <ul className="list-unstyled d-flex flex-column gap-2 mb-0">
                      {list.map((m) => (
                        <li key={m.id} className="border rounded-2 p-2">
                          {m.kind === "SPEECH" && <div className="small fw-semibold">{m.speakerName} - {m.isQuote ? "cytat" : "streszczenie"}</div>}
                          {m.kind === "CHAIR_HINT" ? (
                            <ol className="mb-0 ps-3">{m.steps.map((s, i) => <li key={i} style={m.doneSteps.includes(i) ? { textDecoration: "line-through" } : undefined}>{s}</li>)}</ol>
                          ) : <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{m.kind === "SPEECH" && m.isQuote ? `„${m.content}”` : m.content}</div>}
                          <div className="small text-body-secondary mt-1 d-flex gap-2 align-items-center">
                            <span>{m.author}{m.recipients.length ? ` dla: ${m.recipients.join(", ")}` : ""}</span>
                            {m.mine && <button type="button" className="btn btn-sm ms-auto" onClick={() => remove(m)}>Usuń</button>}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}

              <form onSubmit={add} className="d-flex flex-column gap-2 border-top pt-3">
                <select className="form-select" aria-label="Rodzaj" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
                  {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                </select>
                {kind === "SPEECH" && (
                  <div className="d-flex flex-wrap gap-3 align-items-center">
                    <input className="form-control" style={{ flex: "1 1 14rem" }} aria-label="Autor wypowiedzi" placeholder="Autor wypowiedzi" value={speaker} onChange={(e) => setSpeaker(e.target.value)} />
                    <label className="form-check mb-0"><input className="form-check-input" type="checkbox" checked={quote} onChange={(e) => setQuote(e.target.checked)} /> <span className="form-check-label">Cytat</span></label>
                  </div>
                )}
                {kind === "SHARED" && (
                  <fieldset className="d-flex flex-wrap gap-3">
                    <legend className="form-label small mb-1">Dla</legend>
                    {staff.map((u) => (
                      <label key={u.id} className="form-check mb-0">
                        <input className="form-check-input" type="checkbox" checked={to.includes(u.id)} onChange={(e) => setTo((c) => e.target.checked ? [...c, u.id] : c.filter((x) => x !== u.id))} />
                        <span className="form-check-label">{u.name}</span>
                      </label>
                    ))}
                  </fieldset>
                )}
                <textarea className="form-control" rows={kind === "CHAIR_HINT" ? 4 : 3} maxLength={5000} aria-label="Treść"
                  placeholder={kind === "CHAIR_HINT" ? "Jedna czynność w wierszu" : undefined}
                  value={content} onChange={(e) => setContent(e.target.value)} />
                <div><button className="btn btn-primary" disabled={busy || !content.trim() || (kind === "SHARED" && to.length === 0) || (kind === "SPEECH" && !speaker.trim())}>Dodaj</button></div>
              </form>
            </div>
            <div className="modal-footer"><button className="btn" onClick={onClose}>Zamknij</button></div>
          </div>
        </div>
      </div>
    </>
  );
}
