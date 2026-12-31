import { fmtWeight, isSplitBallot, readResultWeights } from "@/lib/weightedVotes";
import { secretTallyHidden } from "@/lib/secretTally";
import { DECISION_LABEL, opinionView } from "@/lib/registers";
import { sittingsOf } from "@/lib/sittings";
import { prisma } from "@/lib/db";
import { groupOfItem, groupsOf } from "@/lib/jointLabel";
import { comparePl } from "@/lib/sortPl";
import { formatPlDate } from "@/lib/meetingName";
import { formatDateTime, formatTime } from "@/lib/labels";
import { classifyVotePeople } from "@/lib/votePeople";


/**
 * Dane protokołu posiedzenia: obecność, punkty w kolejności, dyskusja (także łączna), głosowania
 * z wynikami z zamknięcia i migawki, wnioski formalne, zdarzenia poza porządkiem, projekty i opinie.
 * Wspólne źródło dla wydruku porządku obrad i generatora protokołu (rozdz. 17).
 */
export type ProtocolDataT = NonNullable<Awaited<ReturnType<typeof buildProtocolData>>>;

export async function buildProtocolData(id: string) {
  const [meeting, settings] = await Promise.all([
    prisma.meeting.findUnique({
      where: { id },
      include: {
        agenda: { orderBy: { order: "asc" } },
        votes: {
          where: { status: "CLOSED" },
          orderBy: { number: "asc" },
          include: {
            roster: true,
            ballots: { include: { selections: true } },
            secretMarkers: { select: { userId: true } },
            options: { orderBy: { order: "asc" } },
          },
        },
        speakerLists: { include: { entries: { orderBy: { order: "asc" } } } },
        participants: { include: { user: { include: { group: true } }, attendance: true } },
      },
    }),
    prisma.settings.findUnique({ where: { id: "singleton" } }),
  ]);
  if (!meeting) return null;
  const mtg = meeting;
  const groupsEnabled = settings?.groupsEnabled === true;

  const nameByUser = new Map<string, string>();
  for (const p of mtg.participants) nameByUser.set(p.userId, `${p.user.firstName} ${p.user.lastName}`);
  const bn = (arr: string[]) => arr.sort((a, b) => comparePl(a, b));

  // ─── Lista obecności (przed porządkiem obrad) ─────────────────────────────
  const eligible = mtg.participants.filter((p) => p.hasVotingRight && !p.excludedFromMeeting);
  const attPresent = eligible
    .filter((p) => p.attendance?.status === "PRESENT")
    .map((p) => ({ name: `${p.user.lastName} ${p.user.firstName}`, club: groupsEnabled ? (p.user.group?.shortName ?? p.user.group?.name ?? null) : null }))
    .sort((a, b) => comparePl(a.name, b.name));
  const attAbsent = eligible
    .filter((p) => p.attendance?.status !== "PRESENT")
    .map((p) => ({ name: `${p.user.lastName} ${p.user.firstName}`, club: groupsEnabled ? (p.user.group?.shortName ?? p.user.group?.name ?? null) : null }))
    .sort((a, b) => comparePl(a.name, b.name));

  // ─── Wyniki głosowań: liczby z wyniku zapisanego przy zamknięciu, osoby z migawki głosowania ──
  type MtgVote = typeof mtg.votes[number];
  const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`;

  function peopleOf(vote: MtgVote) {
    const secret = vote.visibility === "SECRET";
    const votedUserIds = new Set<string>(
      (secret && vote.type !== "QUORUM" ? vote.secretMarkers.map((m) => m.userId) : vote.ballots.map((b) => b.userId))
        .filter((x): x is string => !!x),
    );
    return classifyVotePeople({ voteId: vote.id, secret: vote.visibility === "SECRET", isQuorum: vote.type === "QUORUM", roster: vote.roster, participants: mtg.participants, votedUserIds });
  }

  function namedResult(vote: MtgVote) {
    const secret = vote.visibility === "SECRET";
    const people = peopleOf(vote);
    const choiceByUser = new Map<string, string>();
    if (!secret) for (const b of vote.ballots) if (b.userId && b.choice) choiceByUser.set(b.userId, b.choice);
    // Rozdz. 24: głosowanie ważone - waga przy nazwisku, głos podzielony (art. 411³ KSH) osobno.
    const weighted = vote.weighted && vote.type === "STANDARD";
    const weightByUser = new Map(vote.roster.filter((r) => r.userId).map((r) => [r.userId as string, r.weight]));
    const splitByUser = new Map<string, string>();
    if (!secret && weighted) for (const b of vote.ballots) if (b.userId && isSplitBallot(b)) splitByUser.set(b.userId, `za ${fmtWeight(b.splitYes ?? 0)}, przeciw ${fmtWeight(b.splitNo ?? 0)}, wstrz. ${fmtWeight(b.splitAbstain ?? 0)}`);
    const podzielone: string[] = [];
    const za: string[] = [], przeciw: string[] = [], wstrzym: string[] = [];
    const brak: string[] = [], nieob: string[] = [], wylaczeni: string[] = [];
    for (const p of people) {
      const name = fullName(p) + (weighted && p.userId ? ` (${fmtWeight(weightByUser.get(p.userId) ?? 1)})` : "");
      if (p.category === "EXCLUDED_VOTE") wylaczeni.push(name);
      else if (p.category === "ABSENT") nieob.push(name);
      else if (p.category === "NOT_VOTED") brak.push(name);
      else if (p.category === "VOTED") {
        // Tajne oraz lista i pakiet (wybory na pozycjach, nie jeden wybór): tylko udział.
        if (secret || vote.type !== "STANDARD") continue;
        const c = p.userId ? choiceByUser.get(p.userId) : undefined;
        const sp = p.userId ? splitByUser.get(p.userId) : undefined;
        if (sp) podzielone.push(`${name}: ${sp}`);
        else if (c === "YES") za.push(name); else if (c === "NO") przeciw.push(name); else if (c === "ABSTAIN") wstrzym.push(name); else brak.push(name);
      }
    }
    // Tajne: kartę ma też osoba, która wybrała „Obecny” (obecna, nie głosuje), a kto to był - nie
    // wiadomo. Dlatego w tajnym tylko liczby: głosowało = wynik zamknięcia, nie głosowało = obecni
    // minus głosujący; imiennie wyłącznie nieobecni i wyłączeni.
    const presentCount = people.filter((p) => p.category === "VOTED" || p.category === "NOT_VOTED").length;
    const glosowaloCount = secret ? (vote.resultCastCount ?? 0) : people.filter((p) => p.category === "VOTED").length;
    const counts = {
      za: vote.resultYes ?? za.length,
      przeciw: vote.resultNo ?? przeciw.length,
      wstrzym: vote.resultAbstain ?? wstrzym.length,
      brak: secret ? Math.max(0, presentCount - glosowaloCount) : brak.length,
      nieob: nieob.length, wylaczeni: wylaczeni.length,
      glosowalo: glosowaloCount,
    };
    const rw = weighted && !secretTallyHidden(vote) ? readResultWeights(vote.resultWeights) : null;
    const weights = rw ? { yes: rw.yes, no: rw.no, abstain: rw.abstain, cast: rw.cast, present: rw.fullBodyPresent, threshold: rw.majorityByWeight ? rw.threshold : null } : null;
    return secret
      ? { secret, counts, weights, nieob: bn(nieob), wylaczeni: bn(wylaczeni) }
      : { secret, counts, weights, za: bn(za), przeciw: bn(przeciw), wstrzym: bn(wstrzym), podzielone: bn(podzielone), brak: bn(brak), nieob: bn(nieob), wylaczeni: bn(wylaczeni) };
  }

  // Lista: liczba głosów na kandydaturę z wyniku zamknięcia. Jawna: dodatkowo kto wskazał kandydaturę.
  function listResultNamed(vote: MtgVote) {
    const secret = vote.visibility === "SECRET";
    return vote.options.map((o) => {
      const za: string[] = [];
      if (!secret) for (const b of vote.ballots) {
        const name = b.userId ? nameByUser.get(b.userId) : undefined;
        if (name && b.selections.some((s) => s.optionId === o.id)) za.push(name);
      }
      return { label: o.label, count: o.resultCount ?? za.length, za: secret ? undefined : bn(za) };
    });
  }

  // Pakiet: liczby pozycji z wyniku zamknięcia (tajny: liczniki anonimowe). Jawny: także nazwiska.
  function packageResultNamed(vote: MtgVote) {
    const secret = vote.visibility === "SECRET";
    return vote.options.map((o) => {
      const za: string[] = [], przeciw: string[] = [], wstrzym: string[] = [];
      if (!secret) for (const b of vote.ballots) {
        const name = b.userId ? nameByUser.get(b.userId) : undefined;
        const sel = b.selections.find((s) => s.optionId === o.id);
        if (!name || !sel?.choice) continue;
        if (sel.choice === "YES") za.push(name); else if (sel.choice === "NO") przeciw.push(name); else wstrzym.push(name);
      }
      const yes = secret ? o.secretYes : (o.resultYes ?? za.length);
      const no = secret ? o.secretNo : (o.resultNo ?? przeciw.length);
      const abstain = secret ? o.secretAbstain : (o.resultAbstain ?? wstrzym.length);
      return secret
        ? { label: o.label, yes, no, abstain, passed: o.resultPassed }
        : { label: o.label, yes, no, abstain, passed: o.resultPassed, za: bn(za), przeciw: bn(przeciw), wstrzym: bn(wstrzym) };
    });
  }

  function quorumResult(vote: MtgVote) {
    const present: string[] = [], absent: string[] = [];
    for (const p of peopleOf(vote)) {
      if (p.category === "VOTED") present.push(fullName(p));
      else if (p.category === "ABSENT" || p.category === "NOT_VOTED") absent.push(fullName(p));
    }
    return { present: bn(present), absent: bn(absent) };
  }

  function voteBlockFactory(vote: typeof mtg.votes[number]) {
    const closeTime = vote.closedAt ? formatDateTime(vote.closedAt) : null;
    const base = { voteId: vote.id, number: vote.number, title: vote.title, contextLabel: vote.contextLabel ?? null, scopeLabel: vote.scopeLabel ?? null, type: vote.type as string, closeTime, secret: vote.visibility === "SECRET", passed: vote.resultPassed, eligible: vote.resultEligibleCount };
    if (vote.type === "QUORUM") return { ...base, quorum: quorumResult(vote) };
    const r = namedResult(vote);
    if (vote.type === "LIST") return { ...base, ...r, counts: { ...r.counts, za: 0, przeciw: 0, wstrzym: 0 }, list: listResultNamed(vote) };
    if (vote.type === "PACKAGE") return { ...base, ...r, pkg: packageResultNamed(vote) };
    return { ...base, ...r };
  }
  const voteBlock = voteBlockFactory;
  type PointEntry =
    | { kind: "vote"; vote: ReturnType<typeof voteBlockFactory>; at?: string | null }
    | { kind: "motion"; name: string; time: string | null; at?: string | null };

  // Czas odniesienia głosowania: kiedy się zaczęło (a nie kiedy się skończyło) - to on decyduje,
  // w którym punkcie porządku głosowanie "wydarzyło się" chronologicznie.
  const voteTime = (v: typeof mtg.votes[number]): Date => v.openedAt ?? v.closedAt ?? new Date(0);

  // ─── Wystąpienia: zwykłe/ad vocem trafiają na listę dyskusji punktu; wnioski formalne (w
  // ramach listy mówców punktu LUB w osobnej kolejce na poziomie posiedzenia) trafiają jako
  // odrębne wpisy w chronologii punktu (lub poza porządkiem, jeśli nie mieszczą się w żadnym punkcie).
  const discussionByItem = new Map<string, string[]>();
  // Dyskusja łączna: wspólna lista (klucz - pierwszy punkt grupy), opisywana raz.
  const jointDiscussionByLead = new Map<string, string[]>();
  const formalMotionsByItem = new Map<string, { name: string; time: Date | null }[]>();
  const looseFormalMotions: { name: string; time: Date | null }[] = [];

  for (const sl of mtg.speakerLists) {
    const finished = sl.entries.filter((e) => e.status === "FINISHED" || e.status === "SPEAKING");
    for (const e of finished) {
      const name = e.speakerName ?? (e.userId ? nameByUser.get(e.userId) ?? "" : "");
      if (!name) continue;
      if (e.entryType === "FORMAL_MOTION") {
        const item = { name, time: e.startedAt ?? null };
        const at = sl.agendaItemId ?? sl.jointLeadId;
        if (at) {
          const arr = formalMotionsByItem.get(at) ?? [];
          arr.push(item); formalMotionsByItem.set(at, arr);
        } else {
          looseFormalMotions.push(item);
        }
      } else if (sl.agendaItemId) {
        const label = e.entryType === "AD_VOCEM" ? `${name} (ad vocem)` : name;
        const arr = discussionByItem.get(sl.agendaItemId) ?? [];
        arr.push(label); discussionByItem.set(sl.agendaItemId, arr);
      } else if (sl.jointLeadId) {
        const label = e.entryType === "AD_VOCEM" ? `${name} (ad vocem)` : name;
        const arr = jointDiscussionByLead.get(sl.jointLeadId) ?? [];
        arr.push(label); jointDiscussionByLead.set(sl.jointLeadId, arr);
      }
    }
  }

  // ─── Głosowania ad hoc (bez punktu) - do dopasowania chronologicznego do punktów. ──────────
  const looseVotes = mtg.votes.filter((v) => !v.agendaItemId);
  const votesByItem = new Map<string, typeof mtg.votes>();
  for (const v of mtg.votes) {
    if (!v.agendaItemId) continue;
    const arr = votesByItem.get(v.agendaItemId) ?? [];
    arr.push(v); votesByItem.set(v.agendaItemId, arr);
  }

  // ─── Dopasowanie luźnych głosowań/wniosków formalnych do "okna" punktu, w którym się odbyły. ──
  const visibleAgenda = mtg.agenda.filter((a) => !a.hiddenFromDisplay);
  function windowContains(a: typeof mtg.agenda[number], t: Date): boolean {
    if (!a.startedAt) return false;
    const end = a.completedAt ?? (mtg.currentAgendaItemId === a.id ? null : a.startedAt);
    if (end === null) return t.getTime() >= a.startedAt.getTime();
    return t.getTime() >= a.startedAt.getTime() && t.getTime() <= end.getTime();
  }
  function matchItem(t: Date): string | null {
    for (const a of visibleAgenda) if (windowContains(a, t)) return a.id;
    return null;
  }

  const matchedVotesByItem = new Map<string, typeof mtg.votes>();
  const unmatchedVotes: typeof mtg.votes = [];
  for (const v of looseVotes) {
    const m = matchItem(voteTime(v));
    if (m) { const arr = matchedVotesByItem.get(m) ?? []; arr.push(v); matchedVotesByItem.set(m, arr); }
    else unmatchedVotes.push(v);
  }
  const matchedMotionsByItem = new Map<string, { name: string; time: Date | null }[]>();
  const unmatchedMotions: { name: string; time: Date | null }[] = [];
  for (const m of looseFormalMotions) {
    const target = m.time ? matchItem(m.time) : null;
    if (target) { const arr = matchedMotionsByItem.get(target) ?? []; arr.push(m); matchedMotionsByItem.set(target, arr); }
    else unmatchedMotions.push(m);
  }

  function entriesFor(itemId: string): PointEntry[] {
    const votes = [...(votesByItem.get(itemId) ?? []), ...(matchedVotesByItem.get(itemId) ?? [])];
    const motions = [...(formalMotionsByItem.get(itemId) ?? []), ...(matchedMotionsByItem.get(itemId) ?? [])];
    const entries: (PointEntry & { t: number })[] = [
      ...votes.map((v) => ({ kind: "vote" as const, vote: voteBlock(v), t: voteTime(v).getTime() })),
      ...motions.map((m) => ({ kind: "motion" as const, name: m.name, time: m.time ? formatTime(m.time) : null, t: m.time?.getTime() ?? 0 })),
    ];
    entries.sort((a, b) => a.t - b.t);
    // `at` - moment czynności: wyznacza część posiedzenia, gdy punkt rozpatrywano w kilku częściach.
    return entries.map(({ t, ...rest }) => ({ ...rest, at: t > 0 ? new Date(t).toISOString() : null }));
  }

  // Dyskusja łączna: opis raz przy punkcie prowadzącym (z oznaczeniem punktów), przy pozostałych
  // punktach grupy odesłanie; głosowania zostają przy właściwych punktach.
  // Ściąga i notatki obsługi: do protokołu trafiają wyłącznie treści "do protokołu" i zapisy wypowiedzi.
  const memos = await prisma.agendaItemMemo.findMany({
    where: { agendaItem: { meetingId: mtg.id }, kind: { in: ["PROTOCOL", "SPEECH"] } },
    orderBy: { createdAt: "asc" },
  });
  // Rozdz. 12-13: projekt uchwały punktu i dołączone do punktu opinie komisji (bieżące).
  const drafts = await prisma.resolutionDraft.findMany({ where: { agendaItems: { some: { meetingId: mtg.id } } }, select: { id: true, number: true } });
  const opinions = await prisma.committeeOpinion.findMany({ where: { targetAgendaItem: { meetingId: mtg.id }, supersededById: null, supersededAt: null }, orderBy: { createdAt: "asc" } });
  const opinionViews = await Promise.all(opinions.map(async (o) => ({ itemId: o.targetAgendaItemId, v: await opinionView(prisma, o) })));
  const jointGs = groupsOf(mtg.agenda.map((a) => ({ id: a.id, number: a.number, title: a.title, order: a.order, unnumbered: a.unnumbered, discussionLeadId: a.discussionLeadId })));
  const points = visibleAgenda.map((a) => ({
    id: a.id,
    number: a.number,
    title: a.title,
    isSubItem: a.isSubItem,
    unnumbered: a.unnumbered,
    presenter: a.presenter ?? null,
    proposer: a.proposer ?? null,
    withdrawn: a.status === "WITHDRAWN" ? { note: a.withdrawnNote ?? null, vote: (() => { const v = mtg.votes.find((x) => x.id === a.withdrawnVoteId); return v?.number ? `głosowanie nr ${v.number}` : null; })() } : null,
    committee: (a as { committee?: string | null }).committee ?? null,
    openTime: a.startedAt ? formatTime(a.startedAt) : null,
    closeTime: a.completedAt ? formatTime(a.completedAt) : null,
    discussion: discussionByItem.get(a.id) ?? [],
    draftNumber: drafts.find((d) => d.id === (a as { resolutionDraftId?: string | null }).resolutionDraftId)?.number ?? null,
    opinions: opinionViews.filter((o) => o.itemId === a.id).map(({ v }) => ({
      organ: v.organ, decision: v.decision ? DECISION_LABEL[v.decision] : null, yes: v.yes, no: v.no, abstain: v.abstain,
      date: v.date, content: v.content, source: v.vote ? `głosowanie nr ${v.vote.number}, ${v.vote.meetingName}` : null,
    })),
    protocolNotes: memos.filter((m) => m.agendaItemId === a.id && m.kind === "PROTOCOL").map((m) => m.content),
    speeches: memos.filter((m) => m.agendaItemId === a.id && m.kind === "SPEECH").map((m) => ({ speaker: m.speakerName ?? "", text: m.content, quote: m.isQuote })),
    joint: (() => {
      const g = groupOfItem(jointGs, a.id);
      if (!g) return null;
      const lead = g.items[0];
      return { label: g.label, isLead: lead.id === a.id, leadRef: lead.unnumbered ? lead.title : `pkt ${lead.number}`, speakers: lead.id === a.id ? jointDiscussionByLead.get(g.leadId) ?? [] : [] };
    })(),
    entries: entriesFor(a.id),
  }));

  // ─── Głosowania/wnioski, które nie trafiły do żadnego punktu - "poza porządkiem obrad",
  // wstawiane w dokumencie we właściwym miejscu chronologicznie (nie zawsze na końcu). ──────────
  const looseEntries: (PointEntry & { t: number })[] = [
    ...unmatchedVotes.map((v) => ({ kind: "vote" as const, vote: voteBlock(v), t: voteTime(v).getTime() })),
    ...unmatchedMotions.map((m) => ({ kind: "motion" as const, name: m.name, time: m.time ? formatTime(m.time) : null, t: m.time?.getTime() ?? 0 })),
  ];
  looseEntries.sort((a, b) => a.t - b.t);

  type Block =
    | { kind: "point"; point: typeof points[number] }
    | { kind: "resume"; point: typeof points[number]; entries: PointEntry[] }
    | { kind: "adhoc"; entries: PointEntry[] };

  // Przebieg w chronologii: punkt pojawia się, gdy się zaczął; czynność w punkcie już rozpatrywanym
  // po czynnościach w innym miejscu (np. głosowania bloku) to powrót do rozpatrywania tego punktu.
  type Ev = { t: number; seq: number } & ({ k: "start"; pi: number } | { k: "entry"; pi: number; e: PointEntry } | { k: "loose"; e: PointEntry });
  const evs: Ev[] = [];
  let seq = 0;
  const atMs = (e: PointEntry) => (e.at ? new Date(e.at).getTime() : 0);
  for (const [pi, a] of visibleAgenda.entries()) {
    const start = a.startedAt?.getTime();
    if (start != null) evs.push({ t: start, seq: seq++, k: "start", pi });
    // Czynność bez czasu (lub sprzed otwarcia punktu) zostaje w pierwszym opisie punktu.
    for (const e of points[pi].entries) evs.push({ t: Math.max(atMs(e), start ?? 0), seq: seq++, k: "entry", pi, e });
  }
  for (const { t, ...e } of looseEntries) evs.push({ t, seq: seq++, k: "loose", e: e as PointEntry });
  evs.sort((x, y) => x.t - y.t || x.seq - y.seq);

  const blocks: Block[] = [];
  const firstBlock = new Map<number, number>();
  const firstEntries = new Map<number, PointEntry[]>();
  let cur: number | "adhoc" | null = null;
  const openFirst = (pi: number) => { firstBlock.set(pi, blocks.length); firstEntries.set(pi, []); blocks.push({ kind: "point", point: { ...points[pi], entries: [] } }); cur = pi; };
  for (const ev of evs) {
    if (ev.k === "start") { if (!firstBlock.has(ev.pi)) openFirst(ev.pi); else cur = ev.pi; continue; }
    if (ev.k === "loose") {
      const last = blocks[blocks.length - 1];
      if (cur === "adhoc" && last?.kind === "adhoc") last.entries.push(ev.e); else blocks.push({ kind: "adhoc", entries: [ev.e] });
      cur = "adhoc";
      continue;
    }
    if (!firstBlock.has(ev.pi)) { openFirst(ev.pi); firstEntries.get(ev.pi)!.push(ev.e); continue; }
    if (cur === ev.pi) {
      const last = blocks[blocks.length - 1];
      if (last.kind === "resume") last.entries.push(ev.e); else firstEntries.get(ev.pi)!.push(ev.e);
      continue;
    }
    blocks.push({ kind: "resume", point: points[ev.pi], entries: [ev.e] });
    cur = ev.pi;
  }
  for (const [pi, i] of firstBlock) (blocks[i] as { point: typeof points[number] }).point.entries = firstEntries.get(pi)!;
  // Punkty bez żadnej czynności: w kolejności porządku, po poprzednim punkcie; gdy żaden dalszy
  // punkt nie był rozpatrywany - na końcu przebiegu (po powrotach do wcześniejszych punktów).
  for (const [pi] of visibleAgenda.entries()) {
    if (firstBlock.has(pi)) continue;
    const laterRun = [...firstBlock.keys()].some((k) => k > pi);
    let at = laterRun ? 0 : blocks.length;
    if (laterRun) for (let j = pi - 1; j >= 0; j--) if (firstBlock.has(j)) { at = firstBlock.get(j)! + 1; break; }
    blocks.splice(at, 0, { kind: "point", point: points[pi] });
    for (const [k, v] of firstBlock) if (v >= at) firstBlock.set(k, v + 1);
    firstBlock.set(pi, at);
  }

  const dateText = formatPlDate(mtg.scheduledAt) ?? "";

  return {
    organization: settings?.organizationName ?? "",
    meetingName: mtg.name,
    meetingNumber: mtg.number,
    dateText,
    startTime: formatTime(mtg.scheduledAt),
    location: mtg.location ?? null,
    // Prowadzący obrady (przewodniczący posiedzenia), do zdania „Obrady prowadzi…”.
    chairName: (() => { const c = mtg.participants.find((p) => p.isChairperson && !p.excludedFromMeeting); return c ? `${c.user.firstName} ${c.user.lastName}` : null; })(),
    presentNames: eligible.filter((p) => p.attendance?.status === "PRESENT").map((p) => `${p.user.firstName} ${p.user.lastName}`).sort((a, b) => comparePl(a.split(" ").slice(-1)[0], b.split(" ").slice(-1)[0]) || comparePl(a, b)),
    meetingOpenTime: mtg.openedAt ? formatDateTime(mtg.openedAt) : null,
    meetingCloseTime: mtg.closedAt ? formatDateTime(mtg.closedAt) : null,
    attendance: { present: attPresent, absent: attAbsent },
    points,
    blocks,
    agendaTimes: visibleAgenda.map((a) => ({ id: a.id, startedAt: a.startedAt?.toISOString() ?? null })),
    sittingDays: [...new Set([mtg.openedAt, mtg.closedAt, ...visibleAgenda.map((a) => a.startedAt), ...mtg.votes.map((v) => v.openedAt)]
      .filter((d): d is Date => !!d).map((d) => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" })))].sort(),
    // Części posiedzenia (rozdz. 5) - od drugiej części protokół dzieli przebieg obrad na części.
    sittings: (await sittingsOf(mtg.id)).filter((x) => x.startedAt).map((x) => ({ seq: x.seq, startedAt: x.startedAt, endedAt: x.endedAt, endKind: x.endKind, note: x.note })),
    voteTimes: mtg.votes.map((v) => v.openedAt?.toISOString() ?? null).filter((x): x is string => !!x),
    openedAt: mtg.openedAt?.toISOString() ?? null,
    closedAt: mtg.closedAt?.toISOString() ?? null,
    meetingId: mtg.id,
  };
}
