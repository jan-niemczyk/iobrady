"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { IconArrowDown, IconArrowLeft, IconArrowUp, IconSubItem } from "@/components/ui/Icon";
import type { AgendaItemStatus } from "@prisma/client";
import { AGENDA_ITEM_STATUS_LABEL } from "@/lib/labels";
import { AttachmentsManager } from "@/components/operator/AttachmentsManager";
import { CardHeader, PageContainer, PageHeader } from "./ui";
import { Modal } from "./Modal";
import { ask, notify, notifyFailure, readUserError } from "@/lib/feedback";
import { parseAgendaText } from "@/lib/agendaImport";
import { moveStep, moveTo } from "@/lib/agendaOrder";

interface AgendaItem {
  id: string;
  order: number;
  number: string;
  title: string;
  description?: string | null;
  committee?: string | null;
  presenter?: string | null;
  proposer?: string | null;
  status: AgendaItemStatus;
  isSubItem?: boolean;
  unnumbered?: boolean;
  hiddenFromDisplay?: boolean;
  /** Planowany limit wypowiedzi w punkcie (s); null = limit z ustawień. */
  speechLimitSec?: number | null;
  discussionProfileId?: string | null;
  resolutionDraftId?: string | null;
  draftNumber?: string | null;
  withdrawnNote?: string | null;
}

type DraftOption = { id: string; number: string; title: string; presenter: string | null };

/** Projekty uchwał do wyboru przy punkcie (pusta lista, gdy moduł wyłączony). */
function useDraftOptions(): DraftOption[] {
  const [list, setList] = useState<DraftOption[]>([]);
  useEffect(() => {
    fetch("/api/resolutions/options", { cache: "no-store" }).then(async (r) => { if (r.ok) setList((await r.json()).drafts ?? []); }).catch(() => {});
  }, []);
  return list;
}

/** Profile dyskusji do wyboru przy punkcie (pusta lista, gdy brak profili). */
function useProfileOptions(): { id: string; name: string; active: boolean }[] {
  const [list, setList] = useState<{ id: string; name: string; active: boolean }[]>([]);
  useEffect(() => {
    fetch("/api/discussion-profiles", { cache: "no-store" }).then(async (r) => { if (r.ok) setList((await r.json()).profiles ?? []); }).catch(() => {});
  }, []);
  return list;
}

/** Podpowiedzi referenta, wnioskodawcy i komisji (słowniki + wcześniejsze wpisy). */
function useAgendaDictionary(): { people: string[]; units: string[] } {
  const [d, setD] = useState<{ people: string[]; units: string[] }>({ people: [], units: [] });
  useEffect(() => {
    fetch("/api/agenda/dictionary", { cache: "no-store" }).then(async (r) => { if (r.ok) setD(await r.json()); }).catch(() => {});
  }, []);
  return d;
}

interface PlannedVote {
  id: string;
  title: string;
  agendaItemId: string | null;
  status: string;
  number?: number | null;
}

/** Statusy posiedzenia, w których kolejność zmienia się tylko w trybie edycji z zatwierdzeniem. */
const PROTECTED = new Set(["OPEN", "IN_PROGRESS", "PAUSED"]);
const shortTitle = (x: AgendaItem, n = 40) => `${x.unnumbered ? "" : `${x.number}. `}${x.title.length > n ? `${x.title.slice(0, n)}…` : x.title}`;

