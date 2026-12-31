"use client";

/** Nazwa pliku z nagłówka Content-Disposition (filename* UTF-8 lub zapasowe filename). */
function fileNameOf(res: Response, fallback: string): string {
  const cd = res.headers.get("Content-Disposition") ?? "";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  if (star) { try { return decodeURIComponent(star[1]); } catch { /* zapasowa nazwa niżej */ } }
  const plain = /filename="([^"]+)"/i.exec(cd);
  return plain?.[1] ?? fallback;
}

/** Wynik pobrania: zapisany plik albo komunikat serwera (np. brak danych do raportu). */
export type DownloadResult = { ok: true } | { ok: false; status: number; message: string };

/**
 * Pobiera plik wygenerowany na serwerze i zapisuje go w przeglądarce. Błędy sieci rzucają wyjątek
 * (obsługa przez notifyFailure), odpowiedź serwera inna niż 2xx wraca jako { ok: false }.
 */
export async function downloadFile(url: string, init?: RequestInit, fallbackName = "dokument"): Promise<DownloadResult> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).trim();
    return { ok: false, status: res.status, message: text.length > 0 && text.length < 300 && !text.startsWith("<") ? text : "" };
  }
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href; a.download = fileNameOf(res, fallbackName);
  document.body.appendChild(a); a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(href), 1000);
  return { ok: true };
}

/** Odcinki logowania (PDF renderowany na serwerze; hasła tylko w treści żądania). */
export function downloadLoginCards(cards: { name: string; email: string; password: string }[], fileName = "odcinki-logowania") {
  return downloadFile("/api/users/login-cards", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cards, loginUrl: `${window.location.origin}/login`, fileName }),
    cache: "no-store",
  }, `${fileName}.pdf`);
}
