"use client";

import { useEffect, useState } from "react";
import { ask, notify, notifyFailure } from "@/lib/feedback";

type Status = { enabled: boolean; enabledAt: string | null; required: boolean; recoveryLeft: number };

/** Weryfikacja dwuetapowa (TOTP) własnego konta: włączenie, kody odzyskiwania, wyłączenie. */
export function TwoFactorSettings({ prompt }: { prompt: boolean }) {
  const [st, setSt] = useState<Status | null>(null);
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"" | "recovery" | "disable">("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const r = await fetch("/api/account/2fa", { cache: "no-store" });
    if (r.ok) setSt(await r.json());
  }
  useEffect(() => { load(); }, []);

  async function post(body: object) {
    setBusy(true);
    const r = await fetch("/api/account/2fa", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setBusy(false);
    if (!r.ok) { await notifyFailure(r); return null; }
    return r.json();
  }
  async function start() {
    const d = await post({ action: "start" });
    if (d) { setSetup({ secret: d.secret, qr: d.qr }); setCode(""); }
  }
  async function confirm() {
    const d = await post({ action: "confirm", code });
    if (!d) return;
    setSetup(null); setCode(""); setCodes(d.recoveryCodes);
    notify.success("Włączono weryfikację dwuetapową");
    await load();
  }
  async function newCodes() {
    const d = await post({ action: "recovery", code });
    if (!d) return;
    setCode(""); setMode(""); setCodes(d.recoveryCodes);
    await load();
  }
  async function disable() {
    if (!(await ask({ title: "Wyłączyć weryfikację dwuetapową?", message: "Do logowania wystarczy wtedy samo hasło.", confirmLabel: "Wyłącz", danger: true }))) return;
    const d = await post({ action: "disable", code, password });
    if (!d) return;
    setCode(""); setPassword(""); setMode("");
    notify.success("Wyłączono weryfikację dwuetapową");
    await load();
  }
  function finishCodes() {
    setCodes(null);
    // Po wymuszonej konfiguracji odblokowuje się reszta aplikacji.
    if (prompt) window.location.href = "/";
  }

  if (!st) return null;
  if (codes) {
    return (
      <div className="d-flex flex-column gap-2">
        <div className="fw-medium">Kody odzyskiwania</div>
        <div className="small">Każdy kod działa jeden raz, gdy nie masz dostępu do aplikacji. Zapisz je teraz - nie będą pokazane ponownie.</div>
        <pre className="border rounded-2 p-2 mb-0 small" aria-label="Kody odzyskiwania">{codes.join("\n")}</pre>
        <div className="d-flex gap-2">
          <button type="button" className="btn btn-sm" onClick={() => navigator.clipboard.writeText(codes.join("\n")).then(() => notify.success("Skopiowano kody"), () => {})}>Kopiuj</button>
          <button type="button" className="btn btn-sm btn-primary" onClick={finishCodes}>Zapisano kody</button>
        </div>
      </div>
    );
  }
  if (!st.enabled) {
    return (
      <div className="d-flex flex-column gap-2">
        {prompt && st.required && <div className="alert alert-warning py-2 small mb-0">Weryfikacja dwuetapowa jest wymagana dla tego konta.</div>}
        {!setup ? (
          <div><button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={start}>Włącz weryfikację dwuetapową</button></div>
        ) : (
          <>
            <div className="small">Zeskanuj kod w aplikacji uwierzytelniającej i wpisz wyświetlony kod.</div>
            <div className="bg-white p-2 border rounded-2 align-self-start" style={{ width: 200 }} dangerouslySetInnerHTML={{ __html: setup.qr }} />
            <div className="small">Klucz do wpisania ręcznie: <code style={{ wordBreak: "break-all" }}>{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code></div>
            <div className="d-flex gap-2 align-items-end">
              <div>
                <label className="form-label small mb-1" htmlFor="tf-code">Kod</label>
                <input id="tf-code" className="form-control form-control-sm" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
              </div>
              <button type="button" className="btn btn-sm btn-primary" disabled={busy || code.length !== 6} onClick={confirm}>Potwierdź</button>
              <button type="button" className="btn btn-sm" onClick={() => setSetup(null)}>Anuluj</button>
            </div>
          </>
        )}
      </div>
    );
  }
  return (
    <div className="d-flex flex-column gap-2">
      <div className="small">Włączona{st.enabledAt ? ` od ${new Date(st.enabledAt).toLocaleDateString("pl-PL")}` : ""}. Pozostałe kody odzyskiwania: {st.recoveryLeft}{st.required ? ". Wymagana dla tego konta." : "."}</div>
      {mode === "" ? (
        <div className="d-flex gap-2">
          <button type="button" className="btn btn-sm" onClick={() => setMode("recovery")}>Nowe kody odzyskiwania</button>
          {!st.required && <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => setMode("disable")}>Wyłącz</button>}
        </div>
      ) : (
        <div className="d-flex flex-wrap gap-2 align-items-end">
          <div>
            <label className="form-label small mb-1" htmlFor="tf-code2">Kod z aplikacji</label>
            <input id="tf-code2" className="form-control form-control-sm" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          </div>
          {mode === "disable" && (
            <div>
              <label className="form-label small mb-1" htmlFor="tf-pass">Hasło</label>
              <input id="tf-pass" type="password" className="form-control form-control-sm" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
          )}
          <button type="button" className={`btn btn-sm ${mode === "disable" ? "btn-danger" : "btn-primary"}`} disabled={busy || code.length !== 6 || (mode === "disable" && !password)} onClick={mode === "disable" ? disable : newCodes}>
            {mode === "disable" ? "Wyłącz" : "Utwórz nowe kody"}
          </button>
          <button type="button" className="btn btn-sm" onClick={() => { setMode(""); setCode(""); setPassword(""); }}>Anuluj</button>
        </div>
      )}
    </div>
  );
}