export function AgendaEditorClient({
  meetingId, meetingName, meetingNumber, meetingStatus, initialAgenda, initialVotes, embedded, onPlanVote, onEditVote,
}: {
  meetingId: string;
  /** Status posiedzenia: po rozpoczęciu obrad kolejność chroniona przed przypadkową zmianą. */
  meetingStatus?: string;
  meetingName: string;
  meetingNumber: string;
  initialAgenda: AgendaItem[];
  /** Głosowania posiedzenia - do pokazania zaplanowanych (status "Przygotowane") pod punktem,
      do którego są przypisane, i do dodawania nowych bezpośrednio przy punkcie. */
  initialVotes?: PlannedVote[];
  /** Bez własnego nagłówka/marginesu strony - do osadzenia wewnątrz panelu posiedzenia
      (przed otwarciem posiedzenia), gdzie chrome strony dostarcza już rodzic. */
  embedded?: boolean;
  /** Gdy podane (planer w panelu posiedzenia) - "+ Głosowanie" otwiera pełne okno planowania
      głosowania zamiast szybkiego pola z samą nazwą. */
  onPlanVote?: (item: { id: string; title: string }) => void;
  /** Gdy podane - przy zaplanowanym głosowaniu pojawia się "Edytuj" (pełne okno edycji). */
  onEditVote?: (voteId: string) => void;
}) {
  const [agenda, setAgenda] = useState(initialAgenda);
  const [votes, setVotes] = useState(initialVotes ?? []);
  const [pending, startTransition] = useTransition();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [attachmentsOpenId, setAttachmentsOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showCopy, setShowCopy] = useState(false);
  const [showSaveTpl, setShowSaveTpl] = useState(false);
  const [addingVoteForId, setAddingVoteForId] = useState<string | null>(null);
  const [status, setStatus] = useState(meetingStatus ?? "PREPARED");
  useEffect(() => { if (meetingStatus) setStatus(meetingStatus); }, [meetingStatus]);
  const orderLocked = PROTECTED.has(status);
  // Zaznaczenie wielu punktów; po operacjach zostają zaznaczone punkty, które nadal istnieją.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  useEffect(() => { setSelected((sel) => { const ids = new Set(agenda.map((a) => a.id)); const n = new Set([...sel].filter((x) => ids.has(x))); return n.size === sel.size ? sel : n; }); }, [agenda]);
  const toggleSel = (id: string) => setSelected((sel) => { const n = new Set(sel); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // Tryb zmiany kolejności (w trakcie obrad): zmiany lokalne do czasu zatwierdzenia.
  const [orderDraft, setOrderDraft] = useState<{ start: string[]; ids: string[] } | null>(null);
  const [bulkModal, setBulkModal] = useState<null | "copy" | "withdraw" | "presenter" | "votes">(null);
  const [withdrawIds, setWithdrawIds] = useState<string[]>([]);
  const [newVoteTitle, setNewVoteTitle] = useState("");

  // Dane od rodzica (panel posiedzenia odświeża stan po SSE / po utworzeniu głosowania w oknie
  // planowania) - aktualizujemy lokalną kopię, gdy się zmienią.
  const votesKey = JSON.stringify(initialVotes ?? []);
  const agendaKey = JSON.stringify(initialAgenda);
  useEffect(() => { setVotes(initialVotes ?? []); }, [votesKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setAgenda(initialAgenda); }, [agendaKey]); // eslint-disable-line react-hooks/exhaustive-deps

  async function refetch() {
    // proste - przeładuj całą stronę dla świeżych danych z serwera
    const r = await fetch(`/api/meetings/${meetingId}/state`, { cache: "no-store" });
    if (r.ok) {
      const state = await r.json();
      setAgenda(state.agenda);
      setVotes(state.votes);
      if (state.status) setStatus(state.status);
    }
  }

  async function addVote(agendaItemId: string, title: string) {
    const t = title.trim();
    if (!t) return;
    setAddingVoteForId(null);
    setNewVoteTitle("");
    await fetch(`/api/meetings/${meetingId}/votes/bulk`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: t, agendaItemId, adHoc: false }),
    });
    await refetch();
  }

  function act(method: "POST" | "PATCH" | "DELETE", path: string, body?: object, renumberAfter?: boolean) {
    startTransition(async () => {
      const r = await fetch(path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!r.ok) { await notifyFailure(r); return; }
      if (renumberAfter) {
        await fetch(`/api/meetings/${meetingId}/agenda/renumber`, { method: "POST" });
      }
      await refetch();
    });
  }

  async function bulk(action: string, extra: object = {}, ids: string[] = [...selected]) {
    const r = await fetch(`/api/meetings/${meetingId}/agenda/bulk`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, action, ...extra }) });
    if (!r.ok) { await notifyFailure(r); return false; }
    await refetch();
    return true;
  }
  async function bulkDelete() {
    const ids = [...selected];
    if (!(await ask({ title: `Usunąć ${ids.length} pkt?`, message: "Usunąć można tylko punkty robocze, bez przebiegu obrad. Operacji nie można cofnąć.", confirmLabel: "Usuń", danger: true }))) return;
    if (await bulk("delete", {}, ids)) setSelected(new Set());
  }
  // Lista do wyświetlenia: w trybie zmiany kolejności - kolejność robocza.
  const byId = new Map(agenda.map((a) => [a.id, a]));
  const shown = orderDraft ? orderDraft.ids.map((id) => byId.get(id)).filter((x): x is AgendaItem => !!x) : agenda;
  const orderChanged = !!orderDraft && orderDraft.ids.join() !== orderDraft.start.join();
  function moveLocal(id: string, how: { dir?: -1 | 1; afterId?: string | null }) {
    if (!orderDraft) return;
    const list = orderDraft.ids.map((x) => byId.get(x)!).filter(Boolean);
    const next = how.dir ? moveStep(list, id, how.dir) : moveTo(list, [id], how.afterId ?? null);
    if (next[0]?.isSubItem && !list[0]?.isSubItem) return;
    setOrderDraft({ ...orderDraft, ids: next.map((x) => x.id) });
  }
  async function commitOrder() {
    if (!orderDraft) return;
    const r = await fetch(`/api/meetings/${meetingId}/agenda/reorder`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: orderDraft.ids, expected: orderDraft.start }) });
    if (!r.ok) { await notifyFailure(r); return; }
    setOrderDraft(null);
    await refetch();
  }
  const move = (a: AgendaItem, how: { dir?: -1 | 1; afterId?: string | null }) => {
    if (orderDraft) { moveLocal(a.id, how); return; }
    if (how.dir) act("POST", `/api/agenda/${a.id}/move`, { direction: how.dir < 0 ? "up" : "down" });
    else if (how.afterId === null) act("POST", `/api/agenda/${a.id}/move`, { toStart: true });
    else act("POST", `/api/agenda/${a.id}/move`, { afterId: how.afterId });
  };
  const canMove = !orderLocked || !!orderDraft;
  const isWorking = (a: AgendaItem) => a.status === "PENDING" && !votes.some((v) => v.agendaItemId === a.id && !["DRAFT", "READY", "CANCELLED"].includes(v.status));

  const content = (
    <>
      <div className="card">
        <CardHeader
          title={<>Punkty porządku obrad <span className="text-body-secondary fw-normal">({agenda.length})</span></>}
          right={<>
            {orderLocked && !orderDraft && (
              <button className="btn btn-sm" disabled={agenda.length < 2} onClick={() => setOrderDraft({ start: agenda.map((a) => a.id), ids: agenda.map((a) => a.id) })}>Zmień kolejność</button>
            )}
            <button
              className="btn btn-sm"
              disabled={pending || agenda.length === 0 || orderLocked}
              onClick={async () => { if (await ask({ title: "Ponumerować punkty?", message: "Punkty otrzymają kolejne numery (1, 2, 3…) wg obecnej kolejności. Podpunkty otrzymają numery kropkowe (2.1, 2.2…).", confirmLabel: "Ponumeruj" })) act("POST", `/api/meetings/${meetingId}/agenda/renumber`); }}
              title="Nadaj kolejne numery wg aktualnej kolejności"
            >
              Przenumeruj
            </button>
            <div className="dropdown">
              <button className="btn btn-sm dropdown-toggle" type="button" data-bs-toggle="dropdown" aria-expanded="false">Dodaj z…</button>
              <ul className="dropdown-menu dropdown-menu-end">
                <li><button type="button" className="dropdown-item" onClick={() => setShowImport(true)}>Tekstu lub DOCX</button></li>
                <li><button type="button" className="dropdown-item" onClick={() => setShowCopy(true)}>Szablonu lub innego posiedzenia</button></li>
                <li><hr className="dropdown-divider" /></li>
                <li><button type="button" className="dropdown-item" disabled={agenda.length === 0} onClick={() => setShowSaveTpl(true)}>Zapisz porządek jako szablon</button></li>
              </ul>
            </div>
            <button className="btn btn-primary btn-sm" onClick={() => setAdding(true)}>+ Dodaj punkt</button>
          </>}
        />

        {orderDraft && (
          <div className="card-body border-bottom d-flex flex-wrap align-items-center gap-2 py-2 bg-body-tertiary">
            <strong className="me-auto">Zmiana kolejności{orderChanged ? "" : ": bez zmian"}</strong>
            <button className="btn btn-sm" onClick={() => setOrderDraft(null)}>Anuluj</button>
            <button className="btn btn-sm btn-primary" disabled={!orderChanged} onClick={async () => { if (await ask({ title: "Zatwierdzić nową kolejność?", message: "Porządek obrad zmieni się dla wszystkich: w panelach, na ekranie sali i w dokumentach.", confirmLabel: "Zatwierdź" })) await commitOrder(); }}>Zatwierdź kolejność</button>
          </div>
        )}
        {selected.size > 0 && !orderDraft && (
          <div className="card-body border-bottom d-flex flex-wrap align-items-center gap-2 py-2 bg-body-tertiary" role="toolbar" aria-label="Operacje na zaznaczonych punktach">
            <strong>Zaznaczono: {selected.size}</strong>
            <button className="btn btn-link btn-sm p-0" onClick={() => setSelected(new Set())}>Wyczyść</button>
            <span className="ms-auto" />
            {!orderLocked && (
              <select className="form-select form-select-sm w-auto" value="" aria-label="Przenieś zaznaczone za punkt" onChange={(e) => { const v = e.target.value; if (v) void bulk("move", { afterId: v === "__start__" ? null : v }); }}>
                <option value="">Przenieś po…</option>
                <option value="__start__">(na początek)</option>
                {agenda.filter((x) => !selected.has(x.id)).map((x) => <option key={x.id} value={x.id}>{shortTitle(x, 30)}</option>)}
              </select>
            )}
            <button className="btn btn-sm" onClick={() => setBulkModal("presenter")}>Referent…</button>
            <button className="btn btn-sm" onClick={() => setBulkModal("votes")}>+ Głosowanie</button>
            <button className="btn btn-sm" onClick={() => setBulkModal("copy")}>Kopiuj do posiedzeń…</button>
            <div className="dropdown">
              <button className="btn btn-sm dropdown-toggle" type="button" data-bs-toggle="dropdown" aria-expanded="false">Więcej</button>
              <ul className="dropdown-menu dropdown-menu-end">
                <li><button className="dropdown-item" onClick={() => void bulk("hide")}>Ukryj na ekranie</button></li>
                <li><button className="dropdown-item" onClick={() => void bulk("show")}>Pokaż na ekranie</button></li>
                <li><hr className="dropdown-divider" /></li>
                <li><button className="dropdown-item" onClick={() => { setWithdrawIds([...selected]); setBulkModal("withdraw"); }}>Zdejmij z porządku…</button></li>
                <li><button className="dropdown-item" onClick={() => void bulk("restore")}>Przywróć do porządku</button></li>
                <li><button className="dropdown-item text-danger" disabled={[...selected].some((id) => !byId.get(id) || !isWorking(byId.get(id)!))} onClick={() => void bulkDelete()}>Usuń</button></li>
              </ul>
            </div>
          </div>
        )}
        <ol className="list-group list-group-flush">
          {shown.map((a, idx) => {
            const planned = votes.filter((v) => v.agendaItemId === a.id && v.status === "READY");
            return (
            <li key={a.id} className={`list-group-item py-3${a.isSubItem ? " ps-5" : ""}${a.status === "WITHDRAWN" ? " text-body-secondary" : ""}`}>
              {editingId === a.id ? (
                <ItemEditor
                  item={a}
                  onCancel={() => setEditingId(null)}
                  onSave={(patch) => {
                    setEditingId(null);
                    act("PATCH", `/api/agenda/${a.id}`, patch);
                  }}
                />
              ) : (
                <div className="d-flex align-items-start gap-2">
                  {!orderDraft && <input type="checkbox" className="form-check-input mt-1 flex-shrink-0" checked={selected.has(a.id)} onChange={() => toggleSel(a.id)} aria-label={`Zaznacz ${shortTitle(a)}`} />}
                  <span className="row-num text-end small" style={{ paddingTop: 2 }}>{a.unnumbered ? "-" : a.number}</span>
                  <div className="flex-grow-1 min-w-0 d-flex flex-column gap-2">
                    {/* Nazwa punktu - pełna szerokość, u góry, czytelna */}
                    <div className="d-flex align-items-start justify-content-between gap-2">
                      <div className="min-w-0">
                        <div className="fw-medium">
                          {a.isSubItem && <span className="text-body-secondary me-1" aria-hidden><IconSubItem size={14} /></span>}
                          {a.status === "WITHDRAWN" ? <s>{a.title}</s> : a.title}
                          {a.hiddenFromDisplay && <span className="ms-2 small text-body-secondary">(ukryty na prezentacji)</span>}
                        </div>
                        {a.status === "WITHDRAWN" && a.withdrawnNote && <div className="small">Zdjęty z porządku: {a.withdrawnNote}</div>}
                        {a.draftNumber && <div className="small text-body-secondary">Projekt uchwały nr {a.draftNumber}</div>}
                        {a.presenter && <div className="small text-body-secondary">Referent: {a.presenter}</div>}
                        {a.proposer && <div className="small text-body-secondary">Wnioskodawca: {a.proposer}</div>}
                        {a.speechLimitSec != null && <div className="small text-body-secondary">Limit wypowiedzi: {formatLimit(a.speechLimitSec)}</div>}
                        {(a as { committee?: string | null }).committee && <div className="small text-body-secondary">Opinia: {(a as { committee?: string | null }).committee}</div>}
                      </div>
                      <StatusPill status={a.status} />
                    </div>

                    {/* Akcje: kolejność, edycja, materiały, głosowanie; rzadsze w menu "Więcej" */}
                    <div className="d-flex align-items-center gap-2 flex-wrap">
                      {canMove && <>
                      <div className="btn-group btn-group-sm" role="group" aria-label="Kolejność">
                        <button className="btn" disabled={pending || idx === 0} onClick={() => move(a, { dir: -1 })} title="W górę" aria-label="W górę"><IconArrowUp size={13} /></button>
                        <button className="btn" disabled={pending || idx === shown.length - 1} onClick={() => move(a, { dir: 1 })} title="W dół" aria-label="W dół"><IconArrowDown size={13} /></button>
                      </div>
                      <select
                        className="form-select form-select-sm w-auto"
                        style={{ maxWidth: 170 }}
                        value=""
                        disabled={pending}
                        title="Przenieś ten punkt za wybranym"
                        aria-label="Przenieś ten punkt za wybranym"
                        onChange={(e) => {
                          const v = e.target.value;
                          if (!v) return;
                          move(a, { afterId: v === "__start__" ? null : v });
                        }}
                      >
                        <option value="">Przenieś po…</option>
                        <option value="__start__">(na początek)</option>
                        {shown.filter((x) => x.id !== a.id).map((x) => (
                          <option key={x.id} value={x.id}>{shortTitle(x, 26)}</option>
                        ))}
                      </select>
                      </>}
                      {!orderDraft && <>
                      <button className="btn btn-sm" disabled={pending} onClick={() => setEditingId(a.id)}>Edytuj</button>
                      <button className={`btn btn-sm${attachmentsOpenId === a.id ? " active" : ""}`} aria-expanded={attachmentsOpenId === a.id} onClick={() => setAttachmentsOpenId(attachmentsOpenId === a.id ? null : a.id)}>Materiały</button>
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          if (onPlanVote) { onPlanVote({ id: a.id, title: a.title }); return; }
                          setAddingVoteForId(addingVoteForId === a.id ? null : a.id); setNewVoteTitle("");
                        }}
                        title="Zaplanuj głosowanie do tego punktu (zapis w stanie 'Przygotowane')"
                      >+ Głosowanie</button>
                      <div className="dropdown">
                        <button className="btn btn-sm dropdown-toggle" type="button" data-bs-toggle="dropdown" aria-expanded="false">Więcej</button>
                        <ul className="dropdown-menu dropdown-menu-end">
                          <li><button className="dropdown-item" disabled={pending} onClick={() => act("PATCH", `/api/agenda/${a.id}`, { isSubItem: !a.isSubItem }, true)}>{a.isSubItem ? "Zmień na zwykły punkt" : "Zmień na podpunkt (wcięcie)"}</button></li>
                          <li><button className="dropdown-item" disabled={pending} onClick={() => act("PATCH", `/api/agenda/${a.id}`, { hiddenFromDisplay: !a.hiddenFromDisplay })}>{a.hiddenFromDisplay ? "Pokaż na prezentacji" : "Ukryj na prezentacji"}</button></li>
                          {a.status === "PENDING" && (
                            <li><button className="dropdown-item" disabled={pending} onClick={() => act("POST", `/api/agenda/${a.id}/skip`)}>Pomiń punkt</button></li>
                          )}
                          {a.status !== "WITHDRAWN" && a.status !== "COMPLETED" && a.status !== "CURRENT" && (
                            <li><button className="dropdown-item" disabled={pending} onClick={() => { setWithdrawIds([a.id]); setBulkModal("withdraw"); }}>Zdejmij z porządku…</button></li>
                          )}
                          {a.status === "WITHDRAWN" && (
                            <li><button className="dropdown-item" disabled={pending} onClick={() => void bulk("restore", {}, [a.id])}>Przywróć do porządku</button></li>
                          )}
                          {(a.status === "COMPLETED" || a.status === "SKIPPED") && (
                            <li><button className="dropdown-item" disabled={pending} onClick={() => act("POST", `/api/agenda/${a.id}/reopen`)} title="Punkt wróci do nieotwartego">{a.status === "SKIPPED" ? "Cofnij pominięcie" : "Cofnij zakończenie"}</button></li>
                          )}
                          <li><hr className="dropdown-divider" /></li>
                          <li>
                            <button
                              className="dropdown-item text-danger"
                              disabled={pending || !isWorking(a)}
                              title={isWorking(a) ? undefined : "Punkt ma przebieg obrad - można go zdjąć z porządku"}
                              onClick={async () => { if (await ask({ title: "Usunąć punkt?", message: `Punkt „${a.title}” zostanie usunięty z porządku obrad.`, confirmLabel: "Usuń punkt", danger: true })) act("DELETE", `/api/agenda/${a.id}`); }}
                            >Usuń punkt</button>
                          </li>
                        </ul>
                      </div>
                      </>}
                    </div>

                    {/* Zaplanowane głosowania tego punktu - pod nazwą, zamiast osobnej listy */}
                    {planned.length > 0 && (
                      <ul className="list-unstyled d-flex flex-column gap-1 mb-0">
                        {planned.map((v) => (
                          <li key={v.id} className="d-flex align-items-center gap-2 bg-body-tertiary border rounded px-2 py-1">
                            <span className="badge text-bg-light border flex-shrink-0">Przygotowane</span>
                            <span className="small flex-grow-1 min-w-0">{v.title}</span>
                            {onEditVote && (
                              <button className="btn btn-sm btn-link p-0 flex-shrink-0" onClick={() => onEditVote(v.id)}>Edytuj</button>
                            )}
                            <button
                              className="btn btn-sm btn-link text-danger p-0 flex-shrink-0"
                              onClick={async () => { if (await ask({ title: "Usunąć zaplanowane głosowanie?", message: `Głosowanie „${v.title}” zostanie usunięte.`, confirmLabel: "Usuń", danger: true })) { fetch(`/api/votes/${v.id}`, { method: "DELETE" }).then(refetch); } }}
                            >Usuń</button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {addingVoteForId === a.id && (
                      <form
                        className="input-group input-group-sm"
                        style={{ maxWidth: 520 }}
                        onSubmit={(e) => { e.preventDefault(); addVote(a.id, newVoteTitle); }}
                      >
                        <input
                          className="form-control"
                          placeholder="Nazwa głosowania"
                          aria-label="Nazwa głosowania"
                          autoFocus
                          value={newVoteTitle}
                          onChange={(ev) => setNewVoteTitle(ev.target.value)}
                        />
                        <button type="submit" className="btn btn-primary" disabled={!newVoteTitle.trim()}>Zapisz</button>
                        <button type="button" className="btn" onClick={() => setAddingVoteForId(null)}>Anuluj</button>
                      </form>
                    )}
                    {attachmentsOpenId === a.id && (
                      <AttachmentsManager meetingId={meetingId} agendaItemId={a.id} />
                    )}
                  </div>
                </div>
              )}
            </li>
            );
          })}
          {agenda.length === 0 && (
            <li className="list-group-item py-4 text-center text-body-secondary">Brak punktów. Dodaj pierwszy.</li>
          )}
        </ol>

        {adding && (
          <div className="card-footer bg-body-tertiary py-3">
            <ItemEditor
              onCancel={() => setAdding(false)}
              onSave={(payload) => { setAdding(false); act("POST", `/api/meetings/${meetingId}/agenda`, payload, payload.isSubItem); }}
            />
          </div>
        )}
      </div>

      {bulkModal === "presenter" && <BulkValueModal onClose={() => setBulkModal(null)} onSave={async (field, value) => { if (await bulk(field, { value })) setBulkModal(null); }} />}
      {bulkModal === "votes" && <BulkVotesModal count={selected.size} onClose={() => setBulkModal(null)} onSave={async (vote) => { if (await bulk("votes", { vote })) setBulkModal(null); }} />}
      {bulkModal === "withdraw" && <WithdrawModal items={withdrawIds.map((id) => byId.get(id)).filter((x): x is AgendaItem => !!x)} votes={votes.filter((v) => v.status === "CLOSED")} onClose={() => setBulkModal(null)} onSave={async (note, voteId) => { if (await bulk("withdraw", { note, voteId }, withdrawIds)) setBulkModal(null); }} />}
      {bulkModal === "copy" && <CopyToMeetingsModal meetingId={meetingId} ids={[...selected]} onClose={() => setBulkModal(null)} />}
      {showCopy && <CopyIntoMeetingModal meetingId={meetingId} agenda={agenda} onClose={() => setShowCopy(false)} onDone={() => { setShowCopy(false); refetch(); }} />}
      {showSaveTpl && <SaveTemplateModal meetingId={meetingId} agenda={agenda} onClose={() => setShowSaveTpl(false)} />}
      {showImport && (
        <ImportAgendaModal
          meetingId={meetingId}
          existingCount={agenda.length}
          existingMain={agenda.reduce((m, a) => (a.isSubItem ? m : Math.max(m, parseInt(a.number, 10) || 0)), 0)}
          onClose={() => setShowImport(false)}
          onImported={() => { setShowImport(false); refetch(); }}
        />
      )}
    </>
  );

  if (embedded) return content;

  return (
    <PageContainer size="md">
      <PageHeader
        kicker={<>Posiedzenie nr <span className="num">{meetingNumber}</span> - Porządek obrad</>}
        title={meetingName}
        actions={<Link href={`/meetings/${meetingId}`} className="btn"><IconArrowLeft size={13} /> Wróć do panelu</Link>}
      />
      {content}
    </PageContainer>
  );
}

/** Referent, wnioskodawca albo komisja dla zaznaczonych punktów. */
function BulkValueModal({ onClose, onSave }: { onClose: () => void; onSave: (field: "presenter" | "proposer" | "committee", value: string | null) => void }) {
  const dict = useAgendaDictionary();
  const [field, setField] = useState<"presenter" | "proposer" | "committee">("presenter");
  const [value, setValue] = useState("");
  return (
    <Modal title="Przypisz zaznaczonym punktom" onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Anuluj</button>
      <button className="btn btn-primary" onClick={() => onSave(field, value.trim() || null)}>{value.trim() ? "Przypisz" : "Wyczyść"}</button>
    </>}>
      <label className="form-label" htmlFor="bv-f">Pole</label>
      <select id="bv-f" className="form-select mb-3" value={field} onChange={(e) => setField(e.target.value as typeof field)}>
        <option value="presenter">Referent</option>
        <option value="proposer">Wnioskodawca</option>
        <option value="committee">Komisja opiniująca</option>
      </select>
      <label className="form-label" htmlFor="bv-v">Wartość</label>
      <input id="bv-v" className="form-control" list="bv-dl" value={value} maxLength={300} onChange={(e) => setValue(e.target.value)} autoFocus />
      <datalist id="bv-dl">{(field === "committee" ? dict.units : dict.people).map((x) => <option key={x} value={x} />)}</datalist>
    </Modal>
  );
}

/** Przygotowane głosowanie zwykłe dla każdego zaznaczonego punktu. */
function BulkVotesModal({ count, onClose, onSave }: { count: number; onClose: () => void; onSave: (v: { title: string; visibility: string; majorityKind: string; majorityBase: string }) => void }) {
  const [title, setTitle] = useState("Głosowanie: {tytuł}");
  const [visibility, setVisibility] = useState("OPEN");
  const [kind, setKind] = useState("SIMPLE");
  const [base, setBase] = useState("OF_VOTERS");
  return (
    <Modal title={`Przygotuj głosowania (${count} pkt)`} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Anuluj</button>
      <button className="btn btn-primary" disabled={!title.trim()} onClick={() => onSave({ title, visibility, majorityKind: kind, majorityBase: base })}>Przygotuj</button>
    </>}>
      <label className="form-label" htmlFor="bvt">Tytuł</label>
      <input id="bvt" className="form-control" value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)} />
      <div className="form-text mb-3">{"{tytuł}"} zostanie zastąpiony tytułem punktu.</div>
      <div className="row g-2">
        <div className="col-4"><label className="form-label" htmlFor="bvv">Jawność</label><select id="bvv" className="form-select" value={visibility} onChange={(e) => setVisibility(e.target.value)}><option value="OPEN">jawne</option><option value="SECRET">tajne</option></select></div>
        <div className="col-4"><label className="form-label" htmlFor="bvk">Większość</label><select id="bvk" className="form-select" value={kind} onChange={(e) => setKind(e.target.value)}><option value="SIMPLE">zwykła</option><option value="ABSOLUTE">bezwzględna</option><option value="QUALIFIED_THREE_FIFTHS">3/5</option><option value="QUALIFIED_TWO_THIRDS">2/3</option></select></div>
        <div className="col-4"><label className="form-label" htmlFor="bvb">Liczona od</label><select id="bvb" className="form-select" value={base} onChange={(e) => setBase(e.target.value)} disabled={kind === "SIMPLE"}><option value="OF_VOTERS">głosujących</option><option value="OF_PRESENT">obecnych</option><option value="OF_FULL_BODY">ustawowego składu</option></select></div>
      </div>
    </Modal>
  );
}

