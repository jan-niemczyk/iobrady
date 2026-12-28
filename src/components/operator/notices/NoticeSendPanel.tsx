"use client";

import { useCallback, useEffect, useState } from "react";
import { ask, notify, notifyFailure } from "@/lib/feedback";
import type { NoticeRecipient } from "@/lib/noticeText";

type Delivery = { id: string; recipientKey: string; name: string; email: string; status: "GENERATED" | "SENT" | "FAILED"; error: string | null; generatedAt: string; sentAt: string | null; firstOpenedAt: string | null; lastOpenedAt: string | null; openCount: number };

const STATUS: Record<Delivery["status"], { label: string; cls: string }> = {
  GENERATED: { label: "Wygenerowano", cls: "text-bg-light border" },
  SENT: { label: "Wysłano", cls: "text-bg-success" },
  FAILED: { label: "Błąd wysyłki", cls: "text-bg-danger" },
};
const dt = (s: string | null) => (s ? new Date(s).toLocaleString("pl-PL", { dateStyle: "short", timeStyle: "short" }) : "");

/** Wysyłka zapisanej wersji zawiadomienia e-mailem i ewidencja: wygenerowanie, wysłanie, błąd, otwarcie. */
export function NoticeSendPanel({ noticeId, meetingNumber, recipients, dirty }: { noticeId: string; meetingNumber: string; recipients: NoticeRecipient[]; dirty: boolean }) {
  const [subject, setSubject] = useState(`Zawiadomienie o posiedzeniu nr ${meetingNumber}`);
  const [body, setBody] = useState("W załączeniu przesyłam zawiadomienie o posiedzeniu.");
  const [rows, setRows] = useState<Delivery[]>([]);
  const [busy, setBusy] = useState(false);
  const withEmail = recipients.filter((r) => r.email).length;

  const load = useCallback(async () => {
    const r = await fetch(`/api/notices/${noticeId}/deliveries`, { cache: "no-store" });
    if (r.ok) setRows((await r.json()).deliveries);
  }, [noticeId]);
  useEffect(() => { load(); }, [load]);

  async function send(keys?: string[]) {
    const n = keys ? keys.length : withEmail;
    if (!(await ask({ title: keys ? "Ponowić wysyłkę?" : `Wysłać zawiadomienie do ${n} adresatów?`, message: "Każdy adresat dostanie osobny dokument imienny (PDF) w załączniku.", confirmLabel: "Wyślij" }))) return;
    setBusy(true);
    const r = await fetch(`/api/notices/${noticeId}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subject, body, keys }) });
    setBusy(false);
    if (!r.ok) { await notifyFailure(r); await load(); return; }
    const d = await r.json();
    if (d.failed) notify.warning(`Wysłano: ${d.sent}, błąd wysyłki: ${d.failed}`);
    else notify.success(`Wysłano: ${d.sent}`, d.withoutEmail ? `Bez adresu e-mail: ${d.withoutEmail}` : undefined);
    await load();
  }

  return (
    <div className="d-flex flex-column gap-3">
      {dirty && <div className="alert alert-warning py-2 mb-0">Wysyłana jest zapisana wersja. Zapisz zmiany przed wysyłką.</div>}
      <div>
        <label className="form-label" htmlFor="ns-subject">Temat wiadomości</label>
        <input id="ns-subject" className="form-control" maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <div>
        <label className="form-label" htmlFor="ns-body">Treść wiadomości</label>
        <textarea id="ns-body" className="form-control" rows={4} maxLength={10000} value={body} onChange={(e) => setBody(e.target.value)} />
      </div>
      <div className="d-flex align-items-center gap-3 flex-wrap">
        <button type="button" className="btn btn-primary" disabled={busy || dirty || !withEmail || !subject.trim() || !body.trim()} onClick={() => send()}>
          {busy ? "Wysyłanie…" : `Wyślij e-mailem (${withEmail})`}
        </button>
        {recipients.length > withEmail && <span className="small text-body-secondary">Bez adresu e-mail: {recipients.length - withEmail}</span>}
      </div>
      {rows.length > 0 && (
        <div className="table-responsive">
          <table className="table table-sm align-middle mb-0">
            <thead><tr><th>Adresat</th><th>E-mail</th><th>Status</th><th>Otwarcie odnośnika</th><th /></tr></thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.id}>
                  <td>{x.name}</td>
                  <td className="small">{x.email}</td>
                  <td>
                    <span className={`badge ${STATUS[x.status].cls}`}>{STATUS[x.status].label}</span>
                    <div className="small text-body-secondary">{x.status === "SENT" ? dt(x.sentAt) : dt(x.generatedAt)}</div>
                    {x.error && <div className="small text-danger">{x.error}</div>}
                  </td>
                  <td className="small">{x.firstOpenedAt ? <>{dt(x.firstOpenedAt)}{x.openCount > 1 ? ` (razem ${x.openCount})` : ""}</> : <span className="text-body-secondary">nie otwarto</span>}</td>
                  <td className="text-end">{x.status === "FAILED" && <button type="button" className="btn btn-sm" disabled={busy || dirty} onClick={() => send([x.recipientKey])}>Ponów</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
