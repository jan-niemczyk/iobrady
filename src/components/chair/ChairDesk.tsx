"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// Pulpit prowadzącego (rozdz. 10 i 11): komunikaty od obsługi i ściąga bieżącego punktu.
// Prywatne - pobierane z osobnych endpointów, poza kanałem zdarzeń wspólnym dla sali.
// Nie jest nakładką: karta głosowania leży nad nim i nie przejmuje jej skrótów.

interface InboxMessage {
  id: string; content: string; urgent: boolean; sound: boolean; createdAt: string;
  revokedKind: string | null; sender: string; item: string | null;
  seen: boolean; ack: boolean; reply: string | null;
}
interface CheatItem {
  id: string; label: string | null; title: string;
  hints: { id: string; steps: string[]; doneSteps: number[] }[];
}

const QUICK = ["Za chwilę", "Podejdź do mnie"];

function beep() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.value = 880; g.gain.value = 0.08;
    o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.25);
    o.onended = () => ctx.close();
  } catch { /* brak dźwięku nie blokuje komunikatu */ }
}

export function ChairDesk({ meetingId, canManage }: { meetingId: string; canManage: boolean }) {
  const [messages, setMessages] = useState<InboxMessage[]>([]);
  const [cheat, setCheat] = useState<CheatItem[]>([]);
  const [replyFor, setReplyFor] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const beeped = useRef(new Set<string>());

  const loadInbox = useCallback(async () => {
    try {
      const r = await fetch(`/api/meetings/${meetingId}/chair-messages/inbox`, { cache: "no-store" });
      if (!r.ok) return;
      const j = await r.json() as { messages: InboxMessage[] };
      setMessages(j.messages);
      for (const m of j.messages) {
        if (m.urgent && m.sound && !m.seen && !m.revokedKind && !beeped.current.has(m.id)) { beeped.current.add(m.id); beep(); }
      }
    } catch { /* sieć - kolejna próba w następnym cyklu */ }
  }, [meetingId]);
  const loadCheat = useCallback(async () => {
    if (!canManage) return;
    try {
      const r = await fetch(`/api/meetings/${meetingId}/cheatsheet`, { cache: "no-store" });
      if (r.ok) setCheat((await r.json()).items);
    } catch { /* */ }
  }, [meetingId, canManage]);

  useEffect(() => {
    loadInbox(); loadCheat();
    const a = setInterval(loadInbox, 4000);
    const b = setInterval(loadCheat, 10000);
    return () => { clearInterval(a); clearInterval(b); };
  }, [loadInbox, loadCheat]);

  // Wyświetlenie: komunikat był na ekranie przy widocznej karcie przeglądarki.
  useEffect(() => {
    if (document.visibilityState !== "visible") return;
    const unseen = messages.filter((m) => !m.seen && !m.revokedKind);
    for (const m of unseen) fetch(`/api/chair-messages/${m.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seen: true }) });
  }, [messages]);

  async function respond(id: string, body: Record<string, unknown>) {
    await fetch(`/api/chair-messages/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setReplyFor(null); setReplyText("");
    loadInbox();
  }
  async function toggle(memoId: string, step: number) {
    // Od razu na ekranie; serwer potwierdza przy kolejnym odczycie.
    setCheat((cur) => cur.map((it) => ({ ...it, hints: it.hints.map((h) => h.id !== memoId ? h : {
      ...h, doneSteps: h.doneSteps.includes(step) ? h.doneSteps.filter((x) => x !== step) : [...h.doneSteps, step],
    }) })));
    await fetch(`/api/memos/${memoId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toggleStep: step }) });
    loadCheat();
  }

  if (messages.length === 0 && cheat.length === 0) return null;
  return (
    <div className="chair-desk">
      {messages.length > 0 && (
        <section aria-label="Komunikaty od obsługi">
          <h2 className="chair-desk-title">Komunikaty od obsługi</h2>
          <ul className="chair-msgs">
            {messages.map((m) => (
              <li key={m.id} className={`chair-msg${m.urgent && !m.revokedKind ? " is-urgent" : ""}${m.revokedKind ? " is-revoked" : ""}`}>
                <div className="chair-msg-meta">
                  {m.urgent && !m.revokedKind && <strong className="chair-msg-flag">Pilne</strong>}
                  {m.item && <span>{m.item}</span>}
                  <span>{m.sender}, {new Date(m.createdAt).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" })}</span>
                  {m.revokedKind && <strong>{m.revokedKind === "WITHDRAWN" ? "Wycofano" : "Nieaktualny"}</strong>}
                </div>
                <div className="chair-msg-text">{m.content}</div>
                {!m.revokedKind && (
                  <div className="chair-msg-actions">
                    {m.ack ? <span className="chair-msg-done">Przyjęto</span> : (
                      <button type="button" className="chair-btn chair-btn-primary" onClick={() => respond(m.id, { ack: true })}>Przyjąłem</button>
                    )}
                    {QUICK.map((q) => (
                      <button key={q} type="button" className={`chair-btn${m.reply === q ? " is-on" : ""}`} onClick={() => respond(m.id, { reply: q })}>{q}</button>
                    ))}
                    <button type="button" className="chair-btn" onClick={() => { setReplyFor(m.id); setReplyText(""); }}>Odpowiedz</button>
                  </div>
                )}
                {m.reply && !QUICK.includes(m.reply) && <div className="chair-msg-reply">Odpowiedź: {m.reply}</div>}
                {replyFor === m.id && (
                  <form className="chair-msg-form" onSubmit={(e) => { e.preventDefault(); if (replyText.trim()) respond(m.id, { reply: replyText.trim() }); }}>
                    <input aria-label="Odpowiedź" className="chair-input" maxLength={300} value={replyText} onChange={(e) => setReplyText(e.target.value)} autoFocus />
                    <button type="submit" className="chair-btn chair-btn-primary">Wyślij</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {cheat.length > 0 && (
        <section aria-label="Ściąga">
          <h2 className="chair-desk-title">Ściąga</h2>
          {cheat.map((it) => (
            <div key={it.id} className="chair-cheat-item">
              <div className="chair-cheat-head">{it.label ? `${it.label}. ` : ""}{it.title}</div>
              {it.hints.map((h) => (
                <ul key={h.id} className="chair-steps">
                  {h.steps.map((s, k) => (
                    <li key={k}>
                      <label>
                        <input type="checkbox" checked={h.doneSteps.includes(k)} onChange={() => toggle(h.id, k)} />
                        <span className={h.doneSteps.includes(k) ? "is-done" : ""}>{s}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              ))}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
