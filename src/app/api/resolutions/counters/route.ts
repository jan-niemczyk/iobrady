import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator, requireRegistersEnabled, scopeFor } from "@/lib/registers";

/**
 * GET ?organ= - kolejne numery bieżącego okresu dla projektów i uchwał organu.
 * PUT { kind, orgUnitId, next } - ustawienie kolejnego numeru przy wdrożeniu istniejącego rejestru.
 * Nie można cofnąć licznika poniżej numeru już nadanego (numery nie są używane ponownie).
 */
export async function GET(req: Request) {
  return guarded("counters GET", async () => {
    await requireOperator();
    const organ = new URL(req.url).searchParams.get("organ") || null;
    const out: Record<string, { next: number; period: string }> = {};
    for (const kind of ["DRAFT", "RESOLUTION"] as const) {
      const scope = await scopeFor(prisma, kind, organ, new Date()).catch(() => null);
      if (!scope) continue;
      const c = await prisma.registerCounter.findUnique({ where: { key: scope.counterKey } });
      const table = kind === "DRAFT" ? prisma.resolutionDraft : prisma.resolution;
      const max = (await (table as typeof prisma.resolutionDraft).aggregate({ where: { period: scope.period }, _max: { seq: true } }))._max.seq ?? 0;
      out[kind] = { next: Math.max(c?.next ?? 1, max + 1), period: scope.term && scope.period.includes("|T:") ? `kadencja ${scope.term}` : String(scope.year) };
    }
    return NextResponse.json(out);
  });
}

const schema = z.object({ kind: z.enum(["DRAFT", "RESOLUTION"]), orgUnitId: z.string().max(64).nullable(), next: z.number().int().min(1).max(1_000_000) });

export async function PUT(req: Request) {
  return guarded("counters PUT", async () => {
    const session = await requireOperator();
    await requireRegistersEnabled();
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const { kind, orgUnitId, next } = parsed.data;
    await prisma.$transaction(async (tx) => {
      const scope = await scopeFor(tx, kind, orgUnitId, new Date());
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`register:${scope.counterKey}`}))`;
      const table = kind === "DRAFT" ? tx.resolutionDraft : tx.resolution;
      const max = (await (table as typeof tx.resolutionDraft).aggregate({ where: { period: scope.period }, _max: { seq: true } }))._max.seq ?? 0;
      if (next <= max) throw new HttpError(409, `Numer ${next} lub wyższy został już nadany. Najmniejszy możliwy kolejny numer: ${max + 1}.`);
      await tx.registerCounter.upsert({ where: { key: scope.counterKey }, create: { key: scope.counterKey, next }, update: { next } });
      await audit({ action: "RESOLUTION_REGISTER", description: `Kolejny numer ${kind === "DRAFT" ? "projektu" : "uchwały"} ustawiono na ${next}`, userId: session.user.id, metadata: { key: scope.counterKey, next } }, tx);
    });
    return NextResponse.json({ ok: true });
  });
}
