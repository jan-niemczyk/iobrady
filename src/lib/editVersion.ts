import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";

/**
 * Wykrywanie konfliktu zapisu: klient wysyła `baseUpdatedAt` (wersję, którą edytował); zapis
 * przechodzi tylko wtedy, gdy element nie zmienił się w międzyczasie. Bez `baseUpdatedAt` -
 * zapis jak dotąd (świadome nadpisanie po ostrzeżeniu).
 */
export const CONFLICT_MESSAGE = "Ten element zmieniła w międzyczasie inna osoba.";

export function baseOf(body: unknown): Date | null {
  const v = body && typeof body === "object" ? (body as Record<string, unknown>).baseUpdatedAt : undefined;
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t) : null;
}

/** Warunek do `update({ where })`: dopasowanie także po wersji. */
export const versionWhere = (base: Date | null) => (base ? { updatedAt: base } : {});

export function isVersionConflict(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2025";
}

export function conflictResponse() {
  return NextResponse.json({ error: CONFLICT_MESSAGE, conflict: true }, { status: 409 });
}
