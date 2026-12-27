/**
 * Sortowanie po polsku z uwzględnieniem znaków diakrytycznych.
 * Postgres bez polskiego collation umieszcza Ł/Ó/Ż za literą Z (kolejność bajtowa UTF-8),
 * przez co np. "Łuszczyk" trafia na koniec listy zamiast po "Lis".
 * Ten collator daje poprawną kolejność alfabetyczną polską.
 */
const collator = new Intl.Collator("pl", { sensitivity: "base" });

export function comparePl(a: string, b: string): number {
  return collator.compare(a ?? "", b ?? "");
}

