import { z } from "zod";
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/booth";
import { dayOf, termsOverlap } from "@/lib/terms";

export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Podaj datę w formacie RRRR-MM-DD.").refine((s) => !Number.isNaN(Date.parse(s)), "Nieprawidłowa data.");
export const termSchema = z.object({
  label: z.string().trim().min(1, "Podaj nazwę lub oznaczenie kadencji.").max(60),
  startsOn: day,
  endsOn: day.nullable().optional(),
});

/** Sprawdza kolejność dat i rozłączność okresów w obrębie organu (bez bieżącego wpisu przy edycji). */
export async function checkTerm(orgUnitId: string, t: { label: string; startsOn: string; endsOn?: string | null }, exceptId?: string) {
  if (t.endsOn && t.endsOn < t.startsOn) throw new HttpError(400, "Data zakończenia jest wcześniejsza niż rozpoczęcia.");
  const others = await prisma.orgUnitTerm.findMany({ where: { orgUnitId, ...(exceptId ? { id: { not: exceptId } } : {}) } });
  const clash = others.find((o) => termsOverlap({ start: t.startsOn, end: t.endsOn ?? null }, { start: dayOf(o.startsOn)!, end: dayOf(o.endsOn) }));
  if (clash) throw new HttpError(409, `Okres nakłada się na kadencję „${clash.label}”.`);
  if (others.some((o) => o.label.toLocaleLowerCase("pl") === t.label.toLocaleLowerCase("pl"))) throw new HttpError(409, "Kadencja o tej nazwie już istnieje.");
}

