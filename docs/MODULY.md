# Moduły i opcje globalne iOBRADY

Ten plik ma pozwolić kolejnemu agentowi pracować bez poprzedniego czatu. Opisuje stan po etapie 2/8.

## 1. Definicje

- **CORE** - zawsze dostępna podstawa iOBRADY, bez przełącznika i bez wpisu w katalogu.
- **Moduł** - większa grupa funkcji jednej aplikacji, włączana dla całej instalacji w „Ustawienia - Moduły”.
- **Opcja globalna** - pojedyncza funkcja, włączana w ustawieniach swojej dziedziny: karta „Obrady” albo „Ekran sali i transmisja”. Opcje nie trafiają na listę modułów.
- **Dostępność nie nadaje uprawnień.** Włączenie modułu tylko udostępnia funkcję. Kto może z niej korzystać, nadal decydują role i uprawnienia, np. prawo składania interpelacji.
- **Dostępność opcji nie uruchamia jej automatycznie.** Ograniczenia organu i konkretnego głosowania zostają bez zmian. Na przykład dostępny tryb kotarkowy dalej wybiera się w danym głosowaniu.
- „Posiedzenie jednorazowe” pozostaje trybem osobnej instancji wydarzeniowej. Nie jest modułem.
- Nie ma systemu instalowanych wtyczek. Katalog to jedna lista w kodzie.

### CORE (bez przełącznika)

- **Organizacja:** konta i role, organy, zwykłe posiedzenia jednej rady albo komisji, skład, kadencje i kontynuacje.
- **Przebieg posiedzenia:** porządek obrad, materiały, obecność, kworum, dyskusja, wnioski formalne.
- **Podstawowe głosowania:**
  - do punktu i ad hoc;
  - prosty planer z tekstu albo z porządku obrad;
  - rodzaje: standardowe, jawne, tajne, lista kandydatów (zwykła karta);
  - wyłączenia, większości, zmiana głosu;
  - zamknięcie ręczne i automatyczne, przerwanie, unieważnienie, kopiowanie, korekta, reasumpcja.
- **Widoki i dokumenty:** panele, ekran sali, historia, raporty, protokół, publiczny widok pojedynczego posiedzenia i głosowania (`/public/<id>`).

### Cykl głosowania w CORE (etap 4/8)

- **Otwarcie** (`openVotesNow()` w `src/lib/openVote.ts`, jedyna ścieżka: „Otwórz”, „Utwórz i otwórz”, partia komisji):
  - jedna transakcja pod blokadą wiersza posiedzenia i wierszy głosowań; stan posiedzenia, funkcje, zakres grup, prawo głosu, wyłączenia, miejsca i reprezentanci czytane pod blokadą;
  - partia komisji: wspólny moment otwarcia (`openedAt`), błąd jednej komisji wycofuje całość, zdarzenia SSE po zatwierdzeniu;
  - parametry obliczeń zapisane w `Vote.openParams` (większość, reguła i próg kworum, pełny skład, obecni, reprezentowane miejsca, wyłączenia, automatyczne zamknięcie);
  - numer nadawany tylko przy otwarciu; przygotowanie, kopia i pominięcie go nie zużywają; dwuklik i równoczesne otwarcia: jedno otwarcie, pozostałe 409;
  - opcja globalna „Otwieranie głosowania bez kworum” (domyślnie włączona); sprawdzenie kworum otwiera się zawsze.
- **Obliczenia** (`src/lib/closeVote.ts`, `src/lib/voteFigures.ts`): wynik arytmetyczny (`resultArithmetic`) i kworum (`resultQuorumMet`) oceniane osobno. Brak kworum: `resultPassed = null` (bez przyjęcia i odrzucenia). Pakiet rozstrzyga się po pozycjach, ankieta bez rozstrzygnięcia. `voteFigures()` rozdziela pełny skład, obecnych, miejsca reprezentowane, uprawnionych po wyłączeniach, oddane karty, ważne głosy, wstrzymania, brak głosu i „Obecny” w tajnym.
- **Zapis głosu** (`/api/votes/[id]/cast`): kolejność zapisu, zmiany i zamknięcia pod blokadą wiersza głosowania. Karta wysyła `requestId` i `clientAt`: ponowienie tego samego żądania potwierdza bez drugiego głosu, spóźnione starsze żądanie nie cofa nowszego wyboru. Po utracie odpowiedzi karta ponawia żądanie i pyta o stan (`GET ...cast?requestId=`, bez treści wyboru).
- **Automatyczne zamknięcie** (`src/lib/autoClose.ts`): przełącznik w posiedzeniu, opóźnienie wyłącznie globalne (`Settings.autoCloseDelaySec`, domyślnie 0). Wymagani: uprawnieni z migawki otwarcia, obecni teraz. Pusty zbiór i sprawdzenie kworum nie zamykają. Odliczanie w `Vote.autoCloseAt` (harmonogram serwera co 1 s, działa bez przeglądarki operatora i po restarcie), warunek sprawdzany ponownie w transakcji zamknięcia; gdy przestał zachodzić, odliczanie jest anulowane. Operator widzi pozostały czas (zdarzenie `vote.autoclose` nie trafia do uczestników).

### Kopia, reasumpcja i korekty w CORE (etap 5/8)

- **Jedna ścieżka** (`deriveVote()` w `src/lib/voteDerive.ts`, `POST /api/votes/[id]/derive`, `kind`): zawsze pozycja przygotowana (READY), bez otwierania; panel otwiera od razu jej edycję. Przenosi tytuł, opis, kontekst ad hoc, punkt, typ karty, jawność, większość i podstawę, zakres (jedna komisja pozostaje jedną komisją), wyłączenia i ich wpływ na podstawę, wymóg PIN bez kodu (otwarcie wymaga nowego kodu), kabinę, ostateczność głosu, kandydatów, limity, pozycje i wymóg pakietu. Nie przenosi głosów, sesji PIN, numeru, dat, obecności ani migawki reprezentantów. Różnice (np. zmiana reprezentanta miejsca, wyłączona funkcja, osoba spoza posiedzenia) wraca jako `differences` i pokazuje się operatorowi.
  - `COPY` - dla każdej pozycji poza trwającą; samodzielna, bez powiązania, partii komisji, serii i wersji projektu;
  - `RESUMPTION` - tylko zakończone; `Vote.sourceVoteId` + `sourceKind`, ta sama wersja projektu (`draftVersionId`), punkt i organ; bez głosowania nad zarządzeniem reasumpcji;
  - `RETRY` - ponowienie techniczne przerwanego; ponowienie przerwanej reasumpcji pozostaje reasumpcją tego samego źródła.
