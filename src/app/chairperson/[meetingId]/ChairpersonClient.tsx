"use client";

import { fmtWeight, type ResultWeights } from "@/lib/weightedVotes";
import { ChairDesk } from "@/components/chair/ChairDesk";
import { useEffect, useState } from "react";
import { meetingNameWithDate } from "@/lib/meetingName";
import { IconCheck, IconChevronRight, IconClose } from "@/components/ui/Icon";

const C = {
  ink: "#0F1115", ink2: "#3A3F49", ink3: "#6B7180",
  accent: "#1B4FB7", yes: "#1F7A3A", no: "#C8102E", abstain: "#B8860B",
  rule: "rgba(15,17,21,0.10)", ruleSoft: "rgba(15,17,21,0.06)",
  hlAccent: "rgba(27,79,183,0.08)", hlYes: "rgba(31,122,58,0.12)",
  hlNo: "rgba(200,16,46,0.10)", hlAbstain: "rgba(184,134,11,0.14)",
  hlNoStrong: "rgba(200,16,46,0.06)", hlWarn: "rgba(184,134,11,0.08)",
};
const FONT = `var(--pres-font, 'Outfit', system-ui, -apple-system, "Segoe UI", Roboto, sans-serif)`;

interface Entry {
  id: string; userName: string; groupShort: string | null; functionTitle?: string | null;
  isGuest?: boolean; entryType: string; priority?: boolean; status: string;
  startedAt: string | null; timeLimitSec: number | null; timeAdjustmentSec: number;
}
interface ChairData {
  organization?: { name: string | null; logoUrl: string | null };
  meeting: { id: string; number: string; name: string; status: string; scheduledAt: string };
  counts: { eligible: number; present: number; absent: number };
  quorum: { met: boolean; need: number };
  currentItem: { number: string; title: string; status: string; unnumbered?: boolean } | null;
  upcomingItems: { id?: string; number: string; title: string; status: string; unnumbered?: boolean }[];
  agendaProgress?: { current: number | null; total: number };
  speakerList: { entries: Entry[] } | null;
  formalMotions?: { id: string; userName: string; groupShort: string | null; status: string; startedAt: string | null; timeLimitSec: number | null; timeAdjustmentSec: number }[];
  discussionClock?: { mode: string; scope: string; budgetSec: number | null; elapsedSec: number; running: boolean } | null;
  isBreak?: boolean; breakUntil?: string | null; breakMessage?: string | null;
  activeVote: {
    id: string; number: number | null; title: string; type: string; visibility: string;
    eligibleCount: number; presentCount: number;
    liveYes: number | null; liveNo: number | null; liveAbstain: number | null;
    liveCastCount: number; liveOptions: { label: string; count: number }[];
    notVoted: { name: string; groupShort: string | null }[];
  } | null;
  lastClosedVote: { id: string; number: number | null; title: string; type: string; visibility: string; resultYes: number; resultNo: number; resultAbstain: number; resultCastCount: number; resultPassed: boolean | null; resultQuorumMet?: boolean | null; weights?: ResultWeights | null; resumptionOf?: number | null; closedAt: string | null; options: { label: string; count: number; positionNumber?: string | null; yes: number; no: number; abstain: number }[]; named: { yes: (string | null)[]; no: (string | null)[]; abstain: (string | null)[] } | null } | null;
  messages: { id: string; content: string; publishedAt: string }[];
  block?: {
    title: string; state: string; remaining: number; total: number;
    items: { id: string; pos: number; number: number | null; title: string; status: string; skipped: boolean; description: string | null; item: string | null; scope: string | null; secret: boolean; type: string;
      majority: string | null; options: string[]; effects: { adopted: number; rejected: number } | null; causes: (number | null)[];
      result: { yes: number; no: number; abstain: number; cast: number; passed: boolean | null } | null }[];
  } | null;
  questions?: { enabled: boolean; candidates: { id: string; title: string }[]; active: { voteId: string; voteTitle: string; open: boolean; entries: { id: string; userName: string; status: string; startedAt: string | null; timeLimitSec: number | null; timeAdjustmentSec: number }[] } | null } | null;
}

