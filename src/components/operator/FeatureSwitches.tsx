"use client";

import { useState } from "react";
import { FEATURES, type FeatureDef, type FeatureKey, type FeatureMap } from "@/lib/featureCatalog";
import { ask, notify, notifyFailure } from "@/lib/feedback";
import { CardHeader } from "@/components/operator/ui";

export interface FeatureState { features: FeatureMap; pending: FeatureKey[] }

/** Stan przełączników modułów i opcji wspólny dla kart ustawień; zapis od razu (bez przycisku „Zapisz”). */
export function useFeatureState(initial: FeatureState) {
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState<FeatureKey | null>(null);
  async function toggle(def: FeatureDef, enabled: boolean) {
    if (!enabled && !(await ask({
      title: `Wyłączyć: ${def.name}?`,
      message: "Dane i historia zostaną zachowane. Ponowne włączenie przywraca dostęp bez powtarzania wysyłek i publikacji.",
      confirmLabel: "Wyłącz",
    }))) return;
    setBusy(def.key as FeatureKey);
    const r = await fetch("/api/settings/features", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: def.key, enabled }) });
    setBusy(null);
    if (!r.ok) { await notifyFailure(r); return; }
    const d = await r.json();
    setState({ features: d.features, pending: d.pending });
    if (d.pendingDisable) notify.info("Wyłączenie po zakończeniu procedury", `Trwające głosowania: ${d.activeCount}.`);
    else notify.success(enabled ? `Włączono: ${def.name}.` : `Wyłączono: ${def.name}.`);
  }
  return { state, busy, toggle };
}

type Ctl = ReturnType<typeof useFeatureState>;

function Switch({ def, ctl }: { def: FeatureDef; ctl: Ctl }) {
  const key = def.key as FeatureKey;
  const on = ctl.state.features[key];
  const pending = ctl.state.pending.includes(key);
  return (
    <div className="form-check form-switch mb-0">
      <input className="form-check-input" type="checkbox" role="switch" id={`feat-${key}`} checked={on && !pending}
        disabled={ctl.busy === key} onChange={(e) => ctl.toggle(def, e.target.checked)} />
      <label className="form-check-label fw-semibold" htmlFor={`feat-${key}`}>{def.name}</label>
      <div className="form-text mt-0">{def.effect}</div>
      {pending && <div className="small text-warning-emphasis mt-1" role="status">Wyłączenie po zakończeniu trwającego głosowania.</div>}
    </div>
  );
}

/** Karta „Moduły”: działające moduły z katalogu; konfiguracja modułu pod przełącznikiem, gdy włączony. */
export function ModulesPanel({ ctl, config }: { ctl: Ctl; config: Partial<Record<FeatureKey, React.ReactNode>> }) {
  const modules = (FEATURES as readonly FeatureDef[]).filter((f) => f.kind === "MODULE" && f.status === "active");
  return (
    <section className="card">
      <CardHeader title="Moduły" />
      <ul className="list-group list-group-flush">
        {modules.map((def) => {
          const key = def.key as FeatureKey;
          const extra = config[key];
          return (
            <li key={key} className="list-group-item py-3" data-feature={key}>
              <Switch def={def} ctl={ctl} />
              {ctl.state.features[key] && (extra || def.config) && (
                <div className="mt-3 ms-md-4">
                  {extra}
                  {!extra && def.config && <a className="btn btn-sm" href={def.config.href}>{def.config.label}</a>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Opcje globalne jednego działu ustawień (np. „Obrady”, „Ekran sali”). */
export function OptionSwitches({ ctl, section, title }: { ctl: Ctl; section: "session" | "screen"; title: string }) {
  const opts = (FEATURES as readonly FeatureDef[]).filter((f) => f.kind === "OPTION" && f.status === "active" && f.section === section);
  if (opts.length === 0) return null;
  return (
    <section className="card">
      <CardHeader title={title} />
      <div className="card-body d-flex flex-column gap-3">
        {opts.map((def) => <Switch key={def.key} def={def} ctl={ctl} />)}
      </div>
    </section>
  );
}
