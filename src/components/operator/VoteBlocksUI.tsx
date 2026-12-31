"use client";

import { useMemo, useState } from "react";
import { Modal } from "@/components/operator/Modal";
import { ask, notify, notifyFailure } from "@/lib/feedback";

/** Minimalny opis pozycji potrzebny w planerze bloków (podzbiór stanu panelu). */
export interface BlockVote {
  id: string;
  title: string;
  number: number | null;
  status: string;
  type: string;
  visibility: string;
  agendaItemId: string | null;
  seriesId?: string | null;
  seriesPos?: number | null;
  scope: string | null;
  pinRequired?: boolean;
  boothMode?: boolean;
  pollMode?: boolean;
  minSelections?: number | null;
  maxSelections?: number | null;
  options: { label: string; positionNumber?: string | null; description?: string | null }[];
  irrelevance?: { manual: string | null; causes: { sourceNumber: number | null; sourceTitle: string; outcome: string }[]; conflict: boolean; links: { adopted: string[]; rejected: string[]; note: string | null } | null };
}
export interface BlockInfo { id: string; title: string; kind: string; state?: string; reorderUnlocked?: boolean; description?: string | null }
type AgendaRef = { id: string; number: string; title: string; unnumbered?: boolean };

async function send(method: string, url: string, body?: unknown) {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) { await notifyFailure(r); return null; }
  return r.json().catch(() => ({}));
}

export const BLOCK_STATE_LABEL: Record<string, string> = { PREPARED: "przygotowany", ACTIVE: "prowadzony", PAUSED: "wstrzymany", FINISHED: "zakończony" };

/** Przyciski prowadzenia bloku: rozpoczęcie, wstrzymanie, wznowienie, zakończenie (bez zmiany punktów). */
export function BlockStateButtons({ block, onDone }: { block: BlockInfo; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const run = async (action: string, msg: string) => {
    setBusy(true);
    const r = await send("POST", `/api/vote-series/${block.id}/state`, { action });
    setBusy(false);
    if (r) { notify.success(msg); onDone(); }
  };
  const st = block.state ?? "PREPARED";
  return (
    <>
      {st === "PREPARED" && <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => run("start", "Rozpoczęto blok.")}>Rozpocznij blok</button>}
      {st === "ACTIVE" && <button className="btn btn-sm" disabled={busy} onClick={() => run("pause", "Wstrzymano blok.")}>Wstrzymaj</button>}
      {(st === "PAUSED" || st === "FINISHED") && <button className="btn btn-sm" disabled={busy} onClick={() => run("resume", "Wznowiono blok.")}>Wznów</button>}
      {(st === "ACTIVE" || st === "PAUSED") && <button className="btn btn-sm" disabled={busy} onClick={() => run("finish", "Zakończono blok.")}>Zakończ blok</button>}
    </>
  );
}

