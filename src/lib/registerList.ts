import { termWhere } from "@/lib/terms";
import type { DraftStatus, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

/** Filtry spisów: organ ("main" - organ główny), rok, kadencja, stan, tekst. */
export interface RegisterFilters { organ?: string; year?: string; term?: string; status?: string; q?: string; organTerm?: string }

export function filtersFrom(sp: URLSearchParams): RegisterFilters {
  const g = (k: string) => sp.get(k)?.trim().slice(0, 200) || undefined;
  return { organ: g("organ"), year: g("rok"), term: g("kadencja"), status: g("stan"), q: g("q"), organTerm: g("kadencja_organu") };
}

function common(f: RegisterFilters) {
  const w: Record<string, unknown> = {};
  if (f.organ) w.orgUnitId = f.organ === "main" ? null : f.organ;
  if (f.year && /^\d{4}$/.test(f.year)) w.year = Number(f.year);
  if (f.term) w.term = f.term;
  if (f.organTerm) Object.assign(w, termWhere(f.organTerm));
  return w;
}

export async function listDrafts(f: RegisterFilters) {
  const where: Prisma.ResolutionDraftWhereInput = { ...common(f) };
  if (f.status) where.status = f.status as DraftStatus;
  if (f.q) where.OR = [{ title: { contains: f.q, mode: "insensitive" } }, { number: { contains: f.q } }, { proposer: { contains: f.q, mode: "insensitive" } }];
  const rows = await prisma.resolutionDraft.findMany({
    where, orderBy: [{ year: "desc" }, { seq: "desc" }],
    include: {
      orgUnit: { select: { name: true } },
      referrals: { include: { orgUnit: { select: { name: true } } } },
      resolution: { select: { id: true, number: true } },
      _count: { select: { opinions: { where: { supersededById: null } } } },
    },
  });
  return rows.map((d) => ({
    id: d.id, number: d.number, title: d.title, proposer: d.proposer, presenter: d.presenter,
    submittedAt: d.submittedAt.toISOString(), status: d.status, organ: d.orgUnit?.name ?? null,
    committees: d.referrals.map((r) => r.orgUnit.name), opinions: d._count.opinions,
    resolution: d.resolution, year: d.year, term: d.term,
  }));
}

export async function listResolutions(f: RegisterFilters) {
  const where: Prisma.ResolutionWhereInput = { ...common(f) };
  if (f.status) where.publication = f.status;
  if (f.q) where.OR = [{ title: { contains: f.q, mode: "insensitive" } }, { number: { contains: f.q } }];
  const rows = await prisma.resolution.findMany({
    where, orderBy: [{ year: "desc" }, { seq: "desc" }],
    include: { orgUnit: { select: { name: true } }, draft: { select: { id: true, number: true } }, files: { select: { role: true } } },
  });
  const meetings = await prisma.meeting.findMany({ where: { id: { in: rows.map((r) => r.meetingId).filter((x): x is string => !!x) } }, select: { id: true, name: true, number: true } });
  return rows.map((r) => ({
    id: r.id, number: r.number, title: r.title, adoptedAt: r.adoptedAt.toISOString(), organ: r.orgUnit?.name ?? null,
    publication: r.publication, publishedAt: r.publishedAt?.toISOString() ?? null, draft: r.draft,
    meeting: meetings.find((m) => m.id === r.meetingId) ?? null,
    hasFinal: r.files.some((x) => x.role === "FINAL"), hasSigned: r.files.some((x) => x.role === "SIGNED"),
    year: r.year, term: r.term,
  }));
}