- **Wynik stosowany** (`resumptionState()` w `src/lib/resumption.ts`): najpóźniejsza skuteczna (zamknięta, z rozstrzygnięciem) reasumpcja w drzewie. Przygotowanie, usunięcie wersji roboczej, przerwanie, anulowanie i brak kworum nie zastępują wcześniejszego wyniku. Dwie skuteczne reasumpcje tego samego głosowania: konflikt pokazany operatorowi, wynik bez zmiany. `refreshResumptionDependents()` (po zamknięciu reasumpcji, korekcie większości, usunięciu) przestawia głosowanie końcowe projektu uchwały; projekt z utworzoną uchwałą się nie zmienia, rozbieżność trafia do dziennika. Opinie komisji czytają wynik stosowany. Źródła z reasumpcją albo ponowieniem nie można usunąć.
- **Korekty** (`VoteCorrection`): `MAJORITY` - przeliczenie z zachowanych głosów i podstaw z migawki otwarcia, poprzednie i nowe parametry oraz wynik; `DESCRIPTION` - tytuł, opis, kontekst przeprowadzonego głosowania. Czas i operator zapisane, dawne głosowania nie są nadpisywane.
- **Widoczność**: powiązania, wynik stosowany, konflikt i historia korekt tylko w panelu operatora; ekran przewodniczącego pokazuje „reasumpcja głosowania nr X” przy wyniku; radny, ekran sali i widok publiczny - bez zmian (tytuł reasumpcji i liczby).

## 2. Katalog (kod: `src/lib/featureCatalog.ts`)

| Kod | Rodzaj | Nazwa | Status | Po aktualizacji |
|---|---|---|---|---|
| `calendar` | moduł | Kalendarz | działa | włączony |
| `notices` | moduł | Zawiadomienia | działa | włączony |
| `dispatch` | moduł | Wysyłka | działa | włączony |
| `info` | moduł | Informator | działa | włączony |
| `inquiries` | moduł | Interpelacje i zapytania | działa | jak `Settings.inquiriesEnabled` |
| `resolutions` | moduł | Projekty uchwał i uchwały | działa | jak `Settings.resolutionsEnabled` |
| `portal` | moduł | Portal posiedzeń | planowany | - |
| `jointCommittees` | moduł | Wspólne posiedzenia i głosowania komisji | działa | włączony |
| `deputies` | moduł | Zastępstwa i upoważnienia | działa | włączony |
| `elections` | moduł | Wybory wieloturowe | działa | włączony |
| `voteBlocks` | moduł | Bloki głosowań | działa | włączony |
| `circulation` | moduł | Głosowania obiegowe | planowany | - |
| `weightedVotes` | moduł | Głosy ważone | działa | wyłączony |
| `preVoteQuestions` | opcja (Obrady) | Pytania przed głosowaniem | działa | wyłączona |
| `jointDiscussion` | opcja (Obrady) | Dyskusja łączna | działa | włączona |
| `packageVotes` | opcja (Obrady) | Głosowania pakietowe | działa | włączona |
| `polls` | opcja (Obrady) | Ankiety i własne odpowiedzi | działa | włączona |
| `booth` | opcja (Obrady) | Tryb kotarkowy | działa | włączona |
| `votePin` | opcja (Obrady) | PIN głosowania | działa | włączona |
| `splitVoting` | opcja (Obrady) | Głosowanie odmienne z każdej akcji | działa | wyłączona |
| `proxyCast` | opcja (Obrady) | Głos przez operatora w imieniu uczestnika | działa | włączona |
| `roomPlan` | opcja (Ekran sali) | Plan sali z projektantem | działa | włączona |

**Nowa instalacja:** wszystkie moduły i opcje są wyłączone (prosty profil).

**Funkcje planowane:**
- nie mają przełącznika i są zawsze niedostępne;
- `PATCH /api/settings/features` zwraca dla nich 400;
- nie dodawaj pustego przełącznika, dopóki funkcja nie działa.

### Co obejmuje każdy działający wpis (serwer i interfejs)

- **`calendar`**
  - Serwer: subskrypcje iCalendar (`/api/calendar/[token]`, `/api/account/calendar-feeds/**`).
  - Interfejs: sekcja kalendarza na koncie i przycisk „Kalendarz” w widoku posiedzenia uczestnika.
- **`notices`**
  - Serwer: `/api/notices/**`, `/api/notice-templates/**`, `/api/recipient-groups/**`, `/api/meetings/[id]/notices`.
  - Interfejs: „Szablony dokumentów” w menu, „Utwórz zawiadomienie” w panelu posiedzenia, preferencja powiadomień o posiedzeniach.
  - Druk oraz DOCX i PDF działają bez `dispatch`.
  - `/api/notice-file/[token]` (dokument już doręczony) celowo nie jest blokowany.
- **`dispatch`**
  - Serwer: `/api/meetings/[id]/email`, `/api/email/send`. Wysyłka zawiadomienia (`/api/notices/[id]/send`) wymaga `notices` i `dispatch`.
  - Zadanie cykliczne: powiadomienia e-mail (`src/lib/notificationMail.ts`). Gdy moduł jest wyłączony, oczekujące powiadomienia oznacza `emailSkipped`, więc ponowne włączenie nie wysyła ich wstecz.
  - Interfejs: karta „E-mail” w panelu posiedzenia, preferencje powiadomień e-mail na koncie.
  - Moduł nie dotyczy logowania (2FA, reset hasła) ani komunikatów w trakcie obrad.
