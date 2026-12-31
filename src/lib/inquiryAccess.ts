import { prisma } from "@/lib/db";
import { isEnabled } from "@/lib/features";
import { HttpError } from "@/lib/booth";
import { localDay, termContains } from "@/lib/terms";

/**
 * Moduł „Interpelacje i zapytania” - reguły dostępu sprawdzane po stronie serwera przy KAŻDYM
 * żądaniu (ukrycie przycisku nie wystarcza):
 *  - moduł „inquiries” włączony (src/lib/features.ts) - wyłączenie blokuje nowe sprawy
 *    i czynności, ale nie usuwa danych; operator zachowuje odczyt i eksport;
 *  - prawo „Składanie interpelacji i zapytań” (InquiryGrant) nadawane indywidualnie - nie wynika
 *    z roli, członkostwa w organie, konta ani z tego, że ktoś został wskazany jako współautor;
 *  - aktywne konto;
 *  - dostęp do sprawy: autor albo osoba zaproszona jako współautor.
 * Odczyt dostępnej sprawy i jej PDF nie wymagają prawa składania.
 */

export async function moduleEnabled(): Promise<boolean> {
  return isEnabled("inquiries");
}

export async function requireModuleEnabled() {
  if (!(await moduleEnabled())) throw new HttpError(403, "Moduł interpelacji i zapytań jest wyłączony.");
}

/**
 * Prawa obowiązujące teraz: bezterminowe oraz ograniczone do kadencji, która jest bieżąca
 * (Prompt 1A). Prawo kadencyjne nie przechodzi na następną kadencję; filtr archiwalny ani
 * członkostwo go nie przywracają. Sprawdzane przy każdym żądaniu, także w otwartej sesji.
 */
export async function activeGrants(userId: string) {
  const grants = await prisma.inquiryGrant.findMany({ where: { userId }, select: { orgUnitId: true, termId: true } });
  const today = localDay(new Date());
  const termIds = grants.map((g) => g.termId).filter((x): x is string => !!x);
  const terms = termIds.length ? await prisma.orgUnitTerm.findMany({ where: { id: { in: termIds } } }) : [];
  return grants.filter((g) => !g.termId || terms.some((t) => t.id === g.termId && termContains(t, today)));
}

/** Czy osoba ma teraz prawo składania (w zakresie grupy sprawy albo całej jednostki). */
export async function hasSubmitRight(userId: string, orgUnitId?: string | null): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { active: true, role: true } });
  if (!user?.active || user.role !== "PARTICIPANT") return false;
  const grants = (await activeGrants(userId));
  return grants.some((g) => g.orgUnitId === null || (orgUnitId != null && g.orgUnitId === orgUnitId) || orgUnitId === undefined);
}

/** Wymaga: moduł włączony + aktywne konto + prawo składania w zakresie sprawy. */
export async function requireSubmitRight(userId: string, orgUnitId?: string | null) {
  await requireModuleEnabled();
  if (!(await hasSubmitRight(userId, orgUnitId)))
    throw new HttpError(403, "Nie masz uprawnienia „Składanie interpelacji i zapytań”.");
}

/** Czy pokazać radnemu zakładkę modułu: prawo składania przy włączonym module albo własne sprawy. */
export async function canSeeInquiries(userId: string): Promise<boolean> {
  if ((await moduleEnabled()) && (await activeGrants(userId)).length > 0) return true;
  return (await prisma.inquiryAuthor.count({ where: { userId } })) > 0;
}
