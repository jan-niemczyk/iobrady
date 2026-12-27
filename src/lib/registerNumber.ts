// Składanie numeru rejestru ze schematu (bez dostępu do bazy - także dla podglądu w Ustawieniach).

export function formatRegisterNumber(pattern: string, t: { nr: number; rok: number; kadencja: string | null; organ: string | null; posiedzenie?: string | null }): string {
  const out = pattern
    .replace(/\{nr\}/g, String(t.nr))
    .replace(/\{rok\}/g, String(t.rok))
    .replace(/\{kadencja\}/g, t.kadencja ?? "")
    .replace(/\{organ\}/g, t.organ ?? "")
    .replace(/\{posiedzenie\}/g, t.posiedzenie ?? "");
  // Puste człony (np. brak numeru posiedzenia) nie zostawiają podwójnych separatorów.
  return out.replace(/\/{2,}/g, "/").replace(/^[/\s.-]+|[/\s.-]+$/g, "").trim() || String(t.nr);
}