- **`info`**
  - Serwer: `/api/info/**`.
  - Interfejs: menu „Informacje” u uczestnika i operatora. Strony `/session/informacje/**` zwracają 404.
- **`inquiries`**
  - Serwer: `moduleEnabled()` w `src/lib/inquiryAccess.ts`.
  - Interfejs: menu i strony interpelacji.
- **`resolutions`**
  - Serwer: `registersEnabled()` w `src/lib/registers.ts`.
  - Interfejs: menu „Uchwały”, opinie komisji.
- **`jointCommittees`**
  - Serwer:
    - przypisanie więcej niż jednej grupy do posiedzenia (`/api/meetings/[id]/org-units`, akcja `link`);
    - głosowanie z `scopeMode` różnym od `ALL` albo z `orgUnitIds` (`src/lib/voteFeatures.ts`), przy tworzeniu, edycji i otwarciu.
  - Interfejs: bez modułu wybór komisji w kreatorze głosowania jest ukryty, a pasek grup posiedzenia pozwala przypisać tylko jedną grupę.
- **`deputies`** (etap 3/8: miejsce członka, stały zastępca, osoba upoważniona)
  - Model:
    - Miejsce należy do członka organu (`MeetingParticipant` bez `deputyForUserId` i bez `proxySeatUserId`). Reprezentowany podmiot (`representedEntity`) jest opcjonalny, w składzie organu i w posiedzeniu.
    - Stały zastępca: `deputyForUserId` (jeden na miejsce, konfiguracja przenoszona ze składu organu).
    - Osoba upoważniona na posiedzenie: wiersz uczestnika z `proxySeatUserId` (właściciel miejsca), `proxyReplacesUserId` (bezpośrednio zastępowany: członek albo zastępca), `proxyGrantorKind` i `proxyGrantorUserId` (kto upoważnił). Jedna na miejsce, bez wpisu do stałego składu organu.
    - Wykluczone: cykle, wzajemne zastępstwa, drugi zastępca, łańcuchy (zastępca z własnym zastępcą, upoważnienie do miejsca zastępcy), ta sama osoba w dwóch miejscach, członek z własnym miejscem jako reprezentant (`src/lib/seatAdmin.ts`).
  - Konfiguracja organu (karta „Zastępstwa i upoważnienia” w edytorze grupy, `PATCH /api/org-units/[id]`):
    - `allowDeputies` (domyślnie tak), `allowProxies` (domyślnie nie), niezależne od siebie;
    - `proxyGrantors`: kto upoważnia - członek, zastępca, reprezentowany podmiot (co najmniej jedno);
    - `proxyAuto`: automatyczne przekazanie osobie upoważnionej (domyślnie wyłączone).
    - Posiedzenie z kilkoma organami: dopuszczenie, jeśli pozwala którykolwiek organ członka. Posiedzenie bez organu: zastępcy tak, upoważnienia nie.
  - Reprezentacja (`resolveSeats()` w `src/lib/seats.ts`, jedna funkcja dla uprawnień, kworum, większości, komisji, automatycznego zamykania, kart i kabiny):
    - Ręczny wybór operatora (`seatActiveUserId` na wierszu członka) ma pierwszeństwo; wymaga potwierdzenia, bez uzasadnienia.
    - Automatyka tylko przy formalnej nieobecności członka: najpierw zastępca (minuty zastępstwa automatycznego w ustawieniach), potem osoba upoważniona (gdy `proxyAuto`). Logowanie, powrót i rozłączenie nie zmieniają reprezentacji.
    - Jedno miejsce daje najwyżej jeden głos. Wyłączenie miejsca (członka z posiedzenia lub z głosowania) obowiązuje każdego reprezentanta.
    - W chwili otwarcia migawka (`VoteRoster.seatRole`, `seatKind`, `seatOwnerUserId`) utrwala osobę głosującą i miejsce. Zmiana lub cofnięcie upoważnienia w toku działa od kolejnego głosowania (karta i oddanie głosu w bieżącym rozstrzyga migawka).
    - Grupa i klub w wynikach pochodzą z miejsca. Panel rozróżnia skład, osoby na sali, reprezentowane miejsca, uprawnionych i połączone urządzenia.
  - Prawa reprezentanta (`seatRestrictions`): domyślnie jak zastępowanej osoby, z możliwością ograniczenia: głosowanie (udział bez głosu), dyskusja, wnioski formalne, poprawki, materiały (tylko publiczne). Funkcje przewodniczącego, wiceprzewodniczącego, operatora i administratora nie przechodzą.
  - API: `GET /api/meetings/[id]/seats` (przegląd miejsc i historia), `POST` z akcją `proxy` (dodanie lub zmiana, także nowa osoba z jednorazowo pokazanym hasłem), `revoke`, `active` (wybór reprezentanta, `null` = automatycznie), `restrictions`, `entity`. Trasa `PATCH /api/meeting-participants/[mpId]` z `seatHandover` działa dalej (zgodność).
  - Historia: wpisy `SEAT_CHANGED` z czasem i operatorem; rzeczywista obecność każdej osoby zostaje (cofnięty upoważniony pozostaje w posiedzeniu bez prawa głosu).
  - Raporty: w jawnych faktyczny głosujący z dopiskiem „w zastępstwie: X” albo „z upoważnienia: X” (PDF, CSV, protokół, statystyki, tablica). W tajnych bez dopisku. Plan sali: miejsce członka, jeśli reprezentant nie ma własnego.
  - Kopiowanie posiedzenia nie przenosi uczestników, więc pomija jednorazowe upoważnienia. Odświeżenie składu z organu ich nie usuwa.
  - Migracja: dawne `seatHandover = true` zamieniane w `scripts/post-migrate.ts` na ręczny wybór zastępcy (idempotentnie).
  - Bez modułu: zapis zastępcy i upoważnień zwraca 403, zastępca i upoważniony nie przejmują głosu, skład się nie rozszerza. Odpięcie jest zawsze możliwe.
  - Interfejs: rozwijany wiersz „Zastępstwa i upoważnienia” przy członku w składzie posiedzenia, kolumna „Zastępuje”, lista miejsc w panelu, karta organu, minuty zastępstwa automatycznego (pod kartą modułu).
  - Ograniczenie: uczestnik nie zgłasza poprawek samodzielnie (rejestruje je operator), więc ograniczenie „poprawki” jest zapisywane i widoczne, ale nie blokuje żadnej akcji uczestnika.
