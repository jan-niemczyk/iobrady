"use client";

import { useEffect, useState } from "react";
import { notify, notifyFailure } from "@/lib/feedback";

type Data = {
  closed: boolean; units: { id: string; name: string }[]; suggestedDraftId: string | null;
  existing: { id: string; draftId: string; targetAgendaItemId: string | null }[];
  drafts: { id: string; number: string; title: string; items: { id: string; label: string }[] }[];
};

/**
 * „Dołącz wynik jako opinię komisji" (rozdz. 13): wynik zamkniętego głosowania trafia do projektu
 * jako opinia, ze wskazaniem punktu posiedzenia docelowego. Głosowanie pozostaje w swoim
 * posiedzeniu - opinia tylko się do niego odwołuje.
 */
export function OpinionFromVoteModal({ vote, onClose }: { vote: { id: string; number: number | null; title: string }; onClose: () => void }) {
  const [d, setD] = useState<Data | null>(null);
  const [draftId, setDraftId] = useState("");
  const [unitId, setUnitId] = useState("");
  const [target, setTarget] = useState("");
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch(`/api/votes/${vote.id}/opinion`, { cache: "no-store" }).then(async (r) => {
      if (!r.ok) { await notifyFailure(r); onClose(); return; }
      const j: Data = await r.json();
      setD(j); setDraftId(j.suggestedDraftId ?? ""); setUnitId(j.units.length === 1 ? j.units[0].id : "");
    });
  }, [vote.id, onClose]);
  const draft = d?.drafts.find((x) => x.id === draftId);
  useEffect(() => { setTarget(draft?.items.length === 1 ? draft.items[0].id : ""); }, [draftId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true);
    const r = await fetch(`/api/votes/${vote.id}/opinion`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draftId, orgUnitId: unitId, targetAgendaItemId: target || null, content: content || null }) });
    setBusy(false);
    if (!r.ok) { await notifyFailure(r); return; }
    notify.success("Dołączono opinię komisji do projektu.");
    onClose();
  }
  return (
    <>
      <div className="modal-backdrop show" />
      <div className="modal d-block" tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="op-title" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="modal-dialog modal-lg">
          <form className="modal-content" onSubmit={save}>
            <div className="modal-header">
              <h2 id="op-title" className="modal-title fs-5">Dołącz wynik jako opinię komisji</h2>
              <button type="button" className="btn-close" aria-label="Zamknij" onClick={onClose} />
            </div>
            <div className="modal-body d-flex flex-column gap-3">
              <div className="small">Głosowanie {vote.number != null ? `nr ${vote.number}` : ""}: {vote.title}</div>
              {!d ? <div className="text-body-secondary">Wczytywanie…</div> : (
                <>
                  <div><label className="form-label" htmlFor="op-draft">Projekt uchwały</label>
                    <select id="op-draft" className="form-select" required value={draftId} onChange={(e) => setDraftId(e.target.value)}>
                      <option value="">Wybierz projekt</option>
                      {d.drafts.map((x) => <option key={x.id} value={x.id}>nr {x.number} - {x.title.length > 90 ? `${x.title.slice(0, 90)}…` : x.title}</option>)}
                    </select></div>
                  <div><label className="form-label" htmlFor="op-unit">Komisja opiniująca</label>
                    <select id="op-unit" className="form-select" required value={unitId} onChange={(e) => setUnitId(e.target.value)}>
                      <option value="">Wybierz</option>
                      {d.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select></div>
                  <div><label className="form-label" htmlFor="op-target">Punkt posiedzenia docelowego</label>
                    <select id="op-target" className="form-select" value={target} onChange={(e) => setTarget(e.target.value)} disabled={!draft}>
                      <option value="">{draft && draft.items.length === 0 ? "Projekt nie jest jeszcze w porządku innego posiedzenia" : "Bez wskazania"}</option>
                      {draft?.items.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
                    </select></div>
                  <div><label className="form-label" htmlFor="op-text">Treść opinii</label>
                    <textarea id="op-text" className="form-control" rows={3} maxLength={20000} value={content} onChange={(e) => setContent(e.target.value)} /></div>
                  {d.existing.some((x) => x.draftId === draftId) && <div className="text-danger small">Wynik tego głosowania jest już opinią do tego projektu.</div>}
                </>
              )}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={onClose}>Anuluj</button>
              <button className="btn btn-primary" disabled={busy || !draftId || !unitId}>Dołącz opinię</button>
            </div>
          </form>
        </div>
      </div>
    </>
  );
}
