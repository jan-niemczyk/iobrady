import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { organName, requireOperator, requireRegistersEnabled, scopeFor, takeNumber } from "@/lib/registers";
import { filtersFrom, listDrafts } from "@/lib/registerList";

/** GET - rejestr projektów uchwał (operator; odczyt także przy wyłączonym module). */
export async function GET(req: Request) {
  return guarded("drafts GET", async () => {
    await requireOperator();
    return NextResponse.json(await listDrafts(filtersFrom(new URL(req.url).searchParams)));
  });
}

const date = z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s)), "Nieprawidłowa data.");
const schema = z.object({
  title: z.string().trim().min(1, "Podaj tytuł.").max(1000),
  proposer: z.string().trim().min(1, "Podaj wnioskodawcę.").max(300),
  submittedAt: date,
  presenter: z.string().trim().max(300).optional().nullable(),
  orgUnitId: z.string().max(64).optional().nullable(),
  content: z.string().max(500_000).default(""),
  justification: z.string().max(500_000).default(""),
  referTo: z.array(z.string().max(64)).max(30).default([]),
  /** Klucz żądania z formularza: ponowienie zwraca istniejący wpis bez zużycia numeru. */
  requestKey: z.string().min(8).max(64).optional(),
});

/** POST - rejestracja projektu: numer nadawany od razu, pierwsza wersja treści utrwalona. */
export async function POST(req: Request) {
  return guarded("drafts POST", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const d = parsed.data;
    const submittedAt = new Date(d.submittedAt);
    const draft = await prisma.$transaction(async (tx) => {
      if (d.requestKey) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`draft-request:${d.requestKey}`}))`;
        const again = await tx.resolutionDraft.findFirst({ where: { requestKey: d.requestKey } });
        if (again) return again;
      }
      const scope = await scopeFor(tx, "DRAFT", d.orgUnitId ?? null, submittedAt);
      const organ = await organName(tx, d.orgUnitId ?? null);
      const { seq, number } = await takeNumber(tx, "DRAFT", scope, { organ: organ.short ?? organ.name });
      const created = await tx.resolutionDraft.create({
        data: {
          orgUnitId: d.orgUnitId ?? null, number, seq, period: scope.period, year: scope.year, term: scope.term,
          termId: scope.termId, requestKey: d.requestKey ?? null,
          title: d.title, proposer: d.proposer, submittedAt, presenter: d.presenter || null,
          content: d.content, justification: d.justification, createdById: session.user.id,
          status: d.referTo.length ? "REFERRED" : "REGISTERED",
          versions: { create: { version: 1, title: d.title, content: d.content, justification: d.justification, createdById: session.user.id } },
          referrals: { create: [...new Set(d.referTo)].map((orgUnitId) => ({ orgUnitId })) },
        },
      });
      await audit({ action: "RESOLUTION_REGISTER", description: `Zarejestrowano projekt uchwały nr ${number}: ${d.title}`, userId: session.user.id, metadata: { draftId: created.id } }, tx);
      return created;
    });
    return NextResponse.json({ ok: true, id: draft.id, number: draft.number });
  });
}