- **`elections`**
  - Serwer: seria `kind = ELECTION` i `/api/vote-series/[id]/next-round`.
  - Interfejs: „Wybory w turach…” przy zamkniętej liście kandydatów.
  - Zwykła karta kandydatów (`type = LIST`) jest w CORE.
- **`voteBlocks`** (etap 6/8: bloki głosowań i bezprzedmiotowość)
  - Serwer: seria `kind = SERIES` = blok. Sprawdzane osobno od `elections` (`seriesFeature(kind)` w trasach serii); wybory wieloturowe działają bez bloków.
  - Model: `VoteSeries.description`, `state` (PREPARED / ACTIVE / PAUSED / FINISHED), `startedAt`, `pausedAt`, `finishedAt`, `reorderUnlocked`; `Vote.irrelevantManual` (IRRELEVANT / RESTORED / null); tabela `VoteIrrelevance` (źródło, cel, `onOutcome` ADOPTED / REJECTED, prywatna uwaga operatora).
  - Blok może łączyć głosowania z kilku niekolejnych punktów i ad hoc; głosowania jednego punktu mogą trafić do różnych bloków. Osobno: bieżący punkt, blok, pozycja w bloku (`seriesPos`), lokalny wybór operatora i otwarte głosowanie. Rozpoczęcie i zakończenie bloku nie kończy punktów i niczego nie otwiera.
  - Trasy: `POST /api/vote-series/[id]/state` (`start` / `pause` / `resume` / `finish`, jeden prowadzony blok w posiedzeniu, wznowienie także zakończonego w dalszej części posiedzenia); `POST .../items` (`move` przed, po, na miejsce, do innego bloku albo poza blok; `add`; `duplicate` tuż po oryginale); `POST .../bulk` (jawność, większość, podstawa, ostateczność głosu dla przygotowanych); `POST .../copy` (kopia bloku); `PATCH /api/vote-series/[id]` (`description`, `reorderUnlocked`).
  - Kolejność (`writeBlockOrder()` w `src/lib/voteBlocks.ts`): przeprowadzone pozycje zostają na swoich miejscach, historia nie jest przenumerowywana; głosowania komisji otwierane razem zostają w jednym bloku i obok siebie; w prowadzonym bloku zmiana kolejności wymaga świadomego włączenia (`reorderUnlocked`, zerowane przy zakończeniu). Formularz serii sortuje po `seriesPos`.
  - Interfejs: zaznaczanie przygotowanych pozycji i „Blok z zaznaczonych”; blok to jedna pozycja listy głosowań (stan, „pozostało N z M”, „Otwórz”). Tworzenie z tekstu i z porządku obrad zostaje poza modułem. Przy wyłączonym module pozycje istniejącego bloku są zwykłymi wierszami pod nagłówkiem.
  - **Widok bloku (etap 7/8)** - `src/components/operator/BlockView.tsx`, zastępuje lewą i środkową kolumnę panelu (prawa: ekran, obecność, sprawdzenie kworum, komunikaty zostaje; lista mówców, kolejka pytań i wnioski formalne pod widokiem).
    - Lewa część: cały blok przewijany niezależnie, grupy wg punktów porządku (punkt wracający później - nowa grupa), wyszukiwanie po tytule, pozycji i numerze, stan pozycji (przygotowane bez plakietki; trwa, przeprowadzone, bezprzedmiotowe, pominięte, przerwane, anulowane). Nagłówek: nazwa, stan, „pozostało N z M”, obecność innych operatorów (`EditPresence` `block:<id>`).
    - Prawa część: poprzedni wynik w bloku, treść, organ, rodzaj, większość, kworum, wyłączeni, skutki (bezprzedmiotowość), wynik; trwające głosowanie (ten sam panel co poza blokiem) i jego zamknięcie w tym samym miejscu. Główna czynność „Otwórz głosowanie” w stałym miejscu; „Edytuj”, „Pomiń/Przywróć”, „Pytania”; rzadkie w menu „Więcej” (w górę / w dół, przenieś, wstaw przed / po, duplikuj, bezprzedmiotowe). Menu „Blok”: dodaj na końcu, ad hoc, kolejność i skład, ustawienia pozycji, zmiana kolejności, kopia.
    - Po zamknięciu przycisk „Następna dostępna: N.” - bez automatycznego przełączenia i otwarcia. Wybór i wyszukiwanie są pamiętane w panelu na blok (odświeżenie stanu, przerwa, powrót z panelu po wniosku formalnym).
    - Pominięcie: `Vote.skippedAt` (`POST /api/votes/[id]/skip`, CORE, bez uzasadnienia, wpis `VOTE_SKIPPED`); pozycja zostaje przygotowana, propozycja kolejnej ją omija; otwarcie czyści pominięcie.
    - Wskazanie dla prezentacji: `VoteSeries.focusVoteId` (`POST /api/vote-series/[id]/focus`) ustawiane przy wyborze przygotowanej pozycji w prowadzonym bloku. Prezentacja podświetla wyłącznie punkt porządku (otwartego głosowania, wskazanej albo pierwszej dostępnej pozycji), bez tytułu i karty. Uczestnik i przewodniczący nie dostają wskazania.
    - Konflikt zapisu: `Vote.updatedAt`; edycja wysyła `baseUpdatedAt`, zmiana innej osoby daje 409 `conflict` (wybór: wczytaj aktualną / nadpisz). Kolejność i skład bloku: `baseIds` w `PATCH /api/vote-series/[id]`, różnica - 409 bez zapisu.
    - Przewodniczący (`/api/chairperson/[id]`, `block`): przebieg prowadzonego lub wstrzymanego bloku z treścią, organem, większością, skutkami, przyczynami i wynikiem; rozwijana pozycja lokalnie na tablecie.
  - **Bezprzedmiotowość** (`src/lib/irrelevance.ts`, `PUT /api/votes/[id]/irrelevance` - wymaga modułu): zwinięta sekcja w edycji pozycji z listami „Przyjęcie powoduje bezprzedmiotowość” i „Odrzucenie powoduje bezprzedmiotowość” (wyszukiwanie, wielokrotny wybór, cały punkt jednym działaniem, najpierw własny punkt i blok, potem pozostałe przygotowane pozycje posiedzenia).
    - Walidacja: trwałe ID, brak wskazania siebie, sprzeczność (ten sam cel na obu listach) 409, cykl 409, źródło bez jednego rozstrzygnięcia (pakiet, lista, sondaż) 400, inny organ głosujący 409 - każda komisja ma własne rozstrzygnięcie.
    - Skutek: po skutecznym wyniku źródła (wynik stosowany po reasumpcji) nieotwarte cele dostają `IRRELEVANT`. Brak kworum, anulowanie, pominięcie i przerwanie nie są odrzuceniem. Otwarcie bezprzedmiotowej pozycji jest blokowane także w API. Pozycje otwarte lub zamknięte z aktywną przyczyną: tylko konflikt w panelu, historia bez zmian.
    - Przeliczenie (`recomputeIrrelevance()`): po zmianie powiązań, zamknięciu, korekcie większości, anulowaniu, reasumpcji i usunięciu. Usunięcie jednej z dwóch przyczyn nie odblokowuje pozycji. Ręczne oznaczenie i przywrócenie (`POST /api/votes/[id]/irrelevant`, CORE, bez uzasadnienia) jest zapamiętane i wygrywa z przeliczeniem.
    - Kopia bloku przenosi powiązania tylko między nowymi ID; pominięte powiązania zewnętrzne wraca jako `skippedLinks`. Kopia pojedynczej pozycji powiązań nie przenosi.
  - Widoczność: przyczyny z numerami źródeł, konflikt i uwagi tylko w panelu operatora. Radny, ekran sali i widok publiczny nie dostają przyczyn; publicznie pokazywane są tylko głosowania przeprowadzone.
  - Raport zbiorczy: filtr `blok=<id>`; tylko głosowania przeprowadzone (wydruk pozycji nieprzeprowadzonych usunięty w etapie 7). Raport indywidualny bez zmian.
  - Raport zbiorczy (układ od etapu 7): pasek „Głosowanie nr N” bez numeru posiedzenia; pod tytułem tylko „Głosuje: …” / „Głosowanie tajne” i godzina zakończenia (data przy kilku dniach); bez operatora, rodzaju, kworum i nagłówka wykazu imiennego. Statystyki w jednej czarnej tabeli (głosy, skład, a gdy większość inna niż zwykła - np. „W. BEZWZGLĘDNA” z progiem). Wszystkie linie czarne.
  - Protokół: przebieg chronologiczny. Czynność w punkcie już rozpatrywanym, gdy w międzyczasie rozpatrywano inny, to „Ad N. tytuł” (pogrubione) z „Powrót do rozpatrywania punktu.” i dalszym przebiegiem. Punkty bez czynności na końcu, gdy żaden dalszy punkt nie był rozpatrywany. Głosowanie wg wzoru: „Głosowanie nr N” (pogrubione), tytuł, „Wynik głosowania:”, „Głosowało - n”, „Za - n”, „Przeciw - n”, „Wstrzymało się - n”; bez oceny wyniku (przyjęto/odrzucono tylko w panelu i u przewodniczącego).