/** Zdjęcie z porządku: punkt zostaje w dokumentacji z oznaczeniem, podstawą i opcjonalnym głosowaniem. */
function WithdrawModal({ items, votes, onClose, onSave }: { items: AgendaItem[]; votes: PlannedVote[]; onClose: () => void; onSave: (note: string | null, voteId: string | null) => void }) {
  const [note, setNote] = useState("");
  const [voteId, setVoteId] = useState("");
  return (
    <Modal title={items.length === 1 ? "Zdejmij punkt z porządku" : `Zdejmij ${items.length} pkt z porządku`} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Anuluj</button>
      <button className="btn btn-primary" onClick={() => onSave(note.trim() || null, voteId || null)}>Zdejmij z porządku</button>
    </>}>
      <ul className="small mb-3">{items.map((a) => <li key={a.id}>{shortTitle(a, 80)}</li>)}</ul>
      <label className="form-label" htmlFor="wd-n">Podstawa</label>
      <input id="wd-n" className="form-control mb-3" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} placeholder="np. wniosek wnioskodawcy" />
      {votes.length > 0 && <>
        <label className="form-label" htmlFor="wd-v">Głosowanie</label>
        <select id="wd-v" className="form-select" value={voteId} onChange={(e) => setVoteId(e.target.value)}>
          <option value="">Brak</option>
          {votes.map((v) => <option key={v.id} value={v.id}>{v.number ? `nr ${v.number}: ` : ""}{v.title}</option>)}
        </select>
      </>}
      <div className="small text-body-secondary mt-3">Przygotowane głosowania tych punktów zostaną anulowane.</div>
    </Modal>
  );
}

