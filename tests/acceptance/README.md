# Odbiór wdrożenia (etap 8/8)

Skrypty uruchamiane WYŁĄCZNIE lokalnie, na osobnej bazie testowej (nie na produkcji). Tworzą
konta i posiedzenia z unikalnym sufiksem i usuwają je po sobie. Nie wysyłają poczty.

Zmienne wspólne: `DATABASE_URL` (baza tej samej instancji co `BASE_URL`), `BASE_URL`,
`CHROME_PATH` (Chromium dla Playwright), `NODE_PATH=$PWD/node_modules`.

| Skrypt | Scenariusz | Uruchomienie |
| --- | --- | --- |
| `tests/e2e/acceptance.spec.ts` | (1) sesja bez modułów, (4) blok 100 pozycji, (5) odbiorcy | `E2E_BASE_URL=... npx playwright test tests/e2e/acceptance.spec.ts --no-deps` |
| `restart.cjs` | (6) restart w trakcie głosowania i odliczania, zamknięcie przed terminem, dwuklik, dwóch operatorów | `RESTART_CMD=<polecenie restartu serwera> node tests/acceptance/restart.cjs` |
| `load.cjs` | (7) N uczestników głosuje jednocześnie (jawne i tajne) | `node tests/acceptance/load.cjs 50,100,300` |
| `upgrade-seed.cjs`, `upgrade-check.cjs` | (2) aktualizacja ze struktury sprzed etapów 1-8 | poniżej |

## load.cjs

- Czas API: od wysłania `POST /api/votes/[id]/cast` do odpowiedzi 200 (zapis zatwierdzony w bazie).
- Czas widoczny: 10 przeglądarek klika „ZA” razem z pozostałymi głosującymi przez API; mierzone od
  kliknięcia do komunikatu o oddanym głosie.
- `SSE=1`: każdy uczestnik ma otwarty strumień zdarzeń i po zdarzeniu pobiera stan
  (`/api/me/session`), jak panel w przeglądarce.
- `SPREAD=3000`: głosy rozłożone losowo na 3 s (napływ jak na sali); bez tego wszystkie w tej samej chwili.
- Przy zerwanym połączeniu jedno ponowienie z tym samym `requestId` (jak klient).

## Aktualizacja (scenariusz 2)

1. Schemat sprzed etapów 1-8: `git show 2b0d599:prisma/schema.prisma > /tmp/old/schema.prisma`,
   w generatorze `output = "<katalog>/node_modules/.prisma-old/client"`.
2. `DATABASE_URL=<kopia> npx prisma db push --skip-generate --schema <plik>` i `npx prisma generate --schema <plik>`.
3. `OLD_CLIENT=<katalog>/node_modules/.prisma-old/client DATABASE_URL=<kopia> node tests/acceptance/upgrade-seed.cjs`.
4. Zrzut stanu, `DATABASE_URL=<kopia> ./scripts/migrate.sh` (dwa razy - idempotentność), porównanie.
5. Serwer na kopii i `BASE_URL=... node tests/acceptance/upgrade-check.cjs`, potem
   `tests/e2e/modules.spec.ts` i `acceptance.spec.ts` na tej instancji.