/** Przeniesienie pozycji: przed/po pozycji, na miejsce, do innego bloku albo poza blok. */
export function MoveModal({ vote, blocks, votesOf, onClose, onDone }: {
  vote: BlockVote; blocks: BlockInfo[]; votesOf: (seriesId: string) => BlockVote[]; onClose: () => void; onDone: () => void;
}) {
  const [target, setTarget] = useState(vote.seriesId ?? "");
  const [where, setWhere] = useState<"before" | "after" | "at">("after");
  const others = target ? votesOf(target).filter((v) => v.id !== vote.id) : [];
  const [ref, setRef] = useState(others[others.length - 1]?.id ?? "");
  const [pos, setPos] = useState("1");
  const [busy, setBusy] = useState(false);
  async function save() {
    let index = others.length;
    if (where === "at") index = Math.max(0, (parseInt(pos, 10) || 1) - 1);
    else if (ref) { const i = others.findIndex((v) => v.id === ref); index = where === "before" ? i : i + 1; }
    setBusy(true);
    const r = await send("POST", `/api/vote-series/${vote.seriesId}/items`, { action: "move", voteId: vote.id, toSeriesId: target || null, index });
    setBusy(false);
    if (r) { notify.success("Przeniesiono pozycję."); onDone(); }
  }
  return (
    <Modal title="Przenieś pozycję" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn btn-primary" disabled={busy} onClick={save}>Przenieś</button></>}>
      <div className="d-flex flex-column gap-3">
        <div className="fw-medium" style={{ overflowWrap: "anywhere" }}>{vote.title}</div>
        <div>
          <label className="form-label" htmlFor="mv-block">Blok</label>
          <select id="mv-block" className="form-select" value={target} onChange={(e) => { setTarget(e.target.value); setRef(""); }}>
            {blocks.filter((b) => b.kind === "SERIES").map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
            <option value="">poza blokiem</option>
          </select>
        </div>
        {target && (
          <div className="row g-2">
            <div className="col-12 col-md-4">
              <label className="form-label" htmlFor="mv-where">Miejsce</label>
              <select id="mv-where" className="form-select" value={where} onChange={(e) => setWhere(e.target.value as typeof where)}>
                <option value="before">przed</option>
                <option value="after">po</option>
                <option value="at">na pozycji</option>
              </select>
            </div>
            <div className="col-12 col-md-8">
              {where === "at" ? (
                <><label className="form-label" htmlFor="mv-pos">Pozycja</label>
                  <input id="mv-pos" type="number" min={1} max={others.length + 1} className="form-control" value={pos} onChange={(e) => setPos(e.target.value)} /></>
              ) : (
                <><label className="form-label" htmlFor="mv-ref">Pozycja odniesienia</label>
                  <select id="mv-ref" className="form-select" value={ref} onChange={(e) => setRef(e.target.value)}>
                    <option value="">{where === "before" ? "początek bloku" : "koniec bloku"}</option>
                    {others.map((v, i) => <option key={v.id} value={v.id}>{i + 1}. {v.title}</option>)}
                  </select></>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Hurtowa zmiana ustawień przygotowanych pozycji bloku. */
export function BulkSettingsModal({ block, onClose, onDone }: { block: BlockInfo; onClose: () => void; onDone: () => void }) {
  const [visibility, setVisibility] = useState("");
  const [kind, setKind] = useState("");
  const [base, setBase] = useState("");
  const [fvf, setFvf] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    const body: Record<string, unknown> = {};
    if (visibility) body.visibility = visibility;
    if (kind) body.majorityKind = kind;
    if (base) body.majorityBase = base;
    if (fvf) body.firstVoteFinal = fvf === "global" ? null : fvf === "yes";
    setBusy(true);
    const r = await send("POST", `/api/vote-series/${block.id}/bulk`, body);
    setBusy(false);
    if (r) { notify.success(`Zmieniono ustawienia: ${r.changed} poz.`); onDone(); }
  }
  const sel = (id: string, label: string, value: string, set: (v: string) => void, opts: [string, string][]) => (
    <div className="col-12 col-md-6">
      <label className="form-label" htmlFor={id}>{label}</label>
      <select id={id} className="form-select" value={value} onChange={(e) => set(e.target.value)}>
        <option value="">bez zmian</option>
        {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
  return (
    <Modal title={`Ustawienia pozycji: ${block.title}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn btn-primary" disabled={busy || !(visibility || kind || base || fvf)} onClick={save}>Zastosuj</button></>}>
      <div className="row g-3">
        {sel("bk-vis", "Jawność", visibility, setVisibility, [["OPEN", "jawne"], ["SECRET", "tajne"]])}
        {sel("bk-kind", "Większość", kind, setKind, [["SIMPLE", "zwykła"], ["ABSOLUTE", "bezwzględna"], ["QUALIFIED_TWO_THIRDS", "kwalifikowana 2/3"], ["QUALIFIED_THREE_FIFTHS", "kwalifikowana 3/5"]])}
        {sel("bk-base", "Podstawa", base, setBase, [["OF_VOTERS", "głosujących"], ["OF_PRESENT", "obecnych"], ["OF_FULL_BODY", "pełnego składu"]])}
        {sel("bk-fvf", "Pierwszy głos ważny", fvf, setFvf, [["global", "według ustawień"], ["yes", "tak"], ["no", "nie"]])}
      </div>
    </Modal>
  );
}

/** Podgląd karty uczestnika dla przygotowanej pozycji (bez wysyłania do uczestników). */
export function CardPreviewModal({ vote, onClose }: { vote: BlockVote; onClose: () => void }) {
  return (
    <Modal title="Podgląd karty" onClose={onClose} footer={<button className="btn" onClick={onClose}>Zamknij</button>}>
      <div className="border rounded p-3 d-flex flex-column gap-2" aria-label="Karta do głosowania">
        <div className="small text-body-secondary">{vote.visibility === "SECRET" ? "Głosowanie tajne" : "Głosowanie jawne"}{vote.scope ? ` - ${vote.scope}` : ""}{vote.pinRequired ? " - wymagany PIN" : ""}{vote.boothMode ? " - tryb kotarkowy" : ""}</div>
        <div className="fw-semibold fs-5" style={{ overflowWrap: "anywhere" }}>{vote.title}</div>
        {vote.type === "STANDARD" && (
          <div className="d-flex gap-2 flex-wrap">{["Za", "Przeciw", "Wstrzymuję się"].map((l) => <span key={l} className="btn btn-outline-secondary disabled">{l}</span>)}</div>
        )}
        {vote.type === "QUORUM" && <span className="btn btn-outline-secondary disabled align-self-start">Obecny</span>}
        {vote.type === "LIST" && (
          <>
            <div className="small">Wybierz {vote.minSelections ?? 1}{vote.maxSelections != null && vote.maxSelections !== vote.minSelections ? ` - ${vote.maxSelections}` : ""}</div>
            <ul className="list-unstyled mb-0">{vote.options.map((o, i) => <li key={i}><label className="form-check"><input type="checkbox" className="form-check-input" disabled /> <span className="form-check-label">{o.label}</span></label></li>)}</ul>
          </>
        )}
        {vote.type === "PACKAGE" && (
          <ul className="list-unstyled mb-0 d-flex flex-column gap-2">{vote.options.map((o, i) => (
            <li key={i}><div>{o.positionNumber ? `${o.positionNumber}. ` : ""}{o.label}</div>{o.description && <div className="small text-body-secondary">{o.description}</div>}
              <div className="d-flex gap-1 mt-1">{["Za", "Przeciw", "Wstrzymuję się"].map((l) => <span key={l} className="btn btn-sm btn-outline-secondary disabled">{l}</span>)}</div></li>
          ))}</ul>
        )}
      </div>
    </Modal>
  );
}

/**
 * Zwinięta sekcja „Bezprzedmiotowość” w edycji pozycji: dwie listy z wyszukiwaniem i wielokrotnym
 * wyborem, cały punkt jednym działaniem, najpierw własny punkt i blok. Uwaga widoczna tylko dla operatora.
 */
export function IrrelevanceSection({ vote, votes, agenda, onSaved }: { vote: BlockVote; votes: BlockVote[]; agenda: AgendaRef[]; onSaved: () => void }) {
  const init = vote.irrelevance?.links;
  const [adopted, setAdopted] = useState<string[]>(init?.adopted ?? []);
  const [rejected, setRejected] = useState<string[]>(init?.rejected ?? []);
  const [note, setNote] = useState(init?.note ?? "");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const item = (id: string | null) => agenda.find((a) => a.id === id);
  const itemLabel = (id: string | null) => { const a = item(id); return a ? (a.unnumbered || !a.number ? a.title : `Pkt ${a.number}`) : "ad hoc"; };
  // Kandydaci: przygotowane pozycje tego posiedzenia (oraz już wskazane), najpierw własny punkt i blok.
  const cands = useMemo(() => {
    const rank = (v: BlockVote) => (v.agendaItemId && v.agendaItemId === vote.agendaItemId ? 0 : v.seriesId && v.seriesId === vote.seriesId ? 1 : 2);
    return votes
      .filter((v) => v.id !== vote.id && (["READY", "DRAFT", "IRRELEVANT"].includes(v.status) || adopted.includes(v.id) || rejected.includes(v.id)))
      .sort((a, b) => rank(a) - rank(b) || (agenda.findIndex((x) => x.id === a.agendaItemId) - agenda.findIndex((x) => x.id === b.agendaItemId)) || (a.seriesPos ?? 0) - (b.seriesPos ?? 0));
  }, [votes, vote, agenda, adopted, rejected]);
  const shown = cands.filter((v) => !q.trim() || `${v.title} ${itemLabel(v.agendaItemId)}`.toLowerCase().includes(q.trim().toLowerCase()));
  const items = [...new Set(shown.map((v) => v.agendaItemId).filter((x): x is string => !!x))];
  const toggle = (list: string[], set: (x: string[]) => void, other: string[], setOther: (x: string[]) => void, id: string, on: boolean) => {
    set(on ? [...new Set([...list, id])] : list.filter((x) => x !== id));
    if (on) setOther(other.filter((x) => x !== id));
  };
  async function save() {
    setBusy(true);
    const r = await send("PUT", `/api/votes/${vote.id}/irrelevance`, { adopted, rejected, note: note.trim() || null });
    setBusy(false);
    if (r) { notify.success("Zapisano powiązania."); onSaved(); }
  }
  const list = (label: string, sel: string[], set: (x: string[]) => void, other: string[], setOther: (x: string[]) => void, key: string) => (
    <div className="col-12 col-md-6">
      <div className="form-label">{label} ({sel.length})</div>
      <div className="d-flex flex-wrap gap-1 mb-1">
        {items.map((it) => (
          <button key={it} type="button" className="btn btn-sm" onClick={() => { const ids = shown.filter((v) => v.agendaItemId === it).map((v) => v.id); set([...new Set([...sel, ...ids])]); setOther(other.filter((x) => !ids.includes(x))); }}>
            cały {itemLabel(it)}
          </button>
        ))}
      </div>
      <ul className="list-unstyled mb-0 border rounded p-2 overflow-y-auto" style={{ maxHeight: 220 }}>
        {shown.map((v) => (
          <li key={v.id}>
            <label className="form-check mb-0">
              <input type="checkbox" className="form-check-input" name={`${key}-${v.id}`} checked={sel.includes(v.id)} onChange={(e) => toggle(sel, set, other, setOther, v.id, e.target.checked)} />
              <span className="form-check-label small">{v.title} <span className="text-body-secondary">({itemLabel(v.agendaItemId)}{v.scope ? `, ${v.scope}` : ""})</span></span>
            </label>
          </li>
        ))}
        {shown.length === 0 && <li className="small text-body-secondary">Brak pozycji.</li>}
      </ul>
    </div>
  );
  return (
    <details className="border rounded p-2">
      <summary className="fw-medium">Bezprzedmiotowość{adopted.length + rejected.length ? ` (${adopted.length + rejected.length})` : ""}</summary>
      <div className="d-flex flex-column gap-2 mt-2">
        <input className="form-control form-control-sm" placeholder="Szukaj pozycji" aria-label="Szukaj pozycji" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="row g-2">
          {list("Przyjęcie powoduje bezprzedmiotowość", adopted, setAdopted, rejected, setRejected, "ad")}
          {list("Odrzucenie powoduje bezprzedmiotowość", rejected, setRejected, adopted, setAdopted, "rj")}
        </div>
        <div>
          <label className="form-label small" htmlFor="irr-note">Uwagi operatora</label>
          <textarea id="irr-note" className="form-control form-control-sm" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div><button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={save}>Zapisz powiązania</button></div>
      </div>
    </details>
  );
}

/** Przyczyny bezprzedmiotowości i konflikt w wierszu pozycji (tylko panel operatora). */
export function IrrelevanceLine({ vote }: { vote: BlockVote }) {
  const ir = vote.irrelevance;
  if (!ir) return null;
  const causes = ir.causes.map((c) => `${c.outcome === "ADOPTED" ? "przyjęcie" : "odrzucenie"} nr ${c.sourceNumber ?? "-"}`);
  if (ir.conflict) return <div className="small mt-1 text-warning-emphasis fw-semibold">Konflikt bezprzedmiotowości: {causes.join(", ")} - głosowanie już otwarte lub przeprowadzone.</div>;
  if (vote.status === "IRRELEVANT") return <div className="small mt-1">Bezprzedmiotowe: {causes.length ? causes.join(", ") : "decyzja operatora"}</div>;
  if (ir.manual === "RESTORED" && causes.length) return <div className="small mt-1">Przywrócono mimo przyczyn: {causes.join(", ")}</div>;
  return null;
}

/** Kopia całego bloku z informacją o pominiętych powiązaniach zewnętrznych. */
export async function copyBlock(block: BlockInfo, onDone: () => void) {
  if (!(await ask({ title: "Skopiować blok?", message: `Powstanie nowy blok z przygotowanymi kopiami pozycji bloku „${block.title}”.`, confirmLabel: "Kopiuj" }))) return;
  const r = await send("POST", `/api/vote-series/${block.id}/copy`);
  if (!r) return;
  if (r.skippedLinks?.length) notify.warning("Skopiowano blok.", `Pominięte powiązania zewnętrzne:\n${r.skippedLinks.join("\n")}`);
  else notify.success("Skopiowano blok.");
  onDone();
}