- **`preVoteQuestions`** (etap 7/8, opcja na karcie „Obrady”, domyślnie wyłączona, niezależna od bloków)
  - Model: `SpeakerList.kind = QUESTIONS`, `voteId`, `questionsOpen` (indeks, bez nowego `@unique`). Kolejka to zwykła lista mówców: zapis, wycofanie, kolejność, czas wystąpienia; bez profilu dyskusji; oddzielna od dyskusji nad punktem.
  - `POST /api/votes/[id]/questions` `{ open }` - operator albo przewodniczący posiedzenia; tylko przygotowane głosowanie; otwarte zapisy w posiedzeniu naraz jedne. Otwarcie głosowania zamyka zapisy (`openVote`). Bez pól w kreatorze.
  - Obsługa: przycisk „Pytania (n)” przy przygotowanym głosowaniu i w widoku bloku, panel kolejki „Pytania: …” w środkowej kolumnie. Przewodniczący: kolejka z udzielaniem głosu i zamykaniem zapisów, otwieranie przy pozycjach bloku i głosowaniach bieżącego punktu.
  - Uczestnik (`/api/me/session` `questions`): tylko zapis / wycofanie i punkt porządku jako kontekst - bez tytułu, karty i zapowiedzi głosowania. Ekran sali i OBS: przy otwartych zapisach albo trwającej kolejce pokazują „Pytania” z punktem porządku (bez tytułu głosowania), kolejkę, mówcę i pomiar czasu (ta sama obsługa co lista mówców).
  - Opcja wyłączona: przyciski, kolejka i dane uczestnika znikają (trasa 403); zwykła dyskusja działa.
- **Opcje głosowania**
  - `packageVotes` (`type = PACKAGE`), `polls` (`pollMode`), `booth` (`boothMode`), `votePin` (`pinRequired`).
  - Serwer: `voteFeatureGate()` przy tworzeniu (pojedynczo i zbiorczo) i edycji; `voteFeatureError()` przy otwarciu (`src/lib/openVote.ts`).
  - Interfejs: pola w kreatorze głosowania są ukryte. Przy edycji istniejącego głosowania z daną cechą pole zostaje widoczne.