/** Kopia zaznaczonych punktów na koniec porządku jednego lub kilku posiedzeń. */
function CopyToMeetingsModal({ meetingId, ids, onClose }: { meetingId: string; ids: string[]; onClose: () => void }) {
  const [meetings, setMeetings] = useState<{ id: string; label: string; date: string }[] | null>(null);
  const [targets, setTargets] = useState<Set<string>>(new Set());
  const [parts, setParts] = useState({ votes: true, materials: true });
  const [busy, setBusy] = useState(false);
  useEffect(() => { fetch(`/api/meetings/${meetingId}/copy`, { cache: "no-store" }).then(async (r) => { if (r.ok) setMeetings((await r.json()).meetings); }); }, [meetingId]);
  async function submit() {
    setBusy(true);
    const r = await fetch(`/api/meetings/${meetingId}/agenda/copy-to`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, targets: [...targets], parts: { content: true, settings: false, ...parts } }) });
    setBusy(false);
    if (!r.ok) { notifyFailure("Nie skopiowano punktów", await readUserError(r)); return; }
    const j = await r.json() as { results: { number: string; items: number }[] };
    notify.success("Skopiowano punkty", j.results.map((x) => `${x.number}: ${x.items} pkt`).join("; "));
    onClose();
  }
  return (
    <Modal title={`Kopiuj ${ids.length} pkt do posiedzeń`} onClose={onClose} size="lg" footer={<>
      <button className="btn" onClick={onClose}>Anuluj</button>
      <button className="btn btn-primary" disabled={busy || targets.size === 0} onClick={submit}>{busy ? "Kopiuję…" : `Kopiuj do ${targets.size}`}</button>
    </>}>
      <div className="d-flex flex-wrap gap-3 mb-3">
        <div className="form-check"><input className="form-check-input" type="checkbox" checked disabled id="ct-c" /><label className="form-check-label" htmlFor="ct-c">Treść punktów</label></div>
        <div className="form-check"><input className="form-check-input" type="checkbox" id="ct-v" checked={parts.votes} onChange={(e) => setParts({ ...parts, votes: e.target.checked })} /><label className="form-check-label" htmlFor="ct-v">Przygotowane głosowania</label></div>
        <div className="form-check"><input className="form-check-input" type="checkbox" id="ct-m" checked={parts.materials} onChange={(e) => setParts({ ...parts, materials: e.target.checked })} /><label className="form-check-label" htmlFor="ct-m">Materiały</label></div>
      </div>
      {meetings && meetings.length === 0 && <div className="text-body-secondary">Brak innych posiedzeń.</div>}
      {meetings && meetings.length > 0 && (
        <div className="border rounded" style={{ maxHeight: 360, overflow: "auto" }}>
          {meetings.map((m) => (
            <label key={m.id} className="d-flex gap-2 px-2 py-1 border-bottom small align-items-baseline">
              <input type="checkbox" className="form-check-input" checked={targets.has(m.id)} onChange={() => setTargets((t) => { const n = new Set(t); if (n.has(m.id)) n.delete(m.id); else n.add(m.id); return n; })} />
              <span className="flex-grow-1">{m.label}</span>
              <span className="text-body-secondary text-nowrap">{new Date(m.date).toLocaleDateString("pl-PL")}</span>
            </label>
          ))}
        </div>
      )}
    </Modal>
  );
}

