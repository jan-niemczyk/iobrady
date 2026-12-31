"use client";

import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { BLOCK_STATE_LABEL, BlockStateButtons, IrrelevanceLine, type BlockInfo, type BlockVote } from "@/components/operator/VoteBlocksUI";
import { EditPresence } from "@/components/operator/EditPresence";

/** Pozycja bloku w widoku prowadzenia (podzbiór stanu panelu operatora). */
export interface BlockViewVote extends BlockVote {
  description?: string | null;
  majorityKind: string;
  majorityBase: string;
  skippedAt?: string | null;
  excludedNames?: string[];
  resultYes: number | null;
  resultNo: number | null;
  resultAbstain: number | null;
  resultCastCount: number | null;
  resultPassed: boolean | null;
  closedAt: string | null;
  voteQuorum?: { required: number; present: number; met: boolean } | null;
}
type AgendaRef = { id: string; number: string; title: string; unnumbered?: boolean; order: number };

const KIND: Record<string, string> = { SIMPLE: "zwykła", ABSOLUTE: "bezwzględna", QUALIFIED_TWO_THIRDS: "kwalifikowana 2/3", QUALIFIED_THREE_FIFTHS: "kwalifikowana 3/5" };
const BASE: Record<string, string> = { OF_VOTERS: "głosujących", OF_PRESENT: "obecnych", OF_FULL_BODY: "ustawowego składu" };
const TYPE: Record<string, string> = { STANDARD: "za / przeciw / wstrzymuję się", LIST: "lista", QUORUM: "kworum", PACKAGE: "pakiet" };

export function positionState(v: BlockViewVote): { label: string; tone: string } {
  if (v.status === "OPEN") return { label: "trwa", tone: "text-bg-primary" };
  if (v.status === "CLOSED") return { label: "przeprowadzone", tone: "text-bg-light border" };
  if (v.status === "IRRELEVANT") return { label: "bezprzedmiotowe", tone: "bg-warning-subtle text-warning-emphasis border border-warning-subtle" };
  if (v.status === "INTERRUPTED") return { label: "przerwane", tone: "bg-danger-subtle text-danger-emphasis border border-danger-subtle" };
  if (v.status === "CANCELLED") return { label: "anulowane", tone: "text-bg-light border" };
  if (v.skippedAt) return { label: "pominięte", tone: "bg-secondary-subtle text-secondary-emphasis border" };
  return { label: "przygotowane", tone: "text-bg-light border" };
}

/** Pierwsza dostępna pozycja po wskazanej (przygotowana, niepominięta) - bez automatycznego przełączania. */
export function nextAvailable(votes: BlockViewVote[], afterId?: string | null): BlockViewVote | null {
  const i = afterId ? votes.findIndex((v) => v.id === afterId) : -1;
  return [...votes.slice(i + 1), ...votes.slice(0, Math.max(0, i + 1))].find((v) => v.status === "READY" && !v.skippedAt) ?? null;
}

function resultLine(v: BlockViewVote, decision: (v: BlockViewVote) => string) {
  if (v.type === "LIST" || v.type === "PACKAGE") return `${v.resultCastCount ?? 0} głosujących`;
  if (v.type === "QUORUM") return v.resultPassed ? "Kworum potwierdzone" : "Brak kworum";
  return `${decision(v)} - za ${v.resultYes ?? 0}, przeciw ${v.resultNo ?? 0}, wstrzymało się ${v.resultAbstain ?? 0}`;
}

/**
 * Widok prowadzenia bloku głosowań: po lewej cała lista (niezależnie przewijana, wg punktów
 * porządku, z wyszukiwaniem), po prawej szczegóły wskazanej pozycji albo trwające głosowanie.
 * Wybór i wyszukiwanie trzyma panel (nie giną przy odświeżeniu stanu ani przełączeniu widoku).
 */