- **`weightedVotes`** (rozdz. 24: wagi głosów) - `src/lib/weightedVotes.ts`
  - Model: `OrgUnitMember.voteWeight` i `MeetingParticipant.voteWeight` (domyślnie 1; waga miejsca, nie konta; przy dołączeniu organu do posiedzenia waga członkostwa trafia do uczestnika z wagą 1, przy kilku organach - największa); `Vote.weighted`, `quorumByWeight`, `majorityByWeight` (domyślnie od sum wag), `resultWeights` (sumy z zamknięcia), `secretYesW` / `secretNoW` / `secretAbstainW`; `VoteRoster.weight` (migawka otwarcia); `Ballot.weight`.
  - Głosowanie ważone włącza się świadomie dla danego głosowania, tylko za/przeciw/wstrzymuję się (jawne i tajne). Zastępca i upoważniony głosują wagą miejsca. Zmiana wagi w trakcie nie zmienia otwartego głosowania; wynik historyczny zachowuje wagi z migawki.
  - Kworum przy otwarciu i przy zamknięciu oraz większość: osobno od sumy wag albo liczby osób (`openParams.weights`: skład, obecni, uprawnieni). Korekta większości przelicza się z `resultWeights`.
  - Wyniki: panel operatora (sumy wag, podstawy, próg), karta uczestnika („Liczba Twoich głosów”), ekran sali (sumy wag zamiast osób), ekran przewodniczącego, raport jednostkowy i raport z głosowań (PDF i DOCX: drugi wiersz sum, waga przy nazwisku, blok „Głosy (suma wag)”), protokół, CSV. Raporty rozróżniają liczbę osób i sumę wag.
  - Interfejs: pole „Waga” w uczestnikach posiedzenia i „Waga głosu” w składzie organu, przełącznik i podstawy w kreatorze głosowania - tylko przy włączonym module. Bez modułu wszystkie głosowania liczą osoby.
- **`splitVoting`** (art. 411³ KSH: głosowanie odmienne z każdej akcji; wymaga `weightedVotes`)
  - `Vote.splitVoting`; `Ballot.splitYes` / `splitNo` / `splitAbstain` (jawne; `choice = null`); tajne - tylko liczniki `secret*W`, karta bez treści.
  - Uczestnik dzieli swoją wagę na za, przeciw i wstrzymuję się (liczby całkowite, łącznie od 1 do wagi; głosy nierozdzielone nie są oddane). Podział całości na jedną odpowiedź zapisuje się jako zwykły głos. Pole podziału widzi tylko osoba z wagą większą niż 1.
  - Głos podzielony liczy się do udziału (głosowało), nie do liczby osób za, przeciw i wstrzymujących się; w sumach wag - częściami. Większość zawsze od sumy wag. W wykazach imiennych znacznik „dz.” z rozkładem (jawne).
- **`proxyCast`**
  - Serwer: `onBehalfUserId` w `/api/votes/[id]/cast`. Cofnięcie głosu (`reset`) zostaje dostępne.
  - Interfejs: panel głosu w imieniu uczestnika.
- **`jointDiscussion`**
  - Serwer: zapis w `/api/meetings/[id]/joint-discussion`.
  - Interfejs: pozycje menu punktu.
- **`roomPlan`**
  - Serwer: `/api/room-layouts/**`, `/api/rooms/[id]/layouts`, `/api/meetings/[id]/seating`; plan na ekranie (`planSnapshotFor`, trasa display).
  - Interfejs: „Sala i rozmieszczenie”, sekcja „Sale i plany”.
  - `Settings.roomPlanEnabled` zostaje jako ustawienie zachowania („pokazuj plan podczas głosowania”) i działa tylko przy włączonej opcji.

**Odczyt przez operatora:**
- Trasy z `operatorRead` przepuszczają `GET` operatora także przy wyłączonej funkcji, dzięki czemu dawne dane, historia i raporty pozostają dostępne.
- Menu operatora pokazuje Informator, Uchwały i Interpelacje także wtedy, gdy istnieją dane.

## 2A. Wspólne ustawienia organu i ich wykorzystanie przez moduły

Ustawienia organu (edytor grupy w „Grupy”) nie są modułem i nie mają przełącznika. Katalog 13 modułów pozostaje bez zmian. Zasady miejsc (karta „Zastępstwa i upoważnienia”) opisuje wpis `deputies`.

### Kadencje (Prompt 1A)

- **Konfiguracja:** sekcja „Kadencje” z nazwą lub oznaczeniem, datą rozpoczęcia i opcjonalną datą zakończenia (`OrgUnitTerm`, API `/api/org-units/[id]/terms`).
  - Domyślnie lista jest pusta. Organ bez kadencji działa jak dotychczas: bez pól, komunikatów i filtrów.
  - Bieżąca kadencja wynika z dat w strefie instalacji (Europe/Warsaw, koniec włącznie). Okresy jednego organu nie mogą się nakładać; kolejną kadencję można dodać z wyprzedzeniem. Różne organy mają własne kadencje.
  - Dodanie kadencji nie resetuje numeracji, nie zmienia praw i nie uruchamia wysyłek.
  - Kadencji użytej we wpisach lub uprawnieniach nie można usunąć. Korekta dat nie przenosi wpisów już przypisanych.
  - Kadencja nie wpływa na konta, grupy, składy, okresy członkostwa, skład posiedzenia, prawo głosu, zastępstwa, obecność, kworum ani wyniki.
- **Przypisanie wpisów** (`termId` przy wpisie, utrwalane, kod: `src/lib/terms.ts`):
  - interpelacje i zapytania: data złożenia w aplikacji albo data wpływu pisma wprowadzonego przez operatora;
  - projekty uchwał: data złożenia projektu; uchwały: data podjęcia (zamknięcie głosowania końcowego).
  - Późniejsza edycja, odpowiedź, załącznik, import ani dzisiejsza data nie przenoszą sprawy. Szkic interpelacji nie zużywa numeru.
  - Starsze wpisy pozostają „bez przypisania”. Przycisk „Przypisz starsze wpisy” przypisuje je według dat dopiero po potwierdzeniu operatora (`/api/org-units/[id]/terms/assign`, najpierw podgląd liczb).