async function chairPost(url: string, body?: object) {
  const r = await fetch(url, { method: "POST", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) {
    const { notifyFailure } = await import("@/lib/feedback");
    await notifyFailure(r);
  }
}

function fmtClock(sec: number): string {
  const neg = sec < 0; const s = Math.abs(sec);
  const mm = Math.floor(s / 60), ss = s % 60;
  return `${neg ? "−" : ""}${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}
function nowHHMM(): string {
  return new Date().toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" });
}
function entryBadge(entryType: string, priority?: boolean): { label: string; color: string; bg: string } | null {
  if (entryType === "FORMAL_MOTION") return { label: "Wniosek formalny", color: C.no, bg: C.hlNo };
  if (entryType === "AD_VOCEM") return { label: "Ad vocem", color: C.accent, bg: "rgba(27,79,183,0.10)" };
  if (priority) return { label: "Priorytet", color: C.abstain, bg: C.hlAbstain };
  return null;
}

export function ChairpersonClient({ meetingId }: { meetingId: string }) {
  const [data, setData] = useState<ChairData | null>(null);
  const [denied, setDenied] = useState(false);
  const [clock, setClock] = useState(nowHHMM());
  const [, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch(`/api/chairperson/${meetingId}`, { cache: "no-store" });
        if (!alive) return;
        if (r.ok) { setData(await r.json()); setDenied(false); }
        // Odebrana funkcja przewodniczącego (albo wylogowanie): bez pozostawionych danych ekranu.
        else if (r.status === 401 || r.status === 403) { setData(null); setDenied(true); }
      } catch { /* ignore */ }
    };
    load();
    const poll = setInterval(load, 1500);
    return () => { alive = false; clearInterval(poll); };
  }, [meetingId]);

  useEffect(() => {
    const t = setInterval(() => { setClock(nowHHMM()); setTick((x) => x + 1); }, 1000);
    return () => clearInterval(t);
  }, []);

  if (denied) return <div role="alert" style={{ padding: 40, fontFamily: FONT, color: C.ink3 }}>Brak dostępu do ekranu przewodniczącego tego posiedzenia.</div>;
  if (!data) return <div style={{ padding: 40, fontFamily: FONT, color: C.ink3 }}>Wczytywanie…</div>;

  const speaking = data.speakerList?.entries.find((e) => e.status === "SPEAKING") ?? null;
  const waiting = data.speakerList?.entries.filter((e) => e.status === "WAITING") ?? [];
  const vote = data.activeVote;
  const isVoting = vote != null;
  const isBreak = data.isBreak && !isVoting;

  // Wnioski formalne: ktoś przemawia lub zapisany w kolejce wniosków.
  const motions = data.formalMotions ?? [];
  const motionSpeaking = motions.find((m) => m.status === "SPEAKING") ?? null;
  const motionsWaiting = motions.filter((m) => m.status === "WAITING");
  // #6: widok wniosków przejmuje ekran TYLKO gdy ktoś w ich ramach przemawia.
  // Same oczekujące wnioski nie przełączają ekranu (może trwać inne przemówienie).
  const hasMotionSpeaking = motionSpeaking != null;

  // Trzymanie wyników: przez 25 s po zamknięciu głosowania pokazujemy pełny wynik (jak prezentacja).
  const lcv = data.lastClosedVote;
  const holdResults = !isVoting && !isBreak && lcv?.closedAt
    ? (Date.now() - new Date(lcv.closedAt).getTime()) / 1000 < 25
    : false;

  // Dyskusja pokazuje się, gdy ktoś przemawia LUB ktokolwiek jest zapisany (#9).
  const hasDiscussion = speaking != null || waiting.length > 0;

  return (
    <div className="container-fluid py-3 px-3" style={{ background: "#FFFFFF", minHeight: "100vh", fontFamily: FONT, color: C.ink }}>
      <Header data={data} clock={clock} />
      <div className="row g-3 align-items-start">
        <div className="col-12 col-lg-8 col-xl-9 d-flex flex-column gap-3 min-w-0">
          <ItemBanner item={data.currentItem} />
          {isBreak ? <BreakView data={data} clock={clock} />
            : isVoting ? <VotingView vote={vote!} />
            : holdResults && lcv ? <ResultsHoldView vote={lcv} />
            : hasMotionSpeaking ? <FormalMotionsChairView speaking={motionSpeaking} waiting={motionsWaiting} />
            : hasDiscussion ? <DiscussionView speaking={speaking} clock={data.discussionClock} waiting={waiting} />
            : <IdleView data={data} />}
          {data.block && <BlockChairPanel block={data.block} questionsOn={!!data.questions?.enabled} questionsVoteId={data.questions?.active?.open ? data.questions.active.voteId : null} />}
        </div>
        <div className="col-12 col-lg-4 col-xl-3 d-flex flex-column gap-3">
          <ChairDesk meetingId={meetingId} canManage />
          <SidePanels data={data} isVoting={isVoting} />
        </div>
      </div>
    </div>
  );
}

// #10 - widok wniosków formalnych u przewodniczącego: aktualnie przemawiający + licznik + kolejka.
function FormalMotionsChairView({ speaking, waiting }: {
  speaking: NonNullable<ChairData["formalMotions"]>[number] | null;
  waiting: NonNullable<ChairData["formalMotions"]>;
}) {
  const limit = speaking ? (speaking.timeLimitSec ?? 0) + (speaking.timeAdjustmentSec ?? 0) : 0;
  const elapsed = speaking?.startedAt ? Math.floor((Date.now() - new Date(speaking.startedAt).getTime()) / 1000) : 0;
  const remaining = limit > 0 ? limit - elapsed : null;
  const over = remaining != null && remaining < 0;
  const fmt = (s: number) => `${s < 0 ? "-" : ""}${String(Math.floor(Math.abs(s) / 60)).padStart(2, "0")}:${String(Math.abs(s) % 60).padStart(2, "0")}`;
  return (
    <>
      <StateLabel color={C.no} text="Wnioski formalne" />
      {speaking ? (
        <div style={{ background: "#FFFFFF", border: `2px solid ${C.no}`, borderRadius: 8, padding: "18px 24px" }}>
          <div className="small" style={{ color: C.no, fontWeight: 700 }}>Trwa wniosek formalny</div>
          <div style={{ fontSize: "clamp(1.625rem, 3vw, 2.25rem)", fontWeight: 700, marginTop: 6, lineHeight: 1.1 }}>{speaking.userName}</div>
          {speaking.groupShort && <div style={{ fontSize: 18, color: C.ink3, marginTop: 2 }}>Klub „{speaking.groupShort}"</div>}
          <div style={{ fontSize: 48, fontWeight: 700, marginTop: 12, fontVariantNumeric: "tabular-nums", color: over ? C.no : C.ink }}>
            {limit > 0 ? fmt(remaining!) : fmt(elapsed)}
          </div>
          {limit > 0 && <div style={{ fontSize: 13, color: C.ink3 }}>limit {fmt(limit)}</div>}
        </div>
      ) : (
        <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: "18px 24px", fontSize: 18, color: C.ink2 }}>
          Zgłoszono wnioski formalne - oczekują na udzielenie głosu.
        </div>
      )}
      <div style={{ background: C.hlWarn, border: `1px solid rgba(184,134,11,0.4)`, borderRadius: 8, padding: "14px 18px" }}>
        <div className="small" style={{ color: C.abstain, fontWeight: 700 }}>Kolejka wniosków ({waiting.length})</div>
        {waiting.length === 0 ? <div style={{ fontSize: 13, color: C.ink3, marginTop: 6 }}>Brak oczekujących</div> : (
          <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
            {waiting.map((e, i) => (
              <div key={e.id} style={{ fontSize: 16, fontWeight: 600 }}>
                {i + 1}. {e.userName}{e.groupShort ? <span style={{ color: C.ink3, fontWeight: 400 }}> (klub „{e.groupShort}")</span> : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

// Pełny wynik trzymany chwilę po zamknięciu głosowania (jawne: z listą imienną).
function ResultsHoldView({ vote }: { vote: NonNullable<ChairData["lastClosedVote"]> }) {
  const named = vote.named;
  const isList = vote.type === "LIST";
  const isPackage = vote.type === "PACKAGE";
  const isQuorum = vote.type === "QUORUM";
  // Brak kworum: bez rozstrzygnięcia. Pakiet: rozstrzygnięcia po pozycjach. Ankieta i lista: bez etykiety.
  const label = isQuorum
    ? (vote.resultPassed ? "Kworum potwierdzone" : "Brak kworum")
    : vote.resultQuorumMet === false && !isList ? "Brak kworum - bez rozstrzygnięcia"
    : isPackage || vote.resultPassed == null ? null
    : (vote.resultPassed ? "Przyjęto" : "Odrzucono");
  return (
    <>
      {label && <StateLabel color={vote.resultQuorumMet === false && !isQuorum ? C.ink3 : vote.resultPassed ? C.yes : C.no} text={label} />}
      <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: "18px 24px" }}>
        <div className="small" style={{ color: C.ink3, fontWeight: 600 }}>
          Wynik - głosowanie nr {vote.number ?? "-"} {isList ? "(lista)" : isPackage ? "(pakiet)" : isQuorum ? "(kworum)" : ""}
          {vote.resumptionOf != null && <> - reasumpcja głosowania nr {vote.resumptionOf}</>}
        </div>
        <div style={{ fontSize: "clamp(1.375rem, 2.8vw, 2.125rem)", fontWeight: 700, marginTop: 6, lineHeight: 1.2, overflowWrap: "anywhere" }}>{vote.title}</div>

        {isQuorum ? (
          <div style={{ marginTop: 16, fontSize: 22, fontWeight: 700 }}>
            Potwierdziło obecność: {vote.resultCastCount}
          </div>
        ) : isList ? (
          <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 6 }}>
            {[...vote.options].sort((a, b) => b.count - a.count).map((o, i) => (
              <div key={i} style={{ display: "flex", justifyContent: "space-between", background: "rgba(27,79,183,0.06)", borderRadius: 8, padding: "8px 18px", fontSize: 18 }}>
                <span style={{ fontWeight: 600 }}>{o.label}</span>
                <span style={{ fontWeight: 700, color: C.accent }}>{vote.visibility === "SECRET" ? "-" : o.count}</span>
              </div>
            ))}
          </div>
        ) : isPackage ? (
          <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 6 }}>
            {vote.options.map((o, i) => (
              <div key={i} className="d-flex flex-wrap align-items-center" style={{ columnGap: 14, rowGap: 2, background: "rgba(27,79,183,0.06)", borderRadius: 8, padding: "8px 18px", fontSize: 17 }}>
                <span className="me-auto" style={{ fontWeight: 600 }}>{o.positionNumber ?? i + 1}. {o.label}</span>
                <span style={{ color: C.yes, fontWeight: 700 }}>za {vote.visibility === "SECRET" ? "-" : o.yes}</span>
                <span style={{ color: C.no, fontWeight: 700 }}>przeciw {vote.visibility === "SECRET" ? "-" : o.no}</span>
                <span style={{ color: C.abstain, fontWeight: 700 }}>wstrz. {vote.visibility === "SECRET" ? "-" : o.abstain}</span>
              </div>
            ))}
          </div>
        ) : (
          <>
            <div className="d-flex flex-wrap" style={{ columnGap: 24, rowGap: 4, marginTop: 16, fontSize: 22, fontWeight: 700 }}>
              <span style={{ color: C.yes }}>Za {vote.resultYes}</span>
              <span style={{ color: C.no }}>Przeciw {vote.resultNo}</span>
              <span style={{ color: C.abstain }}>Wstrzym. {vote.resultAbstain}</span>
            </div>
            {named && (
              <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
                {named.yes.length > 0 && <div><b style={{ color: C.yes }}>Za:</b> {named.yes.join(", ")}</div>}
                {named.no.length > 0 && <div><b style={{ color: C.no }}>Przeciw:</b> {named.no.join(", ")}</div>}
                {named.abstain.length > 0 && <div><b style={{ color: C.abstain }}>Wstrzymało się:</b> {named.abstain.join(", ")}</div>}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

function Header({ data, clock }: { data: ChairData; clock: string }) {
  const org = data.organization;
  return (
    <div className="d-flex align-items-center justify-content-between flex-wrap gap-3" style={{ padding: "4px 6px 12px", borderBottom: `1px solid ${C.rule}`, marginBottom: 12 }}>
      <div className="d-flex align-items-center gap-3 min-w-0">
        {org?.logoUrl && (
          <img src={org.logoUrl} alt="" style={{ height: 48, width: "auto", objectFit: "contain", flexShrink: 0 }} />
        )}
        <div>
          {org?.name && <div className="small" style={{ color: C.ink3, fontWeight: 600 }}>{org.name}</div>}
          <div style={{ fontSize: 15, fontWeight: 600 }}>{data.meeting.scheduledAt ? meetingNameWithDate(data.meeting.name, data.meeting.scheduledAt) : data.meeting.name}</div>
        </div>
      </div>
      <div style={{ display: "flex", gap: 20, alignItems: "center" }}>
        <Stat label="Godzina" value={clock} />
        {data.agendaProgress?.current != null && <Stat label="Punkt" value={`${data.agendaProgress.current} / ${data.agendaProgress.total}`} />}
      </div>
    </div>
  );
}
function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ textAlign: "right" }}>
      <div className="small" style={{ color: C.ink3 }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{value}</div>
    </div>
  );
}

function ItemBanner({ item }: { item: ChairData["currentItem"] }) {
  return (
    <div style={{ background: C.hlAccent, border: `1px solid ${C.accent}`, padding: "16px 22px" }}>
      <div className="small" style={{ color: C.accent, fontWeight: 600 }}>Punkt porządku obrad</div>
      <div style={{ fontSize: "clamp(1.5rem, 3.2vw, 2.5rem)", fontWeight: 700, marginTop: 4, lineHeight: 1.15, overflowWrap: "anywhere" }}>
        {item ? (item.unnumbered || !item.number ? item.title : `Pkt ${item.number}. ${item.title}`) : "Brak aktywnego punktu"}
      </div>
    </div>
  );
}

function StateLabel({ color, text }: { color: string; text: string }) {
  return (
    <div className="small" style={{ display: "flex", alignItems: "center", gap: 8, color, fontWeight: 600 }}>
      <span style={{ width: 9, height: 9, borderRadius: "50%", background: color, display: "inline-block" }} /> {text}
    </div>
  );
}

function DiscussionView({ speaking, clock, waiting }: { speaking: Entry | null; clock: ChairData["discussionClock"]; waiting: Entry[] }) {
  const limit = speaking ? (speaking.timeLimitSec ?? 0) + (speaking.timeAdjustmentSec ?? 0) : 0;
  const elapsed = speaking?.startedAt ? Math.floor((Date.now() - new Date(speaking.startedAt).getTime()) / 1000) : 0;
  const remaining = limit > 0 ? limit - elapsed : elapsed;
  const over = limit > 0 && remaining < 0;
  const netStr = clock ? (clock.mode === "COUNT_DOWN" && clock.budgetSec != null
    ? `${fmtClock(clock.budgetSec - clock.elapsedSec)} / ${fmtClock(clock.budgetSec)}`
    : fmtClock(clock.elapsedSec)) : null;

  return (
    <>
      <StateLabel color={C.accent} text="Trwa dyskusja" />
      {speaking ? (
        <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: "22px 26px" }}>
          <div className="small" style={{ color: C.ink3, fontWeight: 600 }}>Przemawia</div>
          <div className="d-flex align-items-start justify-content-between flex-wrap gap-3" style={{ marginTop: 8 }}>
            <div>
              <div style={{ fontSize: "clamp(1.625rem, 3vw, 2.25rem)", fontWeight: 600, lineHeight: 1.1 }}>{speaking.userName}</div>
              <div style={{ fontSize: 15, color: C.ink2, marginTop: 5 }}>
                {[speaking.functionTitle, speaking.groupShort ? `Klub „${speaking.groupShort}"` : null].filter(Boolean).join(" - ") || "-"}
              </div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 44, fontWeight: 600, fontVariantNumeric: "tabular-nums", lineHeight: 1, color: over ? C.no : C.ink }}>{fmtClock(remaining)}</div>
              <div className="small" style={{ color: C.ink3, marginTop: 2 }}>
                {limit > 0 ? `limit ${fmtClock(limit)}` : "bez limitu"}{netStr ? `  netto ${netStr}` : ""}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: "18px 24px", fontSize: 18, color: C.ink2 }}>
          Zapisano mówców do dyskusji - oczekują na udzielenie głosu.
        </div>
      )}

      <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: "14px 18px" }}>
        <div className="small" style={{ color: C.ink3, fontWeight: 600, marginBottom: 10 }}>Kolejka mówców ({waiting.length})</div>
        {waiting.length === 0 ? <div style={{ fontSize: 13, color: C.ink3 }}>Brak zapisanych mówców</div> : (
          <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
            {waiting.map((e, i) => {
              const badge = entryBadge(e.entryType, e.priority);
              return (
                <div key={e.id} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span style={{ fontSize: 13, color: i === 0 ? C.accent : C.ink3, fontWeight: i === 0 ? 700 : 400, width: 18 }}>{i === 0 ? <IconChevronRight size={14} strokeWidth={2.4} /> : i + 1}</span>
                  <div style={{ flex: 1 }}>
                    <span style={{ fontSize: 15, fontWeight: 600 }}>{e.userName}</span>
                    <span style={{ fontSize: 13, color: C.ink2 }}>
                      {[e.functionTitle, e.groupShort ? `Klub „${e.groupShort}"` : null].filter(Boolean).length > 0
                        ? " - " + [e.functionTitle, e.groupShort ? `Klub „${e.groupShort}"` : null].filter(Boolean).join(" - ") : ""}
                    </span>
                  </div>
                  {badge && <span className="small" style={{ fontWeight: 600, color: badge.color, background: badge.bg, padding: "2px 8px", borderRadius: 5}}>{badge.label}</span>}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}

function VotingView({ vote }: { vote: NonNullable<ChairData["activeVote"]> }) {
  const secret = vote.visibility === "SECRET";
  const isList = vote.type === "LIST";
  const isPackage = vote.type === "PACKAGE";
  const isQuorum = vote.type === "QUORUM";

  const typeLabel = isList ? "lista" : isPackage ? "pakiet" : isQuorum ? "kworum" : (secret ? "tajne" : "jawne");

  return (
    <>
      <StateLabel color={C.no} text="Trwa głosowanie" />
      <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: "18px 24px" }}>
        <div className="small" style={{ color: C.ink3, fontWeight: 600 }}>
          Głosowanie nr {vote.number ?? "-"} - {typeLabel}
        </div>
        <div style={{ fontSize: "clamp(1.375rem, 3.2vw, 2.5rem)", fontWeight: 700, marginTop: 6, lineHeight: 1.2, overflowWrap: "anywhere" }}>{vote.title}</div>

        {(isList || isPackage) && vote.liveOptions.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 16 }}>
            {vote.liveOptions.map((o, i) => (
              <div key={i} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: "rgba(27,79,183,0.06)", borderRadius: 8, padding: "8px 18px" }}>
                <span style={{ fontSize: 16, fontWeight: 600 }}>{o.label}</span>
                <span style={{ fontSize: 24, fontWeight: 700, color: C.accent, fontVariantNumeric: "tabular-nums" }}>{secret ? "-" : o.count}</span>
              </div>
            ))}
            <div style={{ fontSize: 13, color: C.ink3, marginTop: 4 }}>
              {isPackage ? "Głosowanie pakietowe - wyniki per pozycja" : "Głosowanie na liście - liczba głosów"}
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 16 }}>
            {[
              { label: "Głosowało", value: vote.liveCastCount, color: C.accent, bg: "rgba(27,79,183,0.10)" },
              ...(isQuorum ? [] : [
                { label: "Za", value: vote.liveYes, color: C.yes, bg: C.hlYes },
                { label: "Przeciw", value: vote.liveNo, color: C.no, bg: C.hlNo },
                { label: "Wstrzymało się", value: vote.liveAbstain, color: C.abstain, bg: C.hlAbstain },
              ]),
            ].map((t) => (
              <div key={t.label} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: t.bg, borderRadius: 8, padding: "8px 18px" }}>
                <span style={{ fontSize: 15, fontWeight: 600, color: t.color }}>{t.label}</span>
                <span style={{ fontSize: 26, fontWeight: 700, color: t.color, fontVariantNumeric: "tabular-nums" }}>
                  {secret && t.label !== "Głosowało" ? "-" : (t.value ?? 0)}
                </span>
              </div>
            ))}
          </div>
        )}

        <div style={{ marginTop: 12, fontSize: 14, color: C.ink2, textAlign: "center" }}>
          {isQuorum ? "Sprawdzenie kworum - " : ""}Oddano <b>{vote.liveCastCount}</b> z {vote.presentCount} obecnych
        </div>
      </div>

      {vote.notVoted.length > 0 && (
        <div style={{ background: C.hlWarn, border: `1px solid rgba(184,134,11,0.4)`, borderRadius: 8, padding: "14px 18px" }}>
          <div className="small" style={{ color: C.abstain, fontWeight: 700 }}>Jeszcze nie oddali głosu ({vote.notVoted.length})</div>
          <div style={{ marginTop: 10, display: "flex", flexWrap: "wrap", gap: 8 }}>
            {vote.notVoted.map((p, i) => (
              <span key={i} style={{ fontSize: 15, fontWeight: 600, background: "#FFFFFF", border: `1px solid rgba(15,17,21,0.15)`, borderRadius: 20, padding: "5px 14px" }}>
                {p.name}{p.groupShort ? <span style={{ color: C.ink3, fontWeight: 400 }}> ({p.groupShort})</span> : null}
              </span>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

function BreakView({ data, clock }: { data: ChairData; clock: string }) {
  let countdown: { text: string; over: boolean } | null = null;
  if (data.breakUntil) {
    const diffMs = new Date(data.breakUntil).getTime() - Date.now();
    const over = diffMs < 0;
    const s = Math.floor(Math.abs(diffMs) / 1000);
    const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
    const body = hh > 0 ? `${hh}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
    countdown = { text: `${over ? "−" : ""}${body}`, over };
  }
  const resumeAt = data.breakUntil ? new Date(data.breakUntil).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" }) : null;
  return (
    <>
      <StateLabel color={C.abstain} text="Przerwa" />
      <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: "34px 24px", textAlign: "center" }}>
        <div style={{ fontSize: 13, color: C.ink2 }}>Przerwa w obradach</div>
        {countdown ? (
          <>
            <div style={{ fontSize: 72, fontWeight: 700, fontVariantNumeric: "tabular-nums", lineHeight: 1, marginTop: 12, color: countdown.over ? C.no : C.ink }}>{countdown.text}</div>
            {resumeAt && !countdown.over && <div style={{ fontSize: 14, color: C.ink3, marginTop: 10 }}>Wznowienie o {resumeAt}</div>}
          </>
        ) : (
          <div style={{ fontSize: 14, color: C.ink3, marginTop: 12 }}>Godzina: {clock}</div>
        )}
        {data.breakMessage && <div style={{ fontSize: 15, color: C.ink, marginTop: 12 }}>{data.breakMessage}</div>}
      </div>
    </>
  );
}

function IdleView({ data }: { data: ChairData }) {
  return (
    <>
      <StateLabel color={C.ink3} text="Oczekiwanie - brak aktywnej dyskusji i głosowania" />
      <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: 24 }}>
        <div className="small" style={{ color: C.ink3, fontWeight: 600 }}>Stan posiedzenia</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 10, marginTop: 16 }}>
          <MiniStat value={data.counts.present} label="Obecni" />
          <MiniStat value={data.counts.absent} label="Nieobecni" />
          <MiniStat value={`${data.agendaProgress?.current ?? "-"} / ${data.agendaProgress?.total ?? "-"}`} label="Punkt" />
        </div>
      </div>
      {data.lastClosedVote && (
        <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: "14px 18px" }}>
          <div className="small" style={{ color: C.ink3, fontWeight: 600 }}>Ostatni wynik - głosowanie nr {data.lastClosedVote.number ?? "-"}</div>
          <div style={{ fontSize: 16, fontWeight: 600, marginTop: 4 }}>{data.lastClosedVote.title}</div>
          <div className="d-flex flex-wrap" style={{ columnGap: 16, rowGap: 2, marginTop: 8, fontSize: 15 }}>
            <span style={{ color: C.yes, fontWeight: 600 }}>Za {data.lastClosedVote.resultYes}</span>
            <span style={{ color: C.no, fontWeight: 600 }}>Przeciw {data.lastClosedVote.resultNo}</span>
            <span style={{ color: C.abstain, fontWeight: 600 }}>Wstrzym. {data.lastClosedVote.resultAbstain}</span>
          </div>
          {data.lastClosedVote.weights && (
            <div className="d-flex flex-wrap" data-weights style={{ columnGap: 16, rowGap: 2, marginTop: 4, fontSize: 15 }}>
              <span style={{ color: C.yes, fontWeight: 600 }}>Głosy za {fmtWeight(data.lastClosedVote.weights.yes)}</span>
              <span style={{ color: C.no, fontWeight: 600 }}>przeciw {fmtWeight(data.lastClosedVote.weights.no)}</span>
              <span style={{ color: C.abstain, fontWeight: 600 }}>wstrzym. {fmtWeight(data.lastClosedVote.weights.abstain)}</span>
              {data.lastClosedVote.weights.threshold != null && data.lastClosedVote.weights.majorityByWeight && <span style={{ color: C.ink3 }}>próg {fmtWeight(data.lastClosedVote.weights.threshold)}</span>}
            </div>
          )}
        </div>
      )}
    </>
  );
}
function MiniStat({ value, label }: { value: string | number; label: string }) {
  return (
    <div style={{ background: C.ruleSoft, borderRadius: 8, padding: 12, textAlign: "center" }}>
      <div style={{ fontSize: 24, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      <div className="small" style={{ color: C.ink2 }}>{label}</div>
    </div>
  );
}

function SidePanels({ data, isVoting }: { data: ChairData; isVoting: boolean }) {
  const q = data.quorum; const met = q.met;
  const motions = data.formalMotions ?? [];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ background: met ? "#FFFFFF" : C.hlNoStrong, border: met ? `1px solid ${C.rule}` : `2px solid ${C.no}`, borderRadius: 8, padding: "12px 14px" }}>
        <div className="small" style={{ color: C.ink3, fontWeight: 600 }}>Kworum</div>
        <div style={{ fontSize: 19, fontWeight: 600, color: met ? C.yes : C.no, marginTop: 3 }}>{met ? <><IconCheck size={18} /> Osiągnięte</> : <><IconClose size={18} /> Brak kworum</>}</div>
        <div style={{ fontSize: 13, color: C.ink2, marginTop: 6 }}>Obecni <b>{data.counts.present}</b> / {data.counts.eligible}  wymagane {q.need}</div>
      </div>

      {motions.length > 0 && (
        <div style={{ background: C.hlNoStrong, border: `2px solid ${C.no}`, borderRadius: 8, padding: "12px 14px" }}>
          <div className="small" style={{ display: "flex", alignItems: "center", gap: 6, color: C.no, fontWeight: 700 }}>
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: C.no, display: "inline-block" }} /> Wnioski formalne ({motions.length})
          </div>
          <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
            {motions.map((mo, i) => (
              <div key={mo.id} style={{ fontSize: 14 }}>
                <b>{i + 1}. {mo.userName}</b>{mo.groupShort ? <span className="small" style={{ color: C.ink3 }}> ({mo.groupShort})</span> : null}
              </div>
            ))}
          </div>
        </div>
      )}

      {data.questions?.active && <QuestionsChairPanel q={data.questions.active} />}
      {data.questions && !data.questions.active?.open && data.questions.candidates.length > 0 && (
        <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: "12px 14px" }}>
          <div className="small" style={{ color: C.ink3, fontWeight: 600 }}>Pytania przed głosowaniem</div>
          <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            {data.questions.candidates.map((c) => (
              <div key={c.id} className="d-flex align-items-center gap-2" style={{ fontSize: 13 }}>
                <span className="flex-grow-1" style={{ overflowWrap: "anywhere" }}>{c.title}</span>
                <button className="btn btn-sm" onClick={() => chairPost(`/api/votes/${c.id}/questions`, { open: true })}>Otwórz zapisy</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {isVoting && data.speakerList && (data.speakerList.entries.filter((e) => e.status === "WAITING").length > 0) && (
        <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: "12px 14px" }}>
          <div className="small" style={{ color: C.ink3, fontWeight: 600 }}>Kolejka mówców</div>
          <div style={{ marginTop: 6, fontSize: 13, color: C.ink3 }}>Wstrzymana na czas głosowania</div>
        </div>
      )}

      <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: "12px 14px" }}>
        <div className="small" style={{ color: C.ink3, fontWeight: 600 }}>Porządek obrad</div>
        <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
          {data.currentItem && (
            <div style={{ fontSize: 14, fontWeight: 600, color: C.accent }}>{data.currentItem.unnumbered || !data.currentItem.number ? "" : `${data.currentItem.number}. `}{data.currentItem.title}</div>
          )}
          {data.upcomingItems.map((a) => (
            <div key={a.id ?? `${a.number}-${a.title}`} style={{ fontSize: 13, color: C.ink2 }}>{a.unnumbered || !a.number ? "" : `${a.number}. `}{a.title}</div>
          ))}
        </div>
      </div>

      {data.messages.length > 0 && (
        <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: "12px 14px" }}>
          <div className="small" style={{ color: C.ink3, fontWeight: 600 }}>Komunikaty</div>
          <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            {data.messages.map((msg) => (
              <div key={msg.id} style={{ fontSize: 13, color: C.ink2 }}>{msg.content}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Pytania przed głosowaniem: kolejka z udzielaniem głosu i zamykaniem zapisów (te same trasy co operator). */
function QuestionsChairPanel({ q }: { q: NonNullable<NonNullable<ChairData["questions"]>["active"]> }) {
  const speaking = q.entries.find((e) => e.status === "SPEAKING") ?? null;
  const waiting = q.entries.filter((e) => e.status === "WAITING");
  return (
    <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8, padding: "12px 14px" }} data-testid="chair-questions">
      <div className="small d-flex align-items-center gap-2" style={{ color: C.ink3, fontWeight: 600 }}>
        <span className="flex-grow-1">Pytania ({q.entries.length}){q.open ? "" : " - zapisy zamknięte"}</span>
        <button className="btn btn-sm" onClick={() => chairPost(`/api/votes/${q.voteId}/questions`, { open: !q.open })}>{q.open ? "Zamknij zapisy" : "Otwórz zapisy"}</button>
      </div>
      <div className="small mt-1" style={{ color: C.ink2, overflowWrap: "anywhere" }}>{q.voteTitle}</div>
      <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
        {speaking && (
          <div className="d-flex align-items-center gap-2" style={{ fontSize: 14 }}>
            <b className="flex-grow-1" style={{ color: C.no }}>{speaking.userName}</b>
            <button className="btn btn-sm" onClick={() => chairPost(`/api/speaker-entries/${speaking.id}/end`)}>Zakończ</button>
          </div>
        )}
        {waiting.map((e, i) => (
          <div key={e.id} className="d-flex align-items-center gap-2" style={{ fontSize: 14 }}>
            <span className="flex-grow-1">{i + 1}. {e.userName}</span>
            {i === 0 && !speaking && <button className="btn btn-sm" onClick={() => chairPost(`/api/speaker-entries/${e.id}/start`)}>Udziel głosu</button>}
          </div>
        ))}
      </div>
    </div>
  );
}

const BLOCK_STATUS: Record<string, string> = { READY: "przygotowane", OPEN: "trwa", CLOSED: "przeprowadzone", IRRELEVANT: "bezprzedmiotowe", INTERRUPTED: "przerwane", CANCELLED: "anulowane" };

/** Przebieg bloku głosowań u przewodniczącego: treść, organ, większość, skutki i wynik każdej pozycji. */
function BlockChairPanel({ block, questionsOn, questionsVoteId }: { block: NonNullable<ChairData["block"]>; questionsOn: boolean; questionsVoteId: string | null }) {
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <div style={{ background: "#FFFFFF", border: `1px solid ${C.rule}`, borderRadius: 8 }} data-testid="chair-block">
      <div style={{ padding: "10px 14px", borderBottom: `1px solid ${C.rule}`, display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
        <b style={{ overflowWrap: "anywhere" }}>{block.title}</b>
        <span className="small" style={{ color: C.ink3 }}>{block.state === "PAUSED" ? "wstrzymany - " : ""}pozostało {block.remaining} z {block.total}</span>
      </div>
      <div style={{ maxHeight: 420, overflowY: "auto" }}>
        {block.items.map((v) => {
          const open = openId === v.id;
          return (
            <div key={v.id} style={{ borderBottom: `1px solid ${C.ruleSoft}` }}>
              <button type="button" onClick={() => setOpenId(open ? null : v.id)} aria-expanded={open}
                style={{ display: "grid", gridTemplateColumns: "2.2rem 2.8rem minmax(0,1fr) auto", gap: 8, width: "100%", padding: "8px 14px", background: v.status === "OPEN" ? C.hlAccent : "none", border: 0, textAlign: "left", color: v.status === "READY" && !v.skipped ? C.ink : C.ink3, fontSize: 14 }}>
                <span style={{ fontVariantNumeric: "tabular-nums" }}>{v.pos}.</span>
                <span style={{ fontVariantNumeric: "tabular-nums" }}>{v.number != null ? `#${v.number}` : ""}</span>
                <span style={{ overflowWrap: "anywhere" }}>{v.title}</span>
                <span className="small" style={{ whiteSpace: "nowrap" }}>
                  {v.result && v.type === "STANDARD" ? <b style={{ color: v.result.passed == null ? C.abstain : v.result.passed ? C.yes : C.no }}>{v.result.passed == null ? "nierozstrzygnięte" : v.result.passed ? "przyjęto" : "odrzucono"}</b>
                    : v.skipped && v.status === "READY" ? "pominięte" : BLOCK_STATUS[v.status] ?? v.status}
                </span>
              </button>
              {open && (
                <div className="small" style={{ padding: "0 14px 10px 5.6rem", color: C.ink2, display: "flex", flexDirection: "column", gap: 4 }}>
                  {v.item && <div>Punkt: {v.item}</div>}
                  <div>Głosuje: {v.scope ?? "cały skład"} - {v.secret ? "tajne" : "jawne"}{v.majority ? ` - większość ${v.majority}` : ""}</div>
                  {v.description && <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{v.description}</div>}
                  {v.options.length > 0 && <ol className="mb-0 ps-3">{v.options.map((o, i) => <li key={i}>{o}</li>)}</ol>}
                  {v.effects && (v.effects.adopted > 0 || v.effects.rejected > 0) && (
                    <div>Skutki: {v.effects.adopted > 0 ? `przyjęcie czyni bezprzedmiotowymi ${v.effects.adopted} poz.` : ""}{v.effects.adopted > 0 && v.effects.rejected > 0 ? "; " : ""}{v.effects.rejected > 0 ? `odrzucenie czyni bezprzedmiotowymi ${v.effects.rejected} poz.` : ""}</div>
                  )}
                  {v.status === "IRRELEVANT" && v.causes.length > 0 && <div>Bezprzedmiotowe po głosowaniu {v.causes.map((n) => (n != null ? `nr ${n}` : "-")).join(", ")}</div>}
                  {v.result && <div>Wynik: za {v.result.yes}, przeciw {v.result.no}, wstrzymało się {v.result.abstain} (głosowało {v.result.cast})</div>}
                  {questionsOn && v.status === "READY" && (
                    <div><button className="btn btn-sm" onClick={() => chairPost(`/api/votes/${v.id}/questions`, { open: questionsVoteId !== v.id })}>{questionsVoteId === v.id ? "Zamknij zapisy do pytań" : "Otwórz zapisy do pytań"}</button></div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
