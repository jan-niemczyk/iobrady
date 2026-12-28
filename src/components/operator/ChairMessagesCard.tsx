"use client";

import { useCallback, useEffect, useState } from "react";
import { CardHeader } from "@/components/operator/ui";
import { ask, notifyFailure, readUserError } from "@/lib/feedback";

// Komunikaty obsługi do prowadzącego (rozdz. 10) - strona nadawcy. Widoczne wyłącznie dla nadawcy
// i wskazanych odbiorców; nie trafiają na ekran sali, transmisję, widok publiczny ani do protokołu.

interface Candidate { userId: string; name: string; role: string; online: boolean }
interface Receipt { userId: string; name: string; online: boolean; deliveredAt: string | null; seenAt: string | null; ackAt: string | null; reply: string | null }
interface Sent { id: string; content: string; urgent: boolean; createdAt: string; releasedAt: string | null; revokedKind: string | null; item: string | null; receipts: Receipt[] }

function receiptState(r: Receipt): string {
  if (r.ackAt) return "przyjął";
  if (r.seenAt) return "wyświetlono";
  if (r.deliveredAt) return "dostarczono";
  return "wysłano";
}

export function ChairMessagesCard({ meetingId, agenda }: {
  meetingId: string;
  agenda: { id: string; number: string; title: string; unnumbered?: boolean; status: string }[];
}) {
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [sent, setSent] = useState<Sent[]>([]);
  const [to, setTo] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [urgent, setUrgent] = useState(false);
  const [sound, setSound] = useState(false);
  const [itemId, setItemId] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/meetings/${meetingId}/chair-messages`, { cache: "no-store" });
      if (!r.ok) return;
      const j = await r.json() as { candidates: Candidate[]; sent: Sent[] };
      setCandidates(j.candidates); setSent(j.sent);
    } catch { /* */ }
  }, [meetingId]);
  useEffect(() => { load(); const i = setInterval(load, 4000); return () => clearInterval(i); }, [load]);
  // Jedyny możliwy odbiorca: zaznaczony od razu.
  useEffect(() => { if (candidates.length === 1 && to.length === 0) setTo([candidates[0].userId]); }, [candidates, to.length]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || to.length === 0) return;
    setBusy(true);
    const r = await fetch(`/api/meetings/${meetingId}/chair-messages`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: text.trim(), recipientIds: to, urgent, sound, agendaItemId: itemId || null }),
    });
    setBusy(false);
    if (!r.ok) { notifyFailure("Nie wysłano komunikatu", await readUserError(r)); return; }
    setText(""); setUrgent(false); setSound(false); setItemId("");
    load();
  }
  async function revoke(m: Sent, kind: "WITHDRAWN" | "OUTDATED") {
    if (kind === "WITHDRAWN" && !(await ask({ title: "Wycofać komunikat?", message: m.content, confirmLabel: "Wycofaj" }))) return;
    await fetch(`/api/chair-messages/${m.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revoke: kind }) });
    load();
  }

  if (candidates.length === 0 && sent.length === 0) return null;
  const names = candidates.filter((c) => to.includes(c.userId)).map((c) => c.name);
  return (
    <div className="card">
      <CardHeader title="Do prowadzącego" />
      <div className="card-body d-flex flex-column gap-3">
        <form onSubmit={send} className="d-flex flex-column gap-2">
          <fieldset className="d-flex flex-column gap-1">
            <legend className="form-label small mb-1">Odbiorcy</legend>
            {candidates.map((c) => (
              <label key={c.userId} className="form-check small mb-0">
                <input className="form-check-input" type="checkbox" checked={to.includes(c.userId)}
                  onChange={(e) => setTo((cur) => e.target.checked ? [...cur, c.userId] : cur.filter((x) => x !== c.userId))} />
                <span className="form-check-label">{c.name} <span className="text-body-secondary">({c.role})</span>{!c.online && <span className="text-danger"> - poza aplikacją</span>}</span>
              </label>
            ))}
          </fieldset>
          <textarea className="form-control" rows={2} maxLength={1000} aria-label="Treść komunikatu" placeholder="np. Pozostała poprawka nr 3" value={text} onChange={(e) => setText(e.target.value)} />
          <select className="form-select form-select-sm" aria-label="Pokaż po rozpoczęciu punktu" value={itemId} onChange={(e) => setItemId(e.target.value)}>
            <option value="">Wyślij teraz</option>
            {agenda.filter((a) => a.status !== "COMPLETED" && a.status !== "SKIPPED" && a.status !== "WITHDRAWN").map((a) => (
              <option key={a.id} value={a.id}>Po rozpoczęciu: {a.unnumbered ? a.title.slice(0, 40) : `pkt ${a.number}`}</option>
            ))}
          </select>
          <div className="d-flex flex-wrap gap-3 small">
            <label className="form-check mb-0"><input className="form-check-input" type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> <span className="form-check-label">Pilny</span></label>
            {urgent && <label className="form-check mb-0"><input className="form-check-input" type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} /> <span className="form-check-label">Dźwięk</span></label>}
          </div>
          <button className="btn btn-primary btn-sm" disabled={busy || !text.trim() || to.length === 0}>
            {names.length ? `Wyślij do: ${names.join(", ")}` : "Wybierz odbiorcę"}
          </button>
        </form>

        {sent.length > 0 && (
          <ul className="list-unstyled d-flex flex-column gap-2 mb-0">
            {sent.map((m) => (
              <li key={m.id} className={`border rounded-2 p-2 small${m.urgent && !m.revokedKind ? " border-danger" : ""}`}>
                <div className="d-flex flex-wrap gap-2 text-body-secondary">
                  {m.urgent && <strong className="text-danger">Pilny</strong>}
                  <span>{new Date(m.createdAt).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" })}</span>
                  {m.item && <span>{m.releasedAt ? m.item : `czeka na ${m.item}`}</span>}
                  {m.revokedKind && <strong>{m.revokedKind === "WITHDRAWN" ? "Wycofano" : "Nieaktualny"}</strong>}
                </div>
                <div className="fw-medium" style={{ overflowWrap: "anywhere", textDecoration: m.revokedKind ? "line-through" : undefined }}>{m.content}</div>
                {m.receipts.map((r) => (
                  <div key={r.userId}>
                    {r.name}: {m.releasedAt ? receiptState(r) : "oczekuje"}{!r.online && <span className="text-danger"> - rozłączony</span>}
                    {r.reply && <span className="fw-semibold"> - {r.reply}</span>}
                  </div>
                ))}
                {!m.revokedKind && (
                  <div className="d-flex gap-1 mt-1">
                    <button type="button" className="btn btn-sm" onClick={() => revoke(m, "OUTDATED")}>Nieaktualny</button>
                    <button type="button" className="btn btn-sm" onClick={() => revoke(m, "WITHDRAWN")}>Wycofaj</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