- **Numeracja:** dotychczasowy schemat z Ustawień zostaje. W sekcji „Kadencje” można osobno dla serii (interpelacje, zapytania, projekty uchwał, uchwały) włączyć numerację od 1 w każdej kadencji organu (`OrgUnit.termNumbering`).
  - Zakres licznika: organ, seria i kadencja (`OT:<id>`); w numerze nazwa kadencji (interpelacje `1/III`, rejestr uchwał przez `{kadencja}` w schemacie).
  - Brak kadencji dla daty wpisu w serii kadencyjnej wstrzymuje tylko nadanie numeru (409 ze wskazaniem, co uzupełnić). Interpelacja zostaje złożona bez numeru; projekt nie jest rejestrowany, formularz pozostaje wypełniony. Inne funkcje działają.
  - Równoczesne nadanie: blokada transakcyjna zakresu i unikalny indeks. Ponowienie żądania: klucz żądania (`requestKey`) w formularzach rejestracji projektu i wprowadzenia pisma; ponowienie zwraca ten sam wpis i numer.
  - Istniejące numery, identyfikatory i adresy nie są zmieniane.
- **Filtry, liczniki i eksporty:** filtr „Kadencja organu” (Wszystkie, Bez przypisania, kadencje organów) w rejestrze interpelacji i zapytań oraz w rejestrach projektów i uchwał; parametr `kadencja_organu` działa też w eksportach XLSX, PDF i DOCX. Liczba spraw w eksporcie liczy sprawy, nie pisma. Filtr jest ukryty, gdy żaden organ nie ma kadencji. Dotychczasowy filtr tekstowy „kadencja” (oznaczenie z Ustawień) działa bez zmian.
- **Uprawnienia:** w miejscu nadawania prawa „Składanie interpelacji i zapytań” można ograniczyć je do kadencji organu z zakresu prawa (pole „Okres”).
  - Prawo kadencyjne obowiązuje tylko, gdy ta kadencja jest bieżąca; nie przechodzi na następną. Konto, członkostwo, istnienie kadencji ani filtr archiwalny nie nadają i nie przywracają prawa.
  - Sprawdzane na serwerze przy każdym żądaniu (`activeGrants()` w `src/lib/inquiryAccess.ts`), także w otwartej sesji i przez API. Prawa bezterminowe i prawa w innych organach pozostają.
  - Zakończenie kadencji nie zamyka spraw: operator i odpowiadający dopisują odpowiedzi i kończą obsługę; terminy, powiązania, historia i publikacja bez zmian.
- **Historia:** wpisy `TERM_CHANGED` (dodanie, zmiana, usunięcie, przypisanie wpisów).
- **Ograniczenie:** organ główny z Ustawień (wpisy bez organu) nie ma kadencji; kadencje dotyczą organów zdefiniowanych w „Grupy”.

### Integracje oczekujące na brakujące funkcje

- **Rejestr druków:** druki są plikami projektu (`RegisterFile.role = PRINT`) bez własnej numeracji. Po dodaniu numerowanego rejestru druków: seria `PRINT` w `TERM_SERIES`, zakres licznika przez `termNumberingScope()` i `termIdFor()` z datą wpływu druku, kolumna `termId` przy wpisie i filtr przez `termWhere()`.
- **Wysyłka w imieniu organu:** wiadomości i zawiadomienia wysyła dziś wyłącznie operator (moduły `notices` i `dispatch`); nie ma prawa wysyłki nadawanego uczestnikom ani wysyłki zaplanowanej. Po dodaniu takiego prawa: osobne uprawnienie z opcjonalnym `termId`, sprawdzanie jak w `activeGrants()` przy wykonaniu i ponownie tuż przed wysłaniem zaplanowanej wiadomości (wygasłe prawo: wstrzymanie i status u nadawcy i obsługi, bez automatycznej wysyłki po przywróceniu prawa). Adresaci zapisywani przy wiadomości (aktualny skład z okresów członkostwa w chwili przygotowania), bez podmiany przy zmianie kadencji. Powiadomienia systemowe niezależne od tego prawa.
- **Zgłaszanie projektów przez uczestników:** projekty rejestruje operator; brak prawa zgłaszania nadawanego uczestnikom. Po dodaniu: ten sam wzorzec co prawo składania interpelacji.

## 3. Mapa zależności

```
notices --(wysyłka zawiadomień)--> dispatch       czynność wymaga obu
elections  - niezależne od -  voteBlocks          osobne rodzaje serii
jointCommittees, deputies, opcje głosowania       niezależne od siebie
portal (planowany) nie wpływa na /public/<id>     publiczny widok pojedynczego posiedzenia jest w CORE
```

- Czynność łącząca dwa moduły wymaga obu tylko dla tej czynności: `requireFeature("notices", "dispatch")` albo `featureGate(method, ["notices", "dispatch"])`.
- Wspólne API i CORE działają dalej.

## 4. Zasady przechowywania i migracji

- **Źródło prawdy:** tabela `FeatureToggle { key, enabled, pendingDisable, updatedById, updatedAt }`. Brak wiersza oznacza, że funkcja jest wyłączona.
- **Stan początkowy:** ustala go `seedFeatures()` raz, z zajęciem przez `Settings.featuresSeededAt`. Wywołuje go `scripts/post-migrate.ts`, a awaryjnie także pierwszy odczyt.
  - **Aktualizacja** (setupComplete albo istniejące posiedzenia): wiersze dla działających funkcji według `upgradeDefault`. Dawne kolumny `Settings.inquiriesEnabled` i `Settings.resolutionsEnabled` są czytane tylko w tym momencie, więc jawne wyłączenia zostają zachowane.
  - **Nowa instalacja** (migracja przed `prisma/seed.ts`): brak wierszy, więc wszystko jest wyłączone.
  - Ponowne uruchomienie migracji nic nie zmienia.