export function BlockView(p: {
  block: BlockInfo;
  votes: BlockViewVote[];
  agenda: AgendaRef[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  search: string;
  onSearch: (q: string) => void;
  live: ReactNode;
  liveVoteId: string | null;
  quorum: { presentCount: number; requiredCount: number; met: boolean };
  closed: boolean;
  pending: boolean;
  decision: (v: BlockViewVote) => string;
  onExit: () => void;
  onRefresh: () => void;
  onOpen: (v: BlockViewVote) => void;
  onEdit: (v: BlockViewVote) => void;
  onSkip: (v: BlockViewVote, skipped: boolean) => void;
  onIrrelevant: (v: BlockViewVote, irrelevant: boolean) => void;
  onMove: (v: BlockViewVote) => void;
  onShift: (v: BlockViewVote, delta: number) => void;
  onDuplicate: (v: BlockViewVote) => void;
  onInsert: (index: number) => void;
  onAdHoc: () => void;
  onReorderToggle: () => void;
  onComposition: () => void;
  onSettings: () => void;
  onCopy: () => void;
  onReport: (v: BlockViewVote) => void;
  extra?: (v: BlockViewVote) => ReactNode;
}) {
  const { block, votes, agenda } = p;
  const listRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  // Widok na całą wysokość ekranu (1366x768): przy wejściu przewinięty do góry.
  useEffect(() => { cardRef.current?.scrollIntoView({ block: "start" }); }, []);
  const sel = votes.find((v) => v.id === p.selectedId) ?? null;
  const remaining = votes.filter((v) => v.status === "READY").length;
  const locked = (block.state === "ACTIVE" || block.state === "PAUSED") && !block.reorderUnlocked;
  const q = p.search.trim().toLocaleLowerCase("pl");
  const itemOf = (id: string | null) => agenda.find((a) => a.id === id) ?? null;
  const itemLabel = (a: AgendaRef | null) => (a ? (a.unnumbered || !a.number ? a.title : `${a.number}. ${a.title}`) : "Poza porządkiem");

  // Grupy wg punktów porządku w kolejności bloku (punkt może wrócić później - nowa grupa).
  const groups = useMemo(() => {
    const out: { key: string; item: AgendaRef | null; rows: { v: BlockViewVote; pos: number }[] }[] = [];
    votes.forEach((v, i) => {
      const last = out[out.length - 1];
      if (!last || last.item?.id !== (v.agendaItemId ?? undefined) && !(last.item === null && !v.agendaItemId)) out.push({ key: `${v.agendaItemId ?? "x"}-${i}`, item: itemOf(v.agendaItemId), rows: [] });
      out[out.length - 1].rows.push({ v, pos: i + 1 });
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [votes, agenda]);
  const matches = (v: BlockViewVote, pos: number) => !q || v.title.toLocaleLowerCase("pl").includes(q) || String(pos) === q || (v.number != null && `#${v.number}` === q) || String(v.number ?? "") === q;

  // Wskazana pozycja zawsze widoczna na liście (także po zmianie z zewnątrz).
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-vid="${p.selectedId}"]`);
    if (el && listRef.current) {
      const box = listRef.current.getBoundingClientRect(), r = el.getBoundingClientRect();
      if (r.top < box.top || r.bottom > box.bottom) el.scrollIntoView({ block: "nearest" });
    }
  }, [p.selectedId]);

  const idx = sel ? votes.indexOf(sel) : -1;
  const prevDone = sel ? [...votes.slice(0, idx)].reverse().find((v) => v.status === "CLOSED") ?? null
    : [...votes].reverse().find((v) => v.status === "CLOSED") ?? null;
  const editable = !p.closed;
  const canChange = (v: BlockViewVote) => editable && (v.status === "READY" || v.status === "IRRELEVANT");

  return (
    <div className="card block-view" ref={cardRef}>
      <div className="card-header d-flex flex-wrap align-items-center gap-2 py-2">
        <button type="button" className="btn btn-sm" onClick={p.onExit}>Wróć do panelu</button>
        <div className="flex-grow-1 min-w-0">
          <span className="fw-semibold" style={{ overflowWrap: "anywhere" }}>{block.title}</span>
          <span className="badge text-bg-light border ms-2">{BLOCK_STATE_LABEL[block.state ?? "PREPARED"]}</span>
          <span className="small text-body-secondary ms-2" data-testid="block-remaining">pozostało {remaining} z {votes.length}</span>
          {block.reorderUnlocked && <span className="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle ms-2">zmiana kolejności włączona</span>}
        </div>
        <EditPresence resource={`block:${block.id}`} />
        {editable && <BlockStateButtons block={block} onDone={p.onRefresh} />}
        {editable && (
          <div className="dropdown">
            <button className="btn btn-sm dropdown-toggle" type="button" data-bs-toggle="dropdown" aria-expanded="false">Blok</button>
            <ul className="dropdown-menu dropdown-menu-end">
              <li><button type="button" className="dropdown-item" onClick={() => p.onInsert(votes.length)}>Dodaj pozycję na końcu…</button></li>
              <li><button type="button" className="dropdown-item" onClick={p.onAdHoc}>Głosowanie ad hoc…</button></li>
              <li><hr className="dropdown-divider" /></li>
              <li><button type="button" className="dropdown-item" onClick={p.onComposition}>Kolejność i skład…</button></li>
              <li><button type="button" className="dropdown-item" onClick={p.onSettings}>Ustawienia pozycji…</button></li>
              {(block.state === "ACTIVE" || block.state === "PAUSED") && (
                <li><button type="button" className="dropdown-item" onClick={p.onReorderToggle}>{block.reorderUnlocked ? "Wyłącz zmianę kolejności" : "Włącz zmianę kolejności"}</button></li>
              )}
              <li><button type="button" className="dropdown-item" onClick={p.onCopy}>Kopiuj blok</button></li>
            </ul>
          </div>
        )}
      </div>
      <div className="block-view-body">
        <div className="block-view-list">
          <div className="p-2 border-bottom">
            <input type="search" className="form-control form-control-sm" placeholder="Szukaj: tytuł, pozycja, numer" aria-label="Szukaj w bloku"
              value={p.search} onChange={(e) => p.onSearch(e.target.value)} />
          </div>
          <div ref={listRef} className="block-view-scroll" role="listbox" aria-label="Pozycje bloku">
            {groups.map((g) => {
              const rows = g.rows.filter((r) => matches(r.v, r.pos));
              if (!rows.length) return null;
              return (
                <div key={g.key}>
                  <div className="block-view-group small fw-semibold">{itemLabel(g.item)}</div>
                  {rows.map(({ v, pos }) => {
                    const st = positionState(v);
                    const active = v.id === p.selectedId;
                    return (
                      <button key={v.id} type="button" role="option" aria-selected={active} data-vid={v.id}
                        className={`block-view-row${active ? " is-selected" : ""}${v.status === "READY" && !v.skippedAt ? "" : " is-muted"}`}
                        onClick={() => p.onSelect(v.id)}>
                        <span className="mono small text-body-secondary">{pos}.</span>
                        <span className="block-view-title">{v.number != null && <span className="mono small me-1">#{v.number}</span>}{v.title}</span>
                        {/* Przygotowane bez plakietki - wyróżnione są tylko inne stany. */}
                        {(v.status !== "READY" || v.skippedAt) ? <span className={`badge fw-normal ${st.tone}`}>{st.label}</span> : <span />}
                      </button>
                    );
                  })}
                </div>
              );
            })}
            {q && !votes.some((v, i) => matches(v, i + 1)) && <div className="p-3 small text-body-secondary">Brak pozycji.</div>}
          </div>
        </div>

        <div className="block-view-detail">
          {p.live && <div className="mb-3">{p.live}</div>}
          {prevDone && prevDone.id !== p.liveVoteId && (
            <div className="block-view-prev small mb-3">
              <span className="text-body-secondary">Poprzedni wynik</span>{" "}
              <span className="mono">#{prevDone.number}</span> {prevDone.title.length > 80 ? `${prevDone.title.slice(0, 80)}…` : prevDone.title}
              <div className="fw-semibold">{resultLine(prevDone, p.decision)}</div>
            </div>
          )}
          {!sel ? (
            <div className="small text-body-secondary">Wybierz pozycję z listy.</div>
          ) : (
            <div>
              {/* Główna czynność w stałym miejscu; rzadkie operacje w menu. */}
              <div className="d-flex align-items-start gap-2 mb-2">
                <div className="flex-grow-1 min-w-0">
                  <div className="small text-body-secondary">
                    Pozycja {idx + 1} z {votes.length}{sel.number != null ? ` - głosowanie nr ${sel.number}` : ""} - {itemLabel(itemOf(sel.agendaItemId))}
                  </div>
                  <h3 className="h6 mb-0 mt-1" style={{ overflowWrap: "anywhere" }}>{sel.title}</h3>
                </div>
                <span className={`badge fw-normal ${positionState(sel).tone}`}>{positionState(sel).label}</span>
              </div>
              <div className="d-flex flex-wrap gap-1 mb-3 block-view-actions">
                {sel.status === "READY" && (
                  <button className="btn btn-primary" disabled={p.pending || !!p.liveVoteId || p.closed} onClick={() => p.onOpen(sel)}
                    title={p.liveVoteId ? "Inne głosowanie jest w toku" : undefined}>Otwórz głosowanie</button>
                )}
                {(sel.status === "CLOSED" || sel.status === "INTERRUPTED") && <button className="btn" onClick={() => p.onReport(sel)}>Raport PDF</button>}
                {canChange(sel) && sel.status === "READY" && <button className="btn" disabled={p.pending} onClick={() => p.onEdit(sel)}>Edytuj</button>}
                {canChange(sel) && sel.status === "READY" && (
                  <button className="btn" disabled={p.pending} onClick={() => p.onSkip(sel, !sel.skippedAt)}>{sel.skippedAt ? "Przywróć" : "Pomiń"}</button>
                )}
                {p.extra?.(sel)}
                {canChange(sel) && (
                  <div className="dropdown">
                    <button className="btn dropdown-toggle" type="button" data-bs-toggle="dropdown" aria-expanded="false" aria-label="Pozycja: więcej czynności">Więcej</button>
                    <ul className="dropdown-menu dropdown-menu-end">
                      <li><button type="button" className="dropdown-item" disabled={locked || idx === 0} onClick={() => p.onShift(sel, -1)}>W górę</button></li>
                      <li><button type="button" className="dropdown-item" disabled={locked || idx === votes.length - 1} onClick={() => p.onShift(sel, 1)}>W dół</button></li>
                      <li><button type="button" className="dropdown-item" onClick={() => p.onMove(sel)}>Przenieś…</button></li>
                      <li><button type="button" className="dropdown-item" onClick={() => p.onInsert(idx)}>Wstaw pozycję przed…</button></li>
                      <li><button type="button" className="dropdown-item" onClick={() => p.onInsert(idx + 1)}>Wstaw pozycję po…</button></li>
                      <li><button type="button" className="dropdown-item" onClick={() => p.onDuplicate(sel)}>Duplikuj</button></li>
                      <li><hr className="dropdown-divider" /></li>
                      <li><button type="button" className="dropdown-item" onClick={() => p.onIrrelevant(sel, sel.status !== "IRRELEVANT")}>
                        {sel.status === "IRRELEVANT" ? "Przywróć (nie jest bezprzedmiotowe)" : "Oznacz jako bezprzedmiotowe"}
                      </button></li>
                    </ul>
                  </div>
                )}
              </div>
              {locked && canChange(sel) && <div className="small text-body-secondary mb-2">Kolejność zablokowana w trakcie prowadzenia bloku.</div>}

              <dl className="block-view-facts small mb-3">
                <dt>Głosuje</dt><dd>{sel.scope ?? "cały skład"}</dd>
                <dt>Rodzaj</dt><dd>{sel.visibility === "SECRET" ? "tajne" : "jawne"}{sel.pollMode ? ", ankieta" : `, ${TYPE[sel.type] ?? sel.type}`}</dd>
                {sel.type === "STANDARD" && !sel.pollMode && <><dt>Większość</dt><dd>{KIND[sel.majorityKind] ?? sel.majorityKind}{sel.majorityKind !== "SIMPLE" ? ` (od ${BASE[sel.majorityBase] ?? sel.majorityBase})` : ""}</dd></>}
                <dt>Kworum</dt>
                <dd className={(sel.voteQuorum ?? { met: p.quorum.met }).met ? "" : "text-danger fw-semibold"}>
                  {sel.voteQuorum ? `obecni ${sel.voteQuorum.present}, wymagane ${sel.voteQuorum.required}` : `obecni ${p.quorum.presentCount}, wymagane ${p.quorum.requiredCount}`}
                </dd>
                {!!sel.excludedNames?.length && <><dt>Wyłączeni</dt><dd>{sel.excludedNames.join(", ")}</dd></>}
                {sel.status === "CLOSED" && <><dt>Wynik</dt><dd className="fw-semibold">{resultLine(sel, p.decision)}</dd></>}
              </dl>
              {sel.description && <p className="small mb-2" style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{sel.description}</p>}
              {sel.options.length > 0 && (
                <ol className="small mb-2 ps-3">
                  {sel.options.map((o, i) => <li key={i} style={{ overflowWrap: "anywhere" }}>{o.label}</li>)}
                </ol>
              )}
              <IrrelevanceLine vote={sel} />
              {sel.irrelevance?.links && (sel.irrelevance.links.adopted.length > 0 || sel.irrelevance.links.rejected.length > 0) && (
                <div className="small mt-2">
                  <span className="text-body-secondary">Skutki: </span>
                  {sel.irrelevance.links.adopted.length > 0 && <span>przyjęcie czyni bezprzedmiotowymi {sel.irrelevance.links.adopted.length} poz.</span>}
                  {sel.irrelevance.links.adopted.length > 0 && sel.irrelevance.links.rejected.length > 0 && "; "}
                  {sel.irrelevance.links.rejected.length > 0 && <span>odrzucenie czyni bezprzedmiotowymi {sel.irrelevance.links.rejected.length} poz.</span>}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
