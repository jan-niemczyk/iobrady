import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/booth";
import { DRAFT_STATUS_LABEL, opinionView } from "@/lib/registers";

/** Kategorie plików projektu (skany druku, poprawek, autopoprawek i innych materiałów). */
export const DRAFT_FILE_ROLE: Record<string, string> = { PRINT: "druk", AMENDMENT: "poprawka", SELF_AMENDMENT: "autopoprawka", OTHER: "inne materiały" };
export const draftFileRole = (r: string) => DRAFT_FILE_ROLE[r] ?? DRAFT_FILE_ROLE.OTHER;
export const ENDORSEMENT_KIND: Record<string, string> = { ACCEPTANCE: "akceptacja", LEGAL: "opinia prawna", FINANCIAL: "kontrasygnata", OTHER: "inne" };

/** Pełny widok projektu: wersje, skierowania, pliki, punkty posiedzeń, głosowania, opinie, uchwała, historia numeru. */
export async function loadDraftView(id: string) {
    const d = await prisma.resolutionDraft.findUnique({
      where: { id },
      include: {
        orgUnit: { select: { id: true, name: true } },
        versions: { orderBy: { version: "desc" }, select: { id: true, version: true, title: true, createdAt: true } },
        referrals: { include: { orgUnit: { select: { id: true, name: true } } }, orderBy: { referredAt: "asc" } },
        files: { orderBy: { createdAt: "asc" } },
        agendaItems: { include: { meeting: { select: { id: true, name: true, number: true, scheduledAt: true } } } },
        opinions: { orderBy: { createdAt: "asc" } },
        resolution: { select: { id: true, number: true, adoptedAt: true } },
        numberLog: { orderBy: { createdAt: "asc" } },
        endorsements: { orderBy: [{ date: "asc" }, { createdAt: "asc" }] },
      },
    });
    if (!d) throw new HttpError(404, "Nie znaleziono projektu.");
    const votes = await prisma.vote.findMany({
      where: { OR: [{ agendaItemId: { in: d.agendaItems.map((a) => a.id) } }, { draftVersion: { draftId: id } }] },
      orderBy: [{ closedAt: "asc" }, { createdAt: "asc" }],
      select: {
        id: true, number: true, title: true, status: true, closedAt: true, visibility: true, scopeLabel: true,
        resultYes: true, resultNo: true, resultAbstain: true, resultPassed: true,
        draftVersion: { select: { version: true } },
        meeting: { select: { id: true, name: true, number: true } },
        agendaItem: { select: { number: true, unnumbered: true, title: true } },
      },
    });
    const users = await prisma.user.findMany({ where: { id: { in: d.numberLog.map((n) => n.userId).filter((x): x is string => !!x) } }, select: { id: true, firstName: true, lastName: true } });
    return ({
      id: d.id, updatedAt: d.updatedAt.toISOString(), number: d.number, title: d.title, proposer: d.proposer, presenter: d.presenter,
      seq: d.seq, year: d.year, term: d.term, submittedAt: d.submittedAt.toISOString(), status: d.status, statusLabel: DRAFT_STATUS_LABEL[d.status],
      orgUnit: d.orgUnit, content: d.content, justification: d.justification, version: d.version, finalVoteId: d.finalVoteId,
      versions: d.versions.map((v) => ({ ...v, createdAt: v.createdAt.toISOString() })),
      referrals: d.referrals.map((r) => ({ id: r.orgUnit.id, name: r.orgUnit.name, referredAt: r.referredAt.toISOString() })),
      files: d.files.map((f) => ({ id: f.id, role: f.role === "ATTACHMENT" ? "OTHER" : f.role, roleLabel: draftFileRole(f.role), description: f.description, fileName: f.fileName, sizeBytes: f.sizeBytes, draftVersion: f.draftVersion, createdAt: f.createdAt.toISOString() })),
      endorsements: d.endorsements.map((e) => ({ id: e.id, kind: e.kind, kindLabel: ENDORSEMENT_KIND[e.kind] ?? e.kind, person: e.person, date: e.date.toISOString(), note: e.note })),
      agendaItems: d.agendaItems.map((a) => ({ id: a.id, label: a.unnumbered ? a.title : `pkt ${a.number}`, title: a.title, meeting: { ...a.meeting, scheduledAt: a.meeting.scheduledAt.toISOString() } }))
        .sort((x, y) => x.meeting.scheduledAt.localeCompare(y.meeting.scheduledAt)),
      votes: votes.map((v) => ({
        id: v.id, number: v.number, title: v.title, status: v.status, closedAt: v.closedAt?.toISOString() ?? null, scopeLabel: v.scopeLabel,
        yes: v.resultYes, no: v.resultNo, abstain: v.resultAbstain, passed: v.resultPassed, version: v.draftVersion?.version ?? null,
        meeting: v.meeting, item: v.agendaItem ? (v.agendaItem.unnumbered ? v.agendaItem.title : `pkt ${v.agendaItem.number}`) : null,
      })),
      opinions: await Promise.all(d.opinions.map((o) => opinionView(prisma, o))),
      resolution: d.resolution ? { ...d.resolution, adoptedAt: d.resolution.adoptedAt.toISOString() } : null,
      numberLog: d.numberLog.map((n) => {
        const u = users.find((x) => x.id === n.userId);
        return { oldNumber: n.oldNumber, newNumber: n.newNumber, reason: n.reason, user: u ? `${u.firstName} ${u.lastName}` : null, createdAt: n.createdAt.toISOString() };
      }),
    });
}

export type DraftView = Awaited<ReturnType<typeof loadDraftView>>;