- **Dawne kolumny** zostają w schemacie (oznaczone jako deprecated). Formularz ustawień i API ich już nie zapisują.
- **Nowa funkcja:** dodaj wpis do katalogu z `upgradeDefault: false`, chyba że funkcja działała już wcześniej bez przełącznika. Nowe wiersze dla istniejących instalacji dopisuje skrypt w `scripts/post-migrate.ts`, idempotentnie (`upsert ... update: {}`). Nie włączaj samoczynnie nowych publikacji ani wysyłek.
- **Wyłączenie w trakcie procedury:**
  - Jeżeli trwa procedura zależna od funkcji (`ACTIVE_USE` w `src/lib/features.ts`, np. otwarte głosowanie z PIN-em, komisji albo z zastępcą), wyłączenie jest zapisywane jako `pendingDisable`.
  - Funkcja działa do bezpiecznego zakończenia procedury. Ustawienia pokazują „Wyłączenie po zakończeniu trwającego głosowania”.
  - Wyłączenie jest stosowane przy pierwszym odczycie po zakończeniu i zapisywane w dzienniku (`FEATURE_CHANGED`).
- **Wyłączenie** nie usuwa danych, historii, numeracji ani ustawień modułu.
- **Ponowne włączenie** przywraca dostęp i nie powtarza wysyłek ani publikacji, bo ich stan jest zapisany w danych (doręczenia, `emailSkipped`, daty publikacji).
- **Pamięć podręczna stanu:** 1 s na proces (`invalidateFeatures()` po zmianie przez API).

## 5. Jak podłączyć funkcję

### Serwer

```ts
// Trasa modułu: pierwsza instrukcja obsługi.
import { featureGate } from "@/lib/features";
export async function POST(req: Request) {
  const gate = await featureGate("POST", "info"); if (gate) return gate;
  ...
}
export async function GET() {
  const gate = await featureGate("GET", "info", { operatorRead: true }); if (gate) return gate;
  ...
}

// Wewnątrz guarded(): wyjątek HttpError 403.
import { requireFeature, isEnabled } from "@/lib/features";
await requireFeature("notices", "dispatch");
if (await isEnabled("proxyCast")) { ... }
```

### Interfejs

- Strona serwerowa pobiera `await getFeatures()` i przekazuje mapę (`FeatureMap`) do komponentu klienta. Panel posiedzenia dostaje ją w `/api/meetings/[id]/state` jako `features`.
- W komponencie: `const on = (k: FeatureKey) => (features ? features[k] : true);` i `{on("voteBlocks") && <button ...>}`.
- Ukrywaj zakładki, pola, przyciski i liczniki. Nie dodawaj tekstów objaśniających.
- Przełączniki renderuje `src/components/operator/FeatureSwitches.tsx`:
  - `ModulesPanel` pokazuje działające moduły z katalogu i konfigurację pod kartą modułu;
  - `OptionSwitches` pokazuje opcje danej karty ustawień.
  - Zapis idzie od razu przez `PATCH /api/settings/features`.

### Test

`tests/e2e/modules.spec.ts` biegnie w projekcie Playwright `global-state`: po pozostałych testach, pojedynczo, z odtworzeniem stanu. Przypadki:
- pełne posiedzenie bez rozszerzeń;
- każda opcja i moduł osobno;
- bezpośrednie wywołanie wyłączonej funkcji;
- link publiczny;
- druk bez wysyłki;
- wybory niezależne od bloków;
- dane po ponownym włączeniu;
- odłożone wyłączenie;
- nowa instalacja i aktualizacja na osobnych, tymczasowych bazach.

Pojedynczy plik uruchamiaj z `--no-deps`. Testy, które zmieniają ustawienia całej instalacji, dopisuj do `GLOBAL_STATE` w `playwright.config.ts`.

## 6. Funkcje planowane: docelowe miejsca

- **`portal` - Portal posiedzeń**
  - Zbiorcza strona publiczna: lista posiedzeń, wyszukiwarka, filtry według organu i kadencji.
  - Przełącznik w „Moduły”.
  - Pojedyncze adresy `/public/<id>` oraz przyciski „Widok publiczny” i „Kopiuj link” zostają w CORE i działają także przy wyłączonym portalu.
  - Publikować wolno wyłącznie przeprowadzone, udostępnione głosowania (zob. etap 1/8, `src/lib/resultAudience.ts`).
- **`circulation` - Głosowania obiegowe**
  - Głosowanie z przedziałem czasu poza obradami na żywo.
  - Docelowo osobny rodzaj procedury w kreatorze głosowania i lista u uczestnika.
  - Zadanie cykliczne zamykające po terminie, wstrzymywane przy wyłączonym module.
- **`weightedVotes`** - przeniesione do działających (sekcja 2), z opcją `splitVoting`.
- **`preVoteQuestions`** - przeniesione do działających (sekcja 2).

## 7. Uzasadnienia

Operator nigdy nie musi wpisywać uzasadnienia. Historia czynności powstaje automatycznie.
- Korekta obecności (`/api/meetings/[id]/attendance-report/correction`) i zmiana numeru projektu albo uchwały przyjmują opcjonalne „Uwagi”.
- Dawne komentarze zostają w historii i raportach.

## 8. Odbiór i wydajność (etap 8/8)

- Testy odbioru: `tests/e2e/acceptance.spec.ts` i `tests/acceptance/` (opis w `tests/acceptance/README.md`).
- Przyjęcie głosu bierze współdzieloną blokadę głosowania (`lockVoteForCast`, `src/lib/booth.ts`), a otwarcie, edycja, kabina, zamknięcie, przerwanie i anulowanie biorą wyłączną (`lockVoteRow`). Głosy nie czekają na siebie, a każdy wchodzi przed zamknięciem albo widzi stan po nim.
- Przyjęty głos publikuje `vote.cast`:
  - obsługa dostaje zdarzenia łączone: pierwsze od razu, kolejne najwyżej co 500 ms (`publishCastToMeeting`);
  - uczestnik dostaje tylko zdarzenie o własnym głosie (inne urządzenie, głos w jego imieniu), bez identyfikatora osoby.
- Panele uczestnika i operatora nie wysyłają nowego pobrania stanu, gdy poprzednie trwa. Wykonują jedno ponowne pobranie po jego zakończeniu.
- Ekran sali i ekran przewodniczącego odświeżają się cyklicznie.