type SourceItem = { key: string; no: string; title: string; isSubItem: boolean; votes: number };

/** Dopisanie punktów z szablonu lub innego posiedzenia: wybór źródła, punktów, elementów i miejsca. */
function CopyIntoMeetingModal({ meetingId, agenda, onClose, onDone }: { meetingId: string; agenda: AgendaItem[]; onClose: () => void; onDone: () => void }) {
  const [sources, setSources] = useState<{ templates: { id: string; name: string; items: number }[]; meetings: { id: string; label: string; items: number }[] } | null>(null);
  const [source, setSource] = useState("");
  const [items, setItems] = useState<SourceItem[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [parts, setParts] = useState({ content: true, votes: true, materials: false, settings: false });
  const [at, setAt] = useState<string>("end");
  const [busy, setBusy] = useState(false);
  useEffect(() => { fetch(`/api/meetings/${meetingId}/copy`, { cache: "no-store" }).then(async (r) => { if (r.ok) setSources(await r.json()); }); }, [meetingId]);
  useEffect(() => {
    setItems(null); setPicked(new Set());
    if (!source) return;
    const [kind, id] = [source.slice(0, 1), source.slice(2)];
    (async () => {
      let list: SourceItem[] = [];
      if (kind === "t") {
        const r = await fetch(`/api/proceeding-templates/${id}`, { cache: "no-store" }); if (!r.ok) return;
        const t = await r.json();
        let main = 0, sub = 0;
        list = (t.agenda as { title: string; isSubItem: boolean; unnumbered: boolean; votes: unknown[] }[]).map((x, i) => {
          const no = x.unnumbered ? "" : x.isSubItem && main ? `${main}.${++sub}` : (sub = 0, String(++main));
          return { key: String(i), no, title: x.title, isSubItem: x.isSubItem, votes: x.votes?.length ?? 0 };
        });
      } else {
        const r = await fetch(`/api/meetings/${id}/state`, { cache: "no-store" }); if (!r.ok) return;
        const j = await r.json() as { agenda: AgendaItem[]; votes: { agendaItemId: string | null; status: string; adHoc?: boolean }[] };
        list = j.agenda.map((x) => ({ key: x.id, no: x.number, title: x.title, isSubItem: !!x.isSubItem, votes: j.votes.filter((v) => v.agendaItemId === x.id && v.status !== "CANCELLED" && !v.adHoc).length }));
      }
      setItems(list); setPicked(new Set(list.map((x) => x.key)));
    })();
  }, [source]);
  const fromMeeting = source.startsWith("m:");
  async function submit() {
    setBusy(true);
    const body = {
      ...(fromMeeting ? { meetingId: source.slice(2) } : { templateId: source.slice(2) }),
      itemIds: items && picked.size < items.length ? [...picked] : undefined,
      parts: { ...parts, materials: fromMeeting && parts.materials },
      ...(at === "end" ? {} : { insertAt: Number(at) }),
    };
    const r = await fetch(`/api/meetings/${meetingId}/copy`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setBusy(false);
    if (!r.ok) { notifyFailure("Nie dodano punktów", await readUserError(r)); return; }
    onDone();
  }
  const toggle = (k: string) => setPicked((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  return (
    <Modal title="Dodaj z szablonu lub posiedzenia" onClose={onClose} size="lg" closeOnBackdrop={false} footer={<>
      <button className="btn" onClick={onClose}>Anuluj</button>
      <button className="btn btn-primary" disabled={busy || !source || (parts.content && picked.size === 0) || (!parts.content && !parts.settings)} onClick={submit}>{busy ? "Dodaję…" : parts.content ? `Dodaj ${picked.size} pkt` : "Przenieś ustawienia"}</button>
    </>}>
      <div className="row g-3">
        <div className="col-12 col-md-7">
          <label className="form-label" htmlFor="cp-src">Źródło</label>
          <select id="cp-src" className="form-select" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">Wybierz</option>
            {!!sources?.templates.length && <optgroup label="Szablony">{sources.templates.map((t) => <option key={t.id} value={`t:${t.id}`}>{t.name}</option>)}</optgroup>}
            {!!sources?.meetings.length && <optgroup label="Posiedzenia">{sources.meetings.map((m) => <option key={m.id} value={`m:${m.id}`}>{m.label}</option>)}</optgroup>}
          </select>
        </div>
        <div className="col-12 col-md-5">
          <label className="form-label" htmlFor="cp-at">Miejsce</label>
          <select id="cp-at" className="form-select" value={at} onChange={(e) => setAt(e.target.value)} disabled={!parts.content}>
            <option value="end">Na końcu porządku</option>
            <option value="0">Na początku porządku</option>
            {agenda.map((a, i) => <option key={a.id} value={String(i + 1)}>Po {a.unnumbered ? "" : `${a.number}. `}{a.title.length > 50 ? `${a.title.slice(0, 50)}…` : a.title}</option>)}
          </select>
        </div>
        <div className="col-12 d-flex flex-wrap gap-3">
          {([["content", "Punkty"], ["votes", "Przygotowane głosowania"], ...(fromMeeting ? [["materials", "Materiały"]] : []), ["settings", "Ustawienia posiedzenia"]] as [keyof typeof parts, string][]).map(([k, l]) => (
            <div className="form-check" key={k}>
              <input className="form-check-input" type="checkbox" id={`cp-${k}`} checked={parts[k]} disabled={k !== "content" && k !== "settings" && !parts.content} onChange={(e) => setParts({ ...parts, [k]: e.target.checked })} />
              <label className="form-check-label" htmlFor={`cp-${k}`}>{l}</label>
            </div>
          ))}
        </div>
        {parts.content && items && (
          <div className="col-12">
            <div className="d-flex justify-content-between small mb-1">
              <span>{picked.size} z {items.length}</span>
              <button type="button" className="btn btn-link btn-sm p-0" onClick={() => setPicked(picked.size === items.length ? new Set() : new Set(items.map((x) => x.key)))}>{picked.size === items.length ? "Odznacz wszystkie" : "Zaznacz wszystkie"}</button>
            </div>
            <div className="border rounded" style={{ maxHeight: 340, overflow: "auto" }}>
              {items.map((x) => (
                <label key={x.key} className="d-flex gap-2 px-2 py-1 border-bottom small align-items-baseline" style={{ paddingLeft: x.isSubItem ? 32 : undefined }}>
                  <input type="checkbox" className="form-check-input" checked={picked.has(x.key)} onChange={() => toggle(x.key)} />
                  <span className="fw-semibold" style={{ minWidth: 30 }}>{x.no ? `${x.no}.` : ""}</span>
                  <span className="flex-grow-1">{x.title}</span>
                  {x.votes > 0 && <span className="text-body-secondary text-nowrap">{x.votes} głos.</span>}
                </label>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Zapis porządku (całego albo wybranych punktów) z głosowaniami i ustawieniami jako szablonu przebiegu. */
function SaveTemplateModal({ meetingId, agenda, onClose }: { meetingId: string; agenda: AgendaItem[]; onClose: () => void }) {
  const [templates, setTemplates] = useState<{ id: string; name: string }[]>([]);
  const [target, setTarget] = useState("");
  const [name, setName] = useState("");
  const [withVotes, setWithVotes] = useState(true);
  const [withSettings, setWithSettings] = useState(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => { fetch("/api/proceeding-templates", { cache: "no-store" }).then(async (r) => { if (r.ok) setTemplates(await r.json()); }); }, []);
  async function submit() {
    if (target && !(await ask({ title: "Zastąpić porządek szablonu?", message: "Porządek, głosowania i ustawienia szablonu zostaną zastąpione bieżącymi.", confirmLabel: "Zastąp" }))) return;
    setBusy(true);
    const r = target
      ? await fetch(`/api/proceeding-templates/${target}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fromMeetingId: meetingId }) })
      : await fetch("/api/proceeding-templates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, fromMeetingId: meetingId, withVotes, withSettings }) });
    setBusy(false);
    if (!r.ok) { notifyFailure("Nie zapisano szablonu", await readUserError(r)); return; }
    notify.success("Zapisano szablon", target ? templates.find((t) => t.id === target)?.name ?? "" : name);
    onClose();
  }
  return (
    <Modal title="Zapisz porządek jako szablon" onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Anuluj</button>
      <button className="btn btn-primary" disabled={busy || (!target && !name.trim())} onClick={submit}>Zapisz</button>
    </>}>
      {templates.length > 0 && (
        <div className="mb-3">
          <label className="form-label" htmlFor="st-target">Szablon</label>
          <select id="st-target" className="form-select" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Nowy szablon</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
      )}
      {!target && <>
        <label className="form-label" htmlFor="st-name">Nazwa</label>
        <input id="st-name" className="form-control mb-3" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="np. Sesja zwyczajna" />
        <div className="form-check"><input className="form-check-input" type="checkbox" id="st-v" checked={withVotes} onChange={(e) => setWithVotes(e.target.checked)} /><label className="form-check-label" htmlFor="st-v">Przygotowane głosowania</label></div>
        <div className="form-check"><input className="form-check-input" type="checkbox" id="st-s" checked={withSettings} onChange={(e) => setWithSettings(e.target.checked)} /><label className="form-check-label" htmlFor="st-s">Ustawienia posiedzenia</label></div>
      </>}
      <div className="small text-body-secondary mt-2">{agenda.length} pkt</div>
    </Modal>
  );
}

/** Przełącza i-ty niepusty wiersz między punktem a podpunktem (wcięcie tabulatorem). */
function toggleSub(text: string, idx: number): string {
  let k = -1;
  return text.split(/\r?\n/).map((line) => {
    if (!line.trim()) return line;
    k++;
    if (k !== idx) return line;
    const parsed = parseAgendaText(line)[0];
    return parsed?.isSubItem ? parsed.title : `\t${parsed?.title ?? line.trim()}`;
  }).join("\n");
}

function ImportAgendaModal({
  meetingId, existingCount, existingMain, onClose, onImported,
}: {
  meetingId: string;
  existingCount: number;
  existingMain: number;
  onClose: () => void;
  onImported: () => void;
}) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"append" | "replace">("append");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lines = parseAgendaText(text);
  const subCount = lines.filter((l) => l.isSubItem).length;
  const [reading, setReading] = useState(false);
  async function readDocx(f: File) {
    setError(null); setReading(true);
    const fd = new FormData(); fd.append("file", f);
    const r = await fetch(`/api/meetings/${meetingId}/agenda/import/docx`, { method: "POST", body: fd });
    setReading(false);
    if (!r.ok) { setError(await readUserError(r)); return; }
    setText((await r.json()).text ?? "");
  }
  // Podgląd numeracji tak, jak nada ją import (dopisanie kontynuuje numery istniejących punktów).
  let main = mode === "append" ? existingMain : 0, sub = 0;
  const preview = lines.map((l) => {
    if (l.isSubItem && main > 0) { sub++; return { ...l, no: `${main}.${sub}` }; }
    main++; sub = 0; return { ...l, no: String(main) };
  });

  async function submit() {
    setError(null);
    if (lines.length === 0) {
      setError("Brak punktów do zaimportowania.");
      return;
    }
    if (mode === "replace" && existingCount > 0
      && !(await ask({ title: `Zastąpić ${existingCount} istniejących punktów?`, message: "Obecne punkty zostaną zastąpione importowanymi. Operacji nie można cofnąć.", confirmLabel: "Zastąp punkty", danger: true }))) {
      return;
    }
    setSubmitting(true);
    const r = await fetch(`/api/meetings/${meetingId}/agenda/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, mode }),
    });
    setSubmitting(false);
    if (!r.ok) { setError(await readUserError(r)); return; }
    onImported();
  }

  return (
    <Modal
      title="Import porządku obrad"
      onClose={onClose}
      size="lg"
      closeOnBackdrop={false}
      footer={<>
        <button className="btn" onClick={onClose}>Anuluj</button>
        <button className="btn btn-primary" disabled={submitting || lines.length === 0} onClick={submit}>
          {submitting ? "Importuję…" : `Importuj ${lines.length} ${lines.length === 1 ? "punkt" : "punktów"}`}
        </button>
      </>}
    >
      <div className="d-flex justify-content-between align-items-end mb-1">
        <label className="form-label mb-0" htmlFor="agenda-import">Lista punktów</label>
        <label className="btn btn-sm mb-0">
          {reading ? "Odczytuję…" : "Wczytaj z DOCX"}
          <input type="file" hidden accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void readDocx(f); }} />
        </label>
      </div>
      <div className="row g-3">
        <div className="col-12 col-lg-6">
          <textarea
            id="agenda-import"
            className="form-control font-monospace small"
            style={{ minHeight: 300 }}
            placeholder={`Otwarcie posiedzenia\nProjekt uchwały w sprawie budżetu\n  - autopoprawka nr 1\nSprawy różne`}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <div className="col-12 col-lg-6">
          <div className="border rounded p-2 small" style={{ minHeight: 300, maxHeight: 420, overflow: "auto" }} aria-label="Podgląd">
            {preview.length === 0 ? <span className="text-body-secondary">Podgląd</span> : (
              <ol className="list-unstyled mb-0">
                {preview.map((p, i) => (
                  <li key={i} className="d-flex gap-2 py-1 border-bottom" style={{ paddingLeft: p.isSubItem ? 24 : 0 }}>
                    <span className="fw-semibold text-end" style={{ minWidth: 34, fontVariantNumeric: "tabular-nums" }}>{p.no}.</span>
                    <span>{p.title}</span>
                    <button type="button" className="btn btn-link btn-sm p-0 ms-auto text-decoration-none" title={p.isSubItem ? "Zmień na punkt" : "Zmień na podpunkt"} onClick={() => setText(toggleSub(text, i))}>{p.isSubItem ? "punkt" : "podpunkt"}</button>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      </div>
      <div className="form-text">
        {lines.length} {lines.length === 1 ? "punkt" : lines.length < 5 ? "punkty" : "punktów"}{subCount > 0 ? `, w tym ${subCount} podpunktów` : ""}
      </div>

      <fieldset className="mt-3">
        <legend className="form-label fs-6 mb-2">Tryb importu</legend>
        <div className="form-check">
          <input className="form-check-input" type="radio" name="agenda-import-mode" id="aim-append" checked={mode === "append"} onChange={() => setMode("append")} />
          <label className="form-check-label" htmlFor="aim-append">Dopisz na koniec ({existingCount} {existingCount === 1 ? "istniejący" : "istniejących"})</label>
        </div>
        <div className="form-check mb-0">
          <input className="form-check-input" type="radio" name="agenda-import-mode" id="aim-replace" checked={mode === "replace"} onChange={() => setMode("replace")} />
          <label className="form-check-label text-danger" htmlFor="aim-replace">Zastąp wszystkie</label>
        </div>
      </fieldset>

      {error && <div className="alert alert-danger py-2 mt-3 mb-0 small">{error}</div>}
    </Modal>
  );
}

function ItemEditor({
  item, onCancel, onSave,
}: {
  item?: AgendaItem;
  onCancel: () => void;
  onSave: (data: { number: string; title: string; committee: string | null; presenter: string | null; proposer: string | null; isSubItem: boolean; unnumbered: boolean; speechLimitSec: number | null; resolutionDraftId?: string | null; discussionProfileId?: string | null }) => void;
}) {
  const drafts = useDraftOptions();
  const profiles = useProfileOptions();
  const [profileId, setProfileId] = useState(item?.discussionProfileId ?? "");
  const dict = useAgendaDictionary();
  const [proposer, setProposer] = useState(item?.proposer ?? "");
  const [draftId, setDraftId] = useState(item?.resolutionDraftId ?? "");
  const [number, setNumber] = useState(item?.number ?? "");
  const [title, setTitle] = useState(item?.title ?? "");
  const [committee, setCommittee] = useState((item as { committee?: string | null })?.committee ?? "");
  const [presenter, setPresenter] = useState(item?.presenter ?? "");
  const [isSubItem, setIsSubItem] = useState(item?.isSubItem ?? false);
  const [unnumbered, setUnnumbered] = useState(item?.unnumbered ?? false);
  const [limit, setLimit] = useState(item?.speechLimitSec != null ? String(item.speechLimitSec) : "");

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const sec = parseInt(limit, 10);
    onSave({ number: unnumbered ? "" : number, title, committee: committee || null, presenter: presenter || null, proposer: proposer || null, isSubItem, unnumbered, speechLimitSec: Number.isFinite(sec) && sec > 0 ? sec : null, ...(drafts.length || item?.resolutionDraftId ? { resolutionDraftId: draftId || null } : {}), ...(profiles.length || item?.discussionProfileId ? { discussionProfileId: profileId || null } : {}) });
  }

  const uid = item?.id ?? "new";
  return (
    <form onSubmit={submit} className="row g-3">
      <div className="col-4 col-sm-2">
        <label className="form-label" htmlFor={`ai-num-${uid}`}>Numer</label>
        <input id={`ai-num-${uid}`} className="form-control" required={!unnumbered} disabled={unnumbered} value={unnumbered ? "" : number} onChange={(e) => setNumber(e.target.value)} placeholder={unnumbered ? "-" : "np. 3a"} />
      </div>
      <div className="col-8 col-sm-10">
        <label className="form-label" htmlFor={`ai-title-${uid}`}>Tytuł</label>
        <input id={`ai-title-${uid}`} className="form-control" required value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      {(drafts.length > 0 || item?.resolutionDraftId) && (
        <div className="col-12">
          <label className="form-label" htmlFor={`ai-draft-${uid}`}>Projekt uchwały</label>
          <select id={`ai-draft-${uid}`} className="form-select" value={draftId} onChange={(e) => {
            const d = drafts.find((x) => x.id === e.target.value);
            setDraftId(e.target.value);
            if (d && !title.trim()) setTitle(d.title);
            if (d?.presenter && !presenter.trim()) setPresenter(d.presenter);
          }}>
            <option value="">Brak</option>
            {item?.resolutionDraftId && !drafts.some((d) => d.id === item.resolutionDraftId) && <option value={item.resolutionDraftId}>nr {item.draftNumber}</option>}
            {drafts.map((d) => <option key={d.id} value={d.id}>nr {d.number} - {d.title.length > 90 ? `${d.title.slice(0, 90)}…` : d.title}</option>)}
          </select>
        </div>
      )}
      <div className="col-12 col-md-6">
        <label className="form-label" htmlFor={`ai-pres-${uid}`}>Referent <span className="fw-normal text-body-secondary">(opcjonalnie)</span></label>
        <input id={`ai-pres-${uid}`} className="form-control" list={`dl-people-${uid}`} value={presenter} onChange={(e) => setPresenter(e.target.value)} placeholder="np. Burmistrz Miasta" />
      </div>
      <div className="col-12 col-md-6">
        <label className="form-label" htmlFor={`ai-prop-${uid}`}>Wnioskodawca <span className="fw-normal text-body-secondary">(opcjonalnie)</span></label>
        <input id={`ai-prop-${uid}`} className="form-control" list={`dl-people-${uid}`} value={proposer} onChange={(e) => setProposer(e.target.value)} maxLength={300} />
      </div>
      <datalist id={`dl-people-${uid}`}>{dict.people.map((p) => <option key={p} value={p} />)}</datalist>
      <datalist id={`dl-units-${uid}`}>{dict.units.map((p) => <option key={p} value={p} />)}</datalist>
      <div className="col-12 col-md-6">
        <label className="form-label" htmlFor={`ai-com-${uid}`}>Komisja / opinia <span className="fw-normal text-body-secondary">(opcjonalnie)</span></label>
        <input id={`ai-com-${uid}`} className="form-control" list={`dl-units-${uid}`} value={committee} onChange={(e) => setCommittee(e.target.value)} placeholder="np. Komisja ds. Finansów" />
      </div>
      <div className="col-12 col-md-6">
        <label className="form-label" htmlFor={`ai-limit-${uid}`}>Limit wypowiedzi <span className="fw-normal text-body-secondary">(opcjonalnie)</span></label>
        <div className="input-group">
          <input id={`ai-limit-${uid}`} className="form-control" type="number" min={0} step={10} value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="z ustawień" />
          <span className="input-group-text">s</span>
        </div>
      </div>
      {(profiles.length > 0 || item?.discussionProfileId) && (
        <div className="col-12 col-md-6">
          <label className="form-label" htmlFor={`ai-prof-${uid}`}>Profil dyskusji</label>
          <select id={`ai-prof-${uid}`} className="form-select" value={profileId} onChange={(e) => setProfileId(e.target.value)}>
            <option value="">Profil posiedzenia</option>
            {profiles.filter((p) => p.active || p.id === profileId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
      )}
      <div className="col-12">
        <div className="form-check">
          <input className="form-check-input" type="checkbox" id={`ai-unnum-${uid}`} checked={unnumbered} onChange={(e) => setUnnumbered(e.target.checked)} />
          <label className="form-check-label" htmlFor={`ai-unnum-${uid}`}>Bez numeru (pozycja pokazywana jako sama nazwa, np. przerwa, otwarcie)</label>
        </div>
        <div className="form-check mb-0">
          <input className="form-check-input" type="checkbox" id={`ai-sub-${uid}`} checked={isSubItem} onChange={(e) => setIsSubItem(e.target.checked)} />
          <label className="form-check-label" htmlFor={`ai-sub-${uid}`}>Podpunkt (wyświetlany z wcięciem)</label>
        </div>
      </div>
      <div className="col-12 d-flex justify-content-end gap-2">
        <button type="button" className="btn" onClick={onCancel}>Anuluj</button>
        <button type="submit" className="btn btn-primary">Zapisz</button>
      </div>
    </form>
  );
}

/** Limit w sekundach jako m:ss (np. 3:00). */
function formatLimit(sec: number): string {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")} min`;
}

function StatusPill({ status }: { status: AgendaItemStatus }) {
  if (status === "CURRENT") return <span className="badge badge-live">Rozpatrywany</span>;
  if (status === "COMPLETED") return <span className="badge text-bg-success">Zakończony</span>;
  if (status === "SKIPPED") return <span className="badge text-bg-light border">Pominięty</span>;
  if (status === "WITHDRAWN") return <span className="badge text-bg-light border">Zdjęty z porządku</span>;
  return <span className="badge text-bg-light border">{AGENDA_ITEM_STATUS_LABEL[status]}</span>;
}
