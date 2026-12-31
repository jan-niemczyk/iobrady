# Zakres rozwoju - plan na czas po etapach 1-8

Stan realizacji (31.12.2026): wykonane rozdz. 2-13, 15-21 (z 23.1 i 25) oraz rozdz. 4.
Rozdz. 21: próba posiedzenia (menu „Więcej” w panelu posiedzenia; kopia składu, porządku, materiałów,
głosowań i planu sali, bez projektów uchwał, rejestrów, widoku publicznego, zawiadomień, kalendarza
i zestawień obecności), karta „Gotowość” w panelu, stan kopii zapasowych w Ustawieniach
(karta „Bezpieczeństwo”; zapis ze scripts/backup.sh i scripts/restore-drill.sh), obecni bez połączenia
w panelu operatora.
Rozdz. 23 (część techniczna): nagłówki DOCX jako style nagłówków (Nagłówek 1-3, wygląd bez zmian)
we wszystkich generatorach DOCX, skróty nieaktywne pod oknami modalnymi i bez powtarzania przy
przytrzymaniu, etykiety pól powiązane z polami, informacja tekstowa o braku połączenia i nieaktywnym
koncie, linki w komunikatach podkreślone, układ bez przewijania w poziomie od 320 px, strona 404
z obszarem głównym. Skan axe (WCAG 2.1 AA) stron operatora, radnego i ekranu sali bez naruszeń.
PDF z pdfmake nie ma znaczników struktury (ograniczenie biblioteki) - dokumentem dostępnym jest DOCX.
Wszystkie wydruki PDF i DOCX powstają na serwerze (czcionka z ustawień, uprawnienia sprawdzane przy pobraniu);
przeglądarka tylko pobiera gotowy plik.
Do podjęcia po zakończeniu serii briefów „Etap 1/8 ... 8/8” (briefy rozstrzygają kolizje w swoim zakresie):
- etap 5 planu: rozdz. 23 (dostępność i wygoda pracy),
- etap 6 planu: rozdz. 14 (opcjonalne zgłaszanie projektów), rozdz. 22 (nagrania i odnośniki), rozdz. 24 (głosowania obiegowe; wagi głosów zrealizowane - moduł `weightedVotes` z opcją `splitVoting`),
- rozdz. 24A (posiedzenie jednorazowe - osobna instancja wydarzeniowa).
Przed podjęciem sprawdź, co z tych rozdziałów zrealizowały już etapy 1-8 (zob. docs/MODULY.md).

Poniżej pełna treść dokumentu zakresu (myślniki zamienione na „-”).

---

# iOBRADY - pełny, scalony zakres rozwoju aplikacji

Dokument do przekazania programiście lub modelowi AI. Stan ustaleń na 27 grudnia 2026 r. Przed rozpoczęciem prac sprawdź, które wymagania spełnia już aktualna wersja aplikacji.

## Polecenie i sposób pracy

Przeanalizuj aktualny kod aplikacji iOBRADY i zrealizuj poniższy zakres etapami. Najpierw ustal, które wymagania są już spełnione, które wymagają uzupełnienia, a które są nowe. Wykorzystuj istniejące mechanizmy i wspólny model danych. Nie twórz równoległych modułów realizujących to samo zadanie.

Dla każdego wymagania opisz krótko stan obecny, potrzebną zmianę, zależności i sposób sprawdzenia. Następnie wdrażaj kompletne procesy obejmujące dane, interfejs, dokumenty, ekran sali, transmisję i widok publiczny w zakresie właściwym dla danej funkcji. Zmiany w repozytorium nie oznaczają zgody na samodzielne wdrożenie produkcyjne.

**Zachowaj obecny zakres uprawnień.** W standardowej instancji pozostaw dotychczasowe logowanie, role, zasady dostępu i przyznawania uprawnień. Wybór komisji w głosowaniu dotyczy wyłącznie osób już uprawnionych do głosowania w tych komisjach. Opisany w rozdziale 24A sposób logowania uczestników dotyczy wyłącznie osobnej instancji wydarzeniowej. Również w niej obowiązują dotychczasowe zasady wykonywania czynności w posiedzeniu.

Zachowaj prosty polski interfejs. Funkcje zaawansowane pokazuj tam, gdzie są potrzebne. Dodatkowe moduły powinny być możliwe do wyłączenia dla organów, które ich nie używają. Wprowadzaj konkretne komunikaty o stanie i błędach, bez zbędnych objaśnień w każdym formularzu.

Istniejące funkcje, m.in. głosowania jawne, tajne i pakietowe, tryb kotarkowy, obecność, dyskusja, dokumenty, interpelacje, informacje i prezentacja, muszą współpracować z nowymi rozwiązaniami.

## 2. Wspólne posiedzenia kilku grup

- Jedno posiedzenie może obejmować kilka komisji lub innych organów. Ma wspólny porządek, materiały i dyskusję, przy zachowaniu tożsamości każdej grupy.
- Uczestnik należący do kilku grup pojawia się raz na ogólnej liście osób. System zachowuje jego przynależności i prawa w każdej grupie.
- Pokaż osobno skład, obecność i kworum każdej komisji. Obecność techniczna w aplikacji nie zastępuje potwierdzenia udziału w obradach.
- Raport zbiorczy może przedstawiać całe posiedzenie, a raport grupy - jej udział i rozstrzygnięcia. Wyjaśnij w zestawieniach, czy liczona jest osoba, udział organu czy posiedzenie, aby uniknąć podwójnego naliczania.

## 3. Głosowania dla wybranych grup uczestniczących w posiedzeniu

Przy tworzeniu głosowania dodaj wybór grup uprawnionych spośród organów przypisanych do posiedzenia. Operator musi móc sprawdzić wynikową listę uprawnionych przed rozpoczęciem.

Obsłuż trzy warianty:

1. **Jedna grupa** - głosują członkowie wskazanej komisji.
2. **Kilka grup, osobne rozstrzygnięcia** - od razu obsłuż jednoczesne głosowania poszczególnych komisji, uruchamiane wspólnie, każde z własnym kworum, większością, wynikiem i raportem. To domyślny wariant dla wspólnych posiedzeń komisji.
3. **Kilka grup, wspólne rozstrzygnięcie** - jeden zbiór uprawnionych i jeden wynik, wyłącznie po świadomym wyborze i skonfigurowaniu zasad takiego głosowania. Osoba należąca do kilku wybranych grup jest liczona raz.

- W wariancie odrębnych rozstrzygnięć członek dwóch komisji oddaje dwa niezależne głosy w dwóch głosowaniach. Nie przenoś automatycznie jego odpowiedzi między komisjami.
- Jednoczesność jest wymaganiem pierwszej wersji obsługi wspólnych posiedzeń komisji. Jedną czynnością uruchom głosowania wybranych komisji; nie zastępuj tego kolejnym uruchamianiem głosowań grup.
- Uczestnik należący do kilku głosujących komisji ma równocześnie dostęp do osobno oznaczonych kart każdej z nich. Każda karta ma własny stan oddania i potwierdzenia głosu.
- Panel prowadzącego pokazuje równolegle postęp, kworum, stan zakończenia i wynik każdej komisji. Zakończenie głosowania jednej komisji nie zamyka głosowań pozostałych; prezentacja i raporty zachowują ich odrębność.
- Kworum i większość dotyczą właściwego organu lub skonfigurowanego zbioru uprawnionych, a nie wszystkich osób na wspólnym posiedzeniu.
- Indywidualne wyłączenia działają w obrębie właściwego głosowania. Ich wpływ na podstawy obliczeń musi być jawnie określony w konfiguracji, nie domyślnie sprowadzany do pomniejszenia pełnego składu.
- Karty głosowania otrzymują wyłącznie uprawnieni. Pozostali widzą informację, które komisje głosują, oraz przebieg i wyniki w zakresie wynikającym z uprawnień i jawności.
- Automatyczne zamknięcie uwzględnia wyłącznie właściwy zbiór uprawnionych obecnych, według przyjętej reguły.
- Nazwa organu jest widoczna w panelach, prezentacji, transmisji, raporcie zbiorczym, protokole i widoku publicznym.
- Utrwal skład, członkostwa, wyłączenia i parametry obliczeń użyte do głosowania. Późniejsze zmiany nie mogą zmieniać historii.
- **Kontrola głosowań po zmianie składu lub skopiowaniu.** Po zmianie składu lub grup posiedzenia oraz po skopiowaniu głosowania sprawdź listę uprawnionych, przynależność do komisji, wyłączenia, kworum i podstawę większości. Pokaż wykryte niezgodności operatorowi; nie uruchamiaj głosowania z nierozstrzygniętą konfiguracją. Kontrola dotyczy głosowań przygotowanych do uruchomienia i nie zmienia danych głosowań zakończonych.

## 4. Członek i zastępca przypisani do jednego miejsca

- Umożliw przypisanie do jednego miejsca w organie członka i jego zastępcy.
- Prawo głosu z tego miejsca ma najwyżej jedna osoba w danym głosowaniu. Kworum i skład nie mogą liczyć tego miejsca podwójnie.
- Obsłuż przekazanie głosu członkowi lub zastępcy wyłącznie w granicach istniejących uprawnień i zasad organu. Nie zmieniaj roli ani zakresu dostępu konta.
- Pokaż, kto aktualnie reprezentuje miejsce. Jeśli zasady organu przewidują automatyczne zastępstwo, uwzględnij wymagany czas nieobecności lub rozłączenia członka i sprawdź, czy zastępca jest już uprawniony do jego zastępowania.
- Odróżnij formalną obecność od stanu połączenia. Krótkie rozłączenie nie zmienia automatycznie listy obecności.
- Zmianę reprezentanta uwzględniaj między głosowaniami. Nie dopuszczaj do podwójnego głosu ani do zmiany reprezentanta po oddaniu głosu w trwającym głosowaniu.
- Utrwal w raporcie, kto reprezentował miejsce. Zachowaj dotychczasowe zasady udziału w dyskusji.

## 5. Posiedzenie w kilku terminach

- Jedno posiedzenie może odbywać się jednego dnia, przez kolejne dni lub w terminach oddzielonych przerwą.
- Zachowaj jeden numer posiedzenia, wspólny porządek i ciągłość numeracji głosowań.
- Dla każdej części zapisuj jej termin, faktyczne godziny, obecność oraz rozpatrzone punkty i głosowania.
- Rozróżnij przerwę techniczną, odroczenie dalszej części i ostateczne zamknięcie posiedzenia.
- Umożliw zawiadomienie o kontynuacji, aktualizację kalendarza oraz eksport dokumentacji całego posiedzenia lub jego części.

## 6. Szablony i przygotowanie posiedzenia

- Szablon posiedzenia obejmuje powtarzalny porządek, ustawienia dyskusji, przygotowane głosowania oraz powiązania z szablonami dokumentów.
- Zachowaj rozróżnienie między grupą określającą organ i skład a szablonem określającym przebieg posiedzenia.
- Umożliw tworzenie posiedzenia z szablonu i kopiowanie całego posiedzenia lub wybranych elementów.
- Dodaj import porządku z DOCX oraz wklejanego tekstu, z podglądem punktów i podpunktów przed zatwierdzeniem.
- Przypisuj referentów, wnioskodawców i komisje opiniujące, korzystając ze słowników i ręcznych wpisów dla osób spoza systemu.
- Kopiowanie nie przenosi obecności, oddanych głosów, czasów realizacji ani zakończonych stanów jako zdarzeń nowego posiedzenia.

## 7. Zbiorcze operacje i stany punktów porządku

- Umożliw zaznaczanie wielu punktów, wspólne przesuwanie, kopiowanie do jednego lub kilku posiedzeń, przypisywanie referenta i dodawanie przygotowanych głosowań.
- Przy kopiowaniu pozwól wybrać elementy: treść, materiały, ustawienia i projekty głosowań. Zachowuj zaznaczenie po operacjach, gdy nadal ma zastosowanie.
- Pozwól przenieść punkt w konkretne miejsce bez wielokrotnego klikania strzałek. Zachowaj prawidłową strukturę podpunktów i pozycje nienumerowane.
- Rozróżnij: usunięcie roboczego punktu, ukrycie na ekranie, zdjęcie z porządku i zakończenie rozpatrywania.
- Zdjęty punkt pozostaje w dokumentacji z oznaczeniem i opcjonalnym powiązaniem z decyzją lub głosowaniem. Ukrycie na ekranie nie jest zdjęciem z porządku.
- Zachowaj ręczne oznaczanie punktu jako zakończonego bez dopisywania fikcyjnych godzin.
- **Ochrona porządku przed przypadkowym przesunięciem.** Po rozpoczęciu obrad zablokuj przypadkowe przeciąganie punktów. Zmiana kolejności wymaga świadomego włączenia trybu edycji przez uprawnioną osobę i zatwierdzenia nowej kolejności.

## 8. Dyskusja łączna nad kilkoma punktami

- Operator lub uprawniony prowadzący może objąć wspólną dyskusją kilka punktów, również niekolejnych, przed posiedzeniem lub w jego trakcie.
- Utwórz jedną listę mówców, obsługę ad vocem i wspólny licznik czasu. Zachowaj odrębność punktów, materiałów i rozstrzygnięć.
- Przed połączeniem pokaż podgląd istniejących zgłoszeń. Zachowaj ich kolejność i rodzaj; nie usuwaj po cichu powtórnych zgłoszeń tej samej osoby. Pozwól prowadzącemu uporządkować kolizje zgodnie z limitem wypowiedzi.
- W dyskusji łącznej stosuj oznaczenie **„Pkt 1, 2, 3 i 5 porz. obrad”**. Wymień wszystkie numery w kolejności porządku obrad, również gdy są kolejne. Oddziel je przecinkami, a przed ostatnim wstaw „i”. Dla dwóch punktów stosuj np. „Pkt 2 i 5 porz. obrad”. Tytuły punktów pokaż osobno. Stosuj ten sam zapis w panelach, na ekranie sali, w transmisji, protokole i raporcie zbiorczym.
- Udostępnij materiały wszystkich objętych dyskusją punktów.
- Zakończenie wspólnej dyskusji nie kończy automatycznie wszystkich punktów. Po dyskusji można przeprowadzić osobne głosowania, również dla różnych komisji.
- W protokole opisz wspólną dyskusję raz, z odniesieniami do punktów. Wyniki głosowań pozostają przy właściwych punktach.
- Limity wspólnej dyskusji nie mnożą się automatycznie przez liczbę połączonych punktów.

## 9. Profile i limity dyskusji

- Obsłuż limity pojedynczych wystąpień, łącznego czasu uczestnika i liczby zgłoszeń w punkcie lub dyskusji łącznej.
- Umożliw różne czasy pierwszej, drugiej i kolejnych wypowiedzi oraz odrębne lub wspólne limity wypowiedzi zwykłych i ad vocem.
- Obsłuż budżet czasu całej dyskusji i czas klubów, jeśli organ z nich korzysta.
- Prowadzący widzi wykorzystany i pozostały czas oraz liczbę wystąpień.
- Pozwól wybrać ostrzeganie albo blokowanie kolejnych zgłoszeń. Uprawniony prowadzący może świadomie przedłużyć czas lub dopuścić dodatkową wypowiedź.
- Przypisuj profile do organu, posiedzenia lub konkretnego punktu. Zachowaj tryb bez limitu, priorytety, zapisy do przyszłych punktów i udział gości.

## 10. Komunikaty do prowadzącego obrady

Dodaj dyskretny kanał komunikacji obsługi z prowadzącym. Przykłady: „Pozostała poprawka nr 3”, „Komisja Budżetu nie ma kworum”, „Referent jeszcze nie dotarł”, „Proszę ogłosić przerwę techniczną”.

- Odbiorcę wybieraj spośród osób, które w aplikacji pełnią już funkcję prowadzącego lub przewodniczącego komisji. Przed wysłaniem pokaż wybranych odbiorców.
- Wysyłanie i odbieranie komunikatów odbywa się w ramach dotychczasowych uprawnień do obsługi i prowadzenia posiedzenia.
- Komunikat zwykły pojawia się w stałym, dyskretnym panelu. Pilny jest wyraźnie wyróżniony i może mieć opcjonalny krótki dźwięk.
- Rozróżnij stan wysłania, dostarczenia do aktywnego panelu, wyświetlenia oraz świadomego potwierdzenia przyciskiem „Przyjąłem”. Samo dostarczenie nie oznacza przeczytania.
- Umożliw odpowiedzi „Przyjąłem”, „Za chwilę”, „Podejdź do mnie” oraz własny tekst. Odpowiedź trafia do nadawcy w tym samym kontekście.
- Przygotowany wcześniej komunikat może być związany z punktem i pojawić się po jego rozpoczęciu. Dla dyskusji łącznej pokaż wskazówki wszystkich właściwych punktów w czytelnym porządku.
- Nadawca może wycofać lub oznaczyć komunikat jako nieaktualny. Odbiorca musi widzieć tę zmianę.
- Prywatna korespondencja pozostaje dostępna wyłącznie dla nadawcy i wskazanych odbiorców.
- Komunikaty nie trafiają na ekran sali, transmisję, do paneli pozostałych uczestników, widoku publicznego ani automatycznego protokołu.
- Wiadomości nie zasłaniają karty głosowania, nie przejmują jej skrótów i nie powodują przypadkowego oddania głosu. Rozłączenie odbiorcy musi być widoczne dla nadawcy.

## 11. Ściąga prowadzącego i notatki obsługi

- Przy każdym punkcie pozwól przygotować wskazówki: kolejność referentów, komisje przedstawiające opinie, kolejność głosowań, treść do odczytania i uwagi organizacyjne.
- Prowadzący widzi właściwą ściągę przy otwarciu punktu; może oznaczać wykonane czynności.
- Rozróżnij prywatne notatki użytkownika, wskazówki dla prowadzącego, notatki współdzielone z określoną obsługą i treści przeznaczone do protokołu.
- Udostępnienie notatki obsłudze nie oznacza publicznej publikacji. Zachowaj kontrolę odbiorców.
- Umożliw zapis streszczenia wypowiedzi z autorem oraz oznaczenie, czy zapis jest streszczeniem, czy cytatem.

## 12. Rejestr projektów uchwał i rejestr uchwał

- Utwórz dwa powiązane rejestry: projektów uchwał oraz podjętych uchwał.
- Rejestr projektów obejmuje numer projektu lub druku, tytuł, wnioskodawcę, datę zgłoszenia, referenta, treść, uzasadnienie, załączniki i stan rozpatrzenia.
- Automatycznie przypisuj numery projektów i uchwał według osobnych, konfigurowalnych schematów dla organu, roku lub kadencji. Ustal moment nadawania numeru i zapewnij jego unikalność także przy równoczesnej pracy operatorów.
- Pozwól określić początkowy lub kolejny numer przy wdrożeniu istniejącego rejestru. Ręczna zmiana numeru wymaga uprawnienia i pozostawia historię zmiany; usunięcie lub wycofanie pozycji nie powoduje cichego ponownego użycia numeru.
- Projekt może być skierowany do kilku komisji i powiązany z punktami różnych posiedzeń, opiniami oraz głosowaniem końcowym. Każde głosowanie wskazuje rozpatrywaną wersję tekstu; późniejsza zmiana projektu nie podmienia historycznego dokumentu.
- Obsłuż stany projektu: zarejestrowany, skierowany do komisji, oczekujący na rozpatrzenie, przyjęty, odrzucony i wycofany.
- Po przyjęciu projektu umożliw utworzenie powiązanego wpisu w rejestrze uchwał, z automatycznym nadaniem numeru oraz przejęciem tytułu, organu, daty, posiedzenia i wyniku głosowania. Ponowienie czynności nie może tworzyć duplikatu wpisu ani zużywać kolejnego numeru.
- Rejestr uchwał obejmuje numer, tytuł, datę podjęcia, organ, powiązany projekt i głosowanie, ostateczny dokument, podpisany plik oraz stan publikacji. Utworzenie wpisu nie oznacza automatycznej publikacji.
- Zapewnij wyszukiwanie, filtrowanie według organu, roku, kadencji i stanu oraz eksport spisów do DOCX i XLSX.
- Udostępnij przejście między projektem, opiniami komisji, właściwym punktem, wynikiem głosowania i podjętą uchwałą.

## 13. Przekazywanie opinii komisji do sesji

- Dodaj operację „Dołącz wynik jako opinię komisji”, ze wskazaniem projektu i punktu posiedzenia docelowego.
- Przy projekcie pokaż organ opiniujący, datę, rozstrzygnięcie, liczby głosów oraz opcjonalną treść opinii.
- Zachowaj odnośnik do pierwotnego głosowania. Nie twórz pozoru, że głosowanie komisji przeprowadzono podczas posiedzenia docelowego.
- Przy jednym projekcie mogą występować opinie wielu komisji, także odmienne.
- Korekta wyniku źródłowego musi być widoczna tam, gdzie opinię wykorzystano. Jeśli opinię zastępuje wynik innego głosowania, obsługa wskazuje go ręcznie, zachowując historię zmiany opinii; nie wymaga to powiązania głosowań przez reasumpcję.

## 14. Opcjonalne zgłaszanie projektów uchwał

- Moduł jest opcjonalny, włączany dla organów, które chcą przyjmować projekty przez aplikację.
- Udostępnij uprawnionym wnioskodawcom formularz „Zgłoś projekt uchwały”: tytuł, dokument, uzasadnienie, autor lub jednostka, proponowany termin i komisje opiniujące.
- Obsługa może zaakceptować zgłoszenie, zwrócić je do uzupełnienia albo odrzucić z informacją dla wnioskodawcy. Wnioskodawca widzi stan i uwagi do swojego zgłoszenia.
- Zaakceptowane zgłoszenie trafia do rejestru projektów z automatycznie przypisanym numerem według jego konfiguracji; obsługa może następnie dołączyć projekt do porządku posiedzenia.
- Zgłoszenie projektu nie oznacza jego automatycznej publikacji ani przyjęcia uchwały przez organ.
- Zakres obejmuje formularz w aplikacji, bez zewnętrznego API i integracji z zewnętrznymi narzędziami dokumentowymi.

## 15. Pomocnicza obsługa wyborów i przygotowanie serii głosowań

- Dodaj opcjonalne narzędzie wspomagające wybory, m.in. automatyczne przygotowywanie kolejnych tur głosowania na podstawie wyników i skonfigurowanych zasad.
- W przygotowaniu kolejnej tury uwzględnij liczbę miejsc pozostających do obsadzenia, osoby już wybrane, wycofane kandydatury, warunki przejścia do następnej tury i ewentualnej dogrywki.
- Pokaż proponowany skład kandydatów i ustawienia kolejnej tury do sprawdzenia przez prowadzącego. Narzędzie przygotowuje głosowanie; jego uruchomienie pozostaje świadomą czynnością uprawnionej osoby.
- Zachowaj istniejące typy kart. Tam, gdzie potrzebne są niestandardowe odpowiedzi, umożliw ich zdefiniowanie bez utożsamiania ankiety z formalnym rozstrzygnięciem większościowym.
- Umożliw przygotowanie serii głosowań z widoczną kolejnością, tytułami i organami głosującymi. Kolejne głosowanie wybiera i uruchamia prowadzący, bez automatycznego przechodzenia do następnego po zamknięciu poprzedniego.
- Sprawdzenie konfiguracji każdego głosowania pozostaje obowiązkowe także w serii. Zmiana zakresu grup nie może pozostawać niewidoczna dla operatora.

## 16. Dokumenty z posiedzenia i raporty z głosowań

### 16.1. Dwa rodzaje raportów i odrębny protokół

- **Raport indywidualny z jednego głosowania pozostaje bez zmian.** Zachowaj istniejący generator, wygląd, pola, układ stron, sposób wywołania i pobierania. Wyłącz ten wydruk z przeprojektowania. Dotyczy to również zmian wspólnych szablonów, stylów i ustawień eksportu.
- **Raport z głosowań** zastępuje dotychczasowy wydruk i polecenie oznaczone w aplikacji jako „Protokół”. Jest jednym dokumentem zbiorczym, w którym kolejne głosowania drukuje się ciągiem. Jego układ określa pkt 16.4.
- **Protokół z posiedzenia** otrzymuje osobny generator opisany w rozdziale 17. Przedstawia przebieg obrad, ustalenia i decyzje. Raport zbiorczy można dołączyć do niego jako jeden z załączników.
- W menu posiedzenia wyraźnie rozdziel „Raport z głosowań” i „Protokół z posiedzenia”. Przy pojedynczym głosowaniu pozostaw dotychczasową czynność pobierania. Zachowaj dostęp do już wygenerowanych dokumentów historycznych bez zmiany ich treści lub podpisów.

Przeprojektuj porządek obrad, listę obecności i pozostałe wydruki objęte zmianą. Opracuj wzory raportu zbiorczego oraz właściwego protokołu. Porównaj dokumenty na danych tego samego posiedzenia. Zasady graficzne poniżej dotyczą wyłącznie nowych i zmienianych wzorów.

### 16.2. Wspólny wygląd dokumentów

- Opracuj spójny, oszczędny styl dokumentów urzędowych nawiązujący do identyfikacji iOBRADY. O hierarchii informacji powinny decydować krój i stopień pisma, odstępy, wyrównanie i delikatne linie. Unikaj dużych pasów koloru, ozdobnych ramek, kafelków i powtarzania logo przy każdym wyniku.
- Na pierwszej stronie wyeksponuj rodzaj dokumentu, nazwę organu, numer i termin posiedzenia. Na kolejnych stronach wystarczy skrócone oznaczenie posiedzenia oraz numer strony. Uwzględnij używany przez organ papier firmowy.
- Przygotuj układ A4 do wydruku jednostronnego i dwustronnego. Zapewnij czytelność w czerni i bieli. Długie tytuły i nazwiska zawijaj bez obcinania tekstu i zmniejszania pisma w całym dokumencie.
- Nie zostawiaj nagłówka na dole strony bez fragmentu treści. Powtarzaj nagłówki tabel na kolejnych stronach. Zachowaj razem rozstrzygnięcie i odpowiadające mu liczby głosów. Nie przenoś samych podpisów na osobną stronę, jeśli można zachować przy nich końcowy fragment dokumentu.
- W DOCX korzystaj ze stylów akapitowych, list i rzeczywistych tabel, aby redakcja tekstu nie wymagała ręcznej naprawy układu. PDF powinien zawierać tekst, który można zaznaczyć i przeszukać.

### 16.3. Układ poszczególnych dokumentów

- **Porządek obrad.** Najważniejsza jest czytelna lista punktów. Przeznacz stałe miejsce na numerację, wyrównaj kolejne wiersze długiego tytułu do początku jego treści i wyraźnie odróżnij podpunkty. Numer druku i referenta umieść przy właściwym punkcie jako informacje uzupełniające. Zachowaj punkty nienumerowane.
- **Protokół.** Po krótkiej części wstępnej prowadź opis w kolejności przebiegu obrad. W każdym punkcie wyróżnij jego oznaczenie, tytuł, przebieg dyskusji i podjęte rozstrzygnięcie. Podaj zwięzły wynik głosowania przy decyzji. Szczegółowe wykazy imienne umieść w załącznikach z jednoznacznymi odsyłaczami. Dyskusję łączną opisz raz, a wyniki przypisz do właściwych punktów.
- **Lista obecności.** Zadbaj o czytelny wykaz osób i podsumowanie obecności dla każdego organu. Przy wspólnym posiedzeniu odróżnij liczbę osób uczestniczących w posiedzeniu od liczby członków obecnych w poszczególnych komisjach. W wariancie do podpisu pozostaw odpowiednio dużo miejsca na podpis odręczny.

### 16.4. Raport z głosowań drukowany ciągiem

Punktem odniesienia dla struktury jest [raport z XXXII sesji Rady Powiatu w Białogardzie z 30 października 2026 r.](https://bip.powiat-bialogard.pl/attachments/19672/download/Raport%2520z%2520g%25C5%2582osowa%25C5%2584%2520XXXII%2520Sesji%2520RP%2520w%2520Bia%25C5%2582ogardzie%2520z%2520dnia%252030%2520pa%25C5%25BAdziernika%25202026%2520roku). W przykładzie siedem głosowań mieści się na pięciu stronach. Zachowaj zasadę ciągłego składu i opracuj własny wygląd zgodny ze stylem iOBRADY.

- Na początku podaj organ, oznaczenie posiedzenia, datę i tytuł „Raport z głosowań”. Od razu rozpocznij wykaz. Zastosuj jedną numerację stron i wspólną stopkę dla całego dokumentu.
- Każde głosowanie tworzy kolejny numerowany blok. Pokaż numer głosowania, właściwy punkt porządku, treść poddaną pod głosowanie, datę, godzinę i głosujący organ. Odróżnij numer głosowania od numeru punktu. Przy eksporcie wybranych pozycji zachowaj ich oryginalne numery.
- W obrębie bloku wyróżnij rozstrzygnięcie i zwięzłe zestawienie liczb. Dla typowej karty pokaż głosy za, przeciw i wstrzymujące się, brak głosu, nieobecnych oraz liczbę uprawnionych. Wybory, inne rodzaje kart, wyłączenia i głosy nieważne przedstaw zgodnie z rzeczywistymi kategoriami. Wyjaśnij podstawę obliczenia większości i stan kworum.
- Przy głosowaniu jawnym w pełnym wariancie wypisz pod wynikiem nazwiska pogrupowane według odpowiedzi i statusu. Przy każdej grupie podaj liczebność. Nazwiska składaj w zwartych, zawijanych wierszach. W głosowaniu tajnym pokaż wyłącznie dozwolone dane zbiorcze, również w podsumowaniach i załącznikach.
- Przy jednoczesnym głosowaniu kilku komisji pod wspólną treścią wydziel wyniki każdej komisji z jej własnym oznaczeniem, kworum, rozstrzygnięciem i właściwym wykazem. Nie sumuj odrębnych decyzji. Przy świadomie wybranym wspólnym rozstrzygnięciu pokaż jeden wynik.
- Składaj wszystkie bloki w jednym przebiegu. Kolejne głosowanie zaczyna się bezpośrednio pod poprzednim, jeżeli mieści się jego nagłówek, treść i wynik. Oddziel bloki odstępem lub cienką linią. Nie wymuszaj nowej strony przy każdym głosowaniu i nie łącz gotowych PDF-ów indywidualnych.
- Krótki blok przenieś w całości na następną stronę, jeśli nie mieści się w pozostałym miejscu. Długi wykaz dziel między wierszami. Na stronie kontynuacji powtórz numer głosowania, nazwę organu i kategorię, której dotyczy dalsza część. Nie pozostawiaj samotnej etykiety bez nazwisk.
- Na końcu umożliw dołączenie zestawienia udziału w głosowaniach jawnych. Dla każdej osoby pokaż, w ilu głosowaniach oddała głos i w ilu była uprawniona do głosowania w wybranym zakresie. Oddanie głosu wstrzymującego się oznacza udział. Uwzględnij wyłączenia i zmiany składu. Przy odrębnych rozstrzygnięciach komisji przygotuj osobne zestawienia.

### 16.5. Dane i ustawienia raportu zbiorczego

- Metryka głosowania obejmuje organ, operatora, czas otwarcia i zamknięcia, jawność, typ karty, większość, podstawę obliczenia, próg, skład, obecność, wyłączenia i wynik. W raporcie zbiorczym pokaż dane odpowiednie dla jego odbiorcy i zgodne z zakresem dostępu.
- Pokaż powiązania z projektem i opinią oraz informacje o korekcie dostępne w istniejącym mechanizmie. Dla tajnych zachowaj wyłącznie dopuszczalny zakres informacji.
- **Konfigurowanie raportu zbiorczego przed pobraniem.** Przed eksportem pozwól wskazać wszystkie lub wybrane głosowania, organ i część posiedzenia oraz wybrać kolejność według porządku obrad lub faktycznego przebiegu. Wybrane ustawienia określają zawartość pobieranego raportu.
- Domyślnie generuj pełny raport w kolejności przebiegu głosowań, z wykazami imiennymi głosowań jawnych. Udostępnij wariant skrócony oraz wybór, czy dołączyć końcowe zestawienie udziału. Ustawienia raportu zbiorczego nie wpływają na raporty indywidualne.
- Zachowaj spójne liczby i rozstrzygnięcia między panelem, PDF, CSV, protokołem, prezentacją i widokiem publicznym.

## 17. Nowy generator protokołu z posiedzenia i załączniki

### 17.1. Przebieg obrad

- Generuj projekt na podstawie zapisanych zdarzeń, obecności, punktów, dyskusji i głosowań.
- Umożliw redakcję opisów dyskusji i ustaleń przy punktach, z zachowaniem wiarygodnych danych o głosowaniach.
- Obsłuż dyskusje łączne, posiedzenia wieloterminowe, głosowania komisji i zdarzenia poza porządkiem.
- Umożliw oznaczenie wersji zatwierdzonej i dołączenie podpisanego pliku. Jeżeli protokół przyjęto w głosowaniu, pozwól powiązać go z wynikiem tego głosowania.
- Eksportuj protokół do DOCX i PDF. Umożliw wygenerowanie protokołu także dla posiedzenia bez głosowań.

### 17.2. Automatyczny spis i numerowanie załączników

- W edytorze protokołu udostępnij listę załączników do całego posiedzenia i do wskazanych punktów. Pozwól wybrać istniejące materiały, dodać własny plik lub dołączyć dokument wygenerowany w iOBRADY, np. listę obecności, raport zbiorczy, opinię komisji lub podjętą uchwałę.
- Każdy załącznik ma trwały identyfikator, tytuł do spisu, wskazaną wersję pliku oraz miejsce w kolejności. Zaproponuj tytuł na podstawie dokumentu i pozwól go poprawić. Jeden załącznik można przywołać w kilku punktach bez powielania pozycji.
- System automatycznie nadaje kolejne numery od 1 w obrębie całego protokołu według kolejności na liście. Operacje dodawania, usuwania i przenoszenia w projekcie od razu aktualizują numery, spis, oznaczenia załączników oraz wszystkie odwołania w treści. Po usunięciu przywołanego pliku wskaż odwołania wymagające poprawy. Nie kieruj ich do innego dokumentu, który przejął ten sam numer.
- W treści wstawiaj odwołanie w postaci „załącznik nr 2 do protokołu”. Na końcu automatycznie utwórz „Spis załączników” z numerem i tytułem każdej pozycji. Przy braku załączników pomiń pusty spis. W scalonym PDF dodaj numer strony początkowej i aktywny odsyłacz do załącznika.
- Przykładowy spis może obejmować pozycje „1. Lista obecności”, „2. Raport z głosowań” i „3. Opinia Komisji Budżetu”. Siedem głosowań zawartych w raporcie zbiorczym nadal stanowi jeden załącznik.

### 17.3. Eksport i zatwierdzenie

- Udostępnij sam protokół ze spisem, kompletny PDF z załącznikami nadającymi się do scalenia oraz paczkę z protokołem i oryginałami plików w kolejności spisu. W paczce poprzedź nazwy plików numerami załączników. Oznaczenia w DOCX, PDF i paczce muszą być zgodne.
- Przy scalaniu oznacz każdy załącznik jego numerem i tytułem na karcie oddzielającej lub w bezpiecznym miejscu na kopii do wydruku. Zachowaj nienaruszone oryginały, w szczególności pliki podpisane elektronicznie. Jeśli pliku nie można scalić, wskaż w spisie, że jest dostarczany osobno, i dołącz oryginał do paczki.
- Przed zatwierdzeniem sprawdź kompletność plików, odwołania i zgodność zakresu dostępu. Spis i eksport dla odbiorcy nie mogą ujawniać chronionych tytułów ani zawartości załączników. Waliduj typ, rozmiar i zawartość plików, a konwersję wykonuj w izolacji.
- Przy zatwierdzeniu utrwal wersję protokołu, kolejność, numery, tytuły i dokładne wersje załączników. Późniejsze zmiany w materiałach źródłowych nie modyfikują zatwierdzonego zestawu. Ponowny eksport tej wersji zachowuje numerację i odwołania.

## 18. Ekran sali, plansze, plan miejsc i transmisja

### 18.1. Ekrany i plansze

- Dodaj stałe adresy ekranu i nakładki przypisane do sali lub kanału transmisji. Operator wskazuje posiedzenie prezentowane pod danym adresem. Zachowaj linki do konkretnych posiedzeń.
- Równoległe posiedzenia nie mogą przełączać sobie ekranów. Stałe adresy powinny zachować właściwą kontrolę dostępu i możliwość unieważnienia tokenu.
- Umożliw wcześniejsze wgranie obrazu jako planszy i nadanie jej nazwy. Wgranie nie powoduje automatycznego wyświetlenia.
- Operator wybiera przygotowaną planszę i wyświetla ją na żądanie na ekranie sali. Może ją ukryć i wrócić do poprzedniego widoku.
- Zakres nie obejmuje sterowanego przez operatora prezentowania załączników, przewijania dokumentów PDF ani synchronizacji ich stron i powiększenia.
- Zachowaj plansze, przerwę z odliczaniem i przekroczeniem czasu, dynamiczną nazwę posiedzenia oraz ustawienia widoczności wyników jawnych.
- Obsłuż prezentację dyskusji łącznej i wskazanie wszystkich aktualnie głosujących komisji oraz ich odrębnych stanów i wyników. Treści komunikacji do prowadzącego są całkowicie wyłączone z tych widoków.

### 18.2. Plan sali podczas głosowania

- Dodaj globalne ustawienie instancji „Pokazuj plan sali podczas głosowania”. Po jego włączeniu operator może użyć planu na ekranie prezentacyjnym sali podczas głosowania i prezentacji wyniku. Po wyłączeniu pozostaw dotychczasowy ekran. Zmiana widoku nie otwiera, nie zamyka i nie przelicza głosowania.
- Powiąż plan z konkretną salą i pozwól wybrać jego wariant dla posiedzenia. Pokaż operatorowi podgląd przed wyświetleniem. Jeżeli brakuje poprawnego planu, przejdź do standardowego widoku z tymi samymi ograniczeniami widoczności. Brak planu nie może blokować obrad.
- Ustawienie dotyczy ekranu sali. Nie włącza automatycznie podglądu miejsc w transmisji, nakładce OBS ani widoku publicznym. Przestrzegaj dotychczasowych zasad widoczności. Zmiana dotyczy prezentacji, bez ingerencji w uprawnienia, karty i indywidualne wydruki głosowań.

### 18.3. Projektant sali

Dodaj do systemu **Projektant sali** dostępny z ustawień sali i z przygotowania posiedzenia, w ramach dotychczasowych uprawnień. Operator otwiera pusty plan, szablon albo kopię zapisanego układu. Projektuje rozmieszczenie miejsc niezależnie od listy osób. Ten sam plan można później wykorzystać przy innym składzie.

- Pośrodku pokaż rzut sali z góry. Obok umieść narzędzia do dodawania miejsc, rzędów, łuków, sektorów i stołów oraz właściwości zaznaczenia. Dla rzędu ustaw liczbę miejsc i odstępy, dla łuku także promień i kąt. Pozwól przesuwać elementy pojedynczo i grupowo, obracać, kopiować, wyrównywać, usuwać, przyciągać do siatki oraz cofać i ponawiać operacje. Zapewnij obsługę myszą, dotykiem i klawiaturą.
- Pozwól zapisać projekt roboczy pod nazwą, utworzyć kolejny wariant i wskazać domyślny plan sali. Pokaż kolizje i przerwy w numeracji przed zatwierdzeniem. Podgląd prezentacji z przykładowymi danymi jest prywatny. Otwarcie projektanta i zapis szkicu nie zmieniają tego, co oglądają uczestnicy. Aktywne głosowanie zachowuje używaną wersję.
- Zapisuj projekty w systemie przy sali, aby były dostępne na innych stanowiskach obsługi. Umożliw przenoszenie samej geometrii i numeracji w pliku bez składu osobowego, danych głosowań i informacji o klubach.

Udostępnij poniższe szablony jako punkt wyjścia do edycji. Uwzględnij także inne układy spotykane w salach parlamentarnych, samorządowych i konferencyjnych, jeżeli istotnie różnią się rozmieszczeniem miejsc.

| Układ | Co można ustawić |
|---|---|
| Szkolny | Rzędy stanowisk lub ławek, liczba miejsc przy ławce, przejścia środkowe i boczne |
| Teatralny | Proste rzędy foteli, przesunięcie co drugiego rzędu, podział na sektory |
| Jodełka | Dwa lub więcej bloków rzędów ustawionych pod kątem do osi sali |
| Wachlarz | Rozchodzące się sektory i rzędy o zmiennej szerokości |
| Hemicykl | Koncentryczne łuki, liczba rzędów, promienie, kąt otwarcia, sektory i przejścia promieniowe |
| Podkowa | Zaokrąglona część środkowa, proste ramiona, wybór kierunku otwarcia |
| Litera U | Trzy proste boki, oddzielne długości ramion, możliwość dodania drugiego rzędu |
| Kwadrat | Miejsca na czterech równych bokach wokół stołów lub wolnego środka |
| Prostokąt | Niezależne długości boków, wybór obsadzonych stron, wspólny stół albo pusty środek |
| Przeciwległe ławy parlamentarne | Dwie strony zwrócone do siebie, niezależne rzędy i szerokość przejścia |
| Koło lub owal | Jeden albo kilka pierścieni, wspólny stół, przerwy i przejścia |
| Wyspy | Kilka stołów okrągłych lub prostokątnych, także z jednym wolnym bokiem |
| Własny | Dowolne łączenie sektorów, rzędów, łuków, pojedynczych miejsc i stołów |

- Dla każdego układu udostępnij widok ze stołami i bez nich. Pozwól dodać jeden wspólny stół, osobne ławki lub stoły sektorowe. Stoły są elementem orientacyjnym. Ich ukrycie nie przesuwa osób i nie zmienia numeracji.
- Umożliw zmianę wymiarów, rozstawu i numeracji miejsc, kierunku patrzenia, orientacji planu i położenia mównicy. Uwzględnij przejścia, przerwy, miejsca wolne oraz miejsca bez prawa głosu. Pozwól obracać i przesuwać zaznaczone elementy, wyrównywać je, cofać zmiany i zapisywać warianty planu.
- Przygotuj podgląd z przykładowymi głosami oraz kontrolę nakładania się miejsc, etykiet i stołów. Zachowaj ostatni poprawny plan do czasu zatwierdzenia zmian. Zapisz układ użyty przy danym głosowaniu, aby późniejsze przemeblowanie nie zmieniło prezentacji historycznego wyniku.

### 18.4. Automatyczne i ręczne rozmieszczanie uczestników

- **Automatycznie według grup politycznych.** Korzystaj z istniejących klubów, kół i grup parlamentarnych. Operator wybiera kolejność grup od lewej do prawej, sektory i kierunek wypełniania. Przydzielaj sąsiadujące miejsca według liczebności grup. Pozwól wyznaczyć strefę dla niezrzeszonych, miejsca funkcyjne i wyjątki. Osoby należącej do kilku grup nie umieszczaj dwukrotnie. Przy niejednoznaczności poproś operatora o wskazanie grupy używanej do rozmieszczenia.
- **Generuj sektory według liczebności grup.** W projektancie dodaj polecenie „Generuj sektory”. Pobierz przynależność uczestników z systemu, pokaż operatorowi grupy, ich liczebność i sumę miejsc. Pozwól ustalić kolejność grup, liczbę rzędów, szerokość przejść i obecność stołów. Dla każdej grupy utwórz zwarty sektor z dokładnie tyloma miejscami, ile osób do niej przypisano. Nieobecny zachowuje swoje miejsce. Nie licz przejść jako miejsc ani nie przydzielaj im numerów.
- W hemicyklu i wachlarzu rozdziel sektory promieniowymi przejściami biegnącymi przez wszystkie rzędy. Na zewnętrznych łukach umieść więcej osób, zachowując równomierne odstępy. W rzędach prostych zostaw ciągłe przejścia między blokami. Pokaż podgląd po przeliczeniu i umożliw ręczną korektę lub cofnięcie. Gdy układ wymaga innej liczby rzędów, pokaż zmianę operatorowi przed zatwierdzeniem.
- **Automatycznie bez podziału politycznego.** Umożliw rozmieszczenie według listy uczestników, alfabetycznie lub według istniejących numerów miejsc.
- **Ręcznie i w trybie mieszanym.** Pozwól wybrać osobę z listy, przeciągnąć ją na miejsce, zamienić dwie osoby, zwolnić lub zablokować miejsce i automatycznie uzupełnić pozostałe. Zapewnij równoważną obsługę bez przeciągania. Przed ponownym rozmieszczeniem pokaż podgląd zmian i zachowaj zablokowane przypisania.
- Wskaż duplikaty, brakujące miejsca i osoby nieprzypisane. Nie pomijaj ich głosów w licznikach. Przy braku poprawnego odwzorowania użyj widoku zastępczego. Nie przesadzaj osób po zmianie obecności, oddaniu głosu ani podczas głosowania. Członek i zastępca korzystają z jednego miejsca według zasad rozdziału 4.
- **Używaj grup politycznych do projektowania sektorów i przydzielania miejsc.** Na ekranie sali granice sektorów pokazują wyłącznie przerwy między miejscami. Nie dodawaj trybu prezentacji grup ani widoku z kolorami, podpisami sektorów, legendą lub liczebnością klubów. Ekran sali nie pobiera przynależności politycznej do wyświetlenia planu. Przydział miejsc nie wpływa na prawo głosu.

### 18.5. Zachowanie planu w czasie głosowania

Najpierw ustal rodzaj głosowania, jego stan i ustawienia prezentacji. Ograniczenia obowiązują również po odświeżeniu strony, przejściu na pełny ekran, zmianie komisji i po ponownym połączeniu.

| Głosowanie | Widok na ekranie sali |
|---|---|
| Jawne, bieżące wyniki widoczne | Plan i dozwolone wyniki zgodnie z ustawieniami głosowania i prezentacji |
| Jawne, bieżące wyniki ukryte, licznik włączony | Plan z niebieską kropką w miejscu osoby, która oddała głos, jeżeli wolno pokazać jej udział. Kafelki „Uprawnionych”, „Obecnych”, „Oddało głos” |
| Jawne, bieżące wyniki i licznik ukryte | Nagłówek, tytuł oraz liczniki „Uprawnionych” i „Obecnych”. Plan sali jest ukryty |
| Jawne po zamknięciu i wybraniu wyniku do prezentacji | Wynik i plan zgodnie z dozwolonym zakresem prezentacji imiennej |

- **Plan sali dotyczy wyłącznie głosowań jawnych.** W projektancie i podglądzie planu pomiń oba warianty głosowania tajnego. Głosowania tajne pozostają w dotychczasowym widoku systemu, bez planu sali i bez informacji o tym, kto oddał głos.
- **Przy wyłączonym podglądzie bieżących wyników zachowaj plan sali tylko wtedy, gdy włączony jest licznik „Oddało głos”.** Użyj danych z `SummaryRowAttendance` w kolejności „Uprawnionych” (`eligibleCount`), „Obecnych” (`presentCount`), „Oddało głos” (`resultCastCount`). Pobieraj liczby z głosowania, niezależnie od liczby narysowanych miejsc. Nie pokazuj progu ani podziału na odpowiedzi.
- **Oddanie głosu oznacz niebieską kropką** w kolorze licznika „Oddało głos” (`C.accent`, `#1B4FB7`). Po potwierdzeniu przez serwer zmień kolor istniejącego koła i zaktualizuj licznik w tym samym momencie. Wszystkie odpowiedzi mają identyczne oznaczenie i opis „Głos oddany”. Zmiana odpowiedzi nie zwiększa licznika. Gdy wolno pokazać wyłącznie postęp zbiorczy, aktualizuj tylko licznik.
- **Gdy licznik „Oddało głos” jest wyłączony, przez cały czas trwania głosowania ukrywaj plan sali.** Pozostaw nagłówek, tytuł oraz liczniki „Uprawnionych” i „Obecnych”. Nie rezerwuj miejsca na plan. Usuń z widoku również opisy miejsc dostępne dla czytników ekranu. Zachowaj wybrany układ i ustawienie widoczności planu. Po ponownym włączeniu licznika albo przejściu do prezentacji jawnego wyniku przywróć plan, jeśli był włączony i jego prezentacja jest dozwolona.
- Wykorzystaj dotychczasowe ustawienia prezentacji, w tym `showCastCount`, `showByName` oraz `showIndividualVotes`. Rozróżnij widoczność wyniku zbiorczego i prawo do pokazywania danych imiennych. Włączenie licznika nie rozszerza uprawnień do ujawniania udziału konkretnej osoby. Wyłączenie informacji o liczbie oddanych głosów ma pierwszeństwo przed podglądem, z którego można tę liczbę odtworzyć. Usuń wymuszanie licznika przy głosowaniu tajnym na ekranie sali. Po zamknięciu zachowaj istniejące zasady wyboru wyniku do prezentacji.
- Serwer przekazuje ekranowi wyłącznie dozwolone dane. Przy ukrytym postępie pomiń także liczbę głosów w odpowiedzi i aktualizacjach. Nie przesyłaj danych, które pozwalają odtworzyć ukryty wynik lub udział osoby. Po zmianie trybu natychmiast usuń poprzednie oznaczenia. Nie używaj starych danych do odtworzenia widoku po utracie połączenia.
- Gdy wolno pokazać plan, aktualizuj miejsca i liczniki po potwierdzeniu głosu przez serwer. Utrata połączenia z urządzeniem nie jest nieobecnością. Po wznowieniu połączenia odtwórz aktualny dozwolony stan bez podwójnego liczenia.
- **W jawnym głosowaniu zwykłym, standardowym, prowadzonym sekwencyjnie**, z odpowiedziami „Za”, „Przeciw”, „Wstrzymuję się”, pokazuj już w trakcie głosowania treść potwierdzonego głosu przy odpowiednim miejscu, jeśli zezwalają na to ustawienia widoczności. Rozpoznaj rodzaj karty, przebieg i jawność na podstawie rzeczywistego modelu aplikacji. Rodzaj wymaganej większości jest odrębnym parametrem. Po zamknięciu zachowaj układ i pokaż ostateczne rozstrzygnięcie.
- Przy widocznych odpowiedziach stosuj sześć rozróżnialnych stanów miejsca. **Za**, **Przeciw** i **Wstrzymało się** oznaczają głosy przyjęte przez serwer. **Głos nieoddany** oznacza osobę obecną i uprawnioną, od której nie przyjęto głosu. **Nieobecny** oznacza formalną nieobecność. **Wykluczony** oznacza wyłączenie z tego głosowania. Zachowaj zgodność z klasyfikacją systemu. Miejsce bez przypisanej osoby oraz osoba spoza głosującego organu mają osobne, neutralne oznaczenia i nie zwiększają liczby nieobecnych ani wykluczonych.
- W jawnych wyborach i głosowaniach pakietowych neutralny stan „Głos oddany” lub „Głos nieoddany” przy osobie jest dostępny wyłącznie przy dozwolonej prezentacji indywidualnego udziału i włączonym liczniku oddanych głosów. Nie przedstawiaj wyboru kandydata jako głosu „Za”.
- Przy jednoczesnych głosowaniach komisji zastosuj powyższe reguły oddzielnie dla każdego głosowania. Gdy plan jest dozwolony, zachowaj stałe miejsca. Pokaż nazwy komisji i tylko dozwolone liczniki. Jeśli jedna osoba głosuje w dwóch komisjach, przedstaw stany na osobnych planach lub na planie wybranej komisji z jednoznacznym tytułem i stałym zestawieniem pozostałych. Nie łącz dwóch odpowiedzi w jeden kolor. Zmiana oglądanej komisji nie wpływa na głosowania.

### 18.6. Nazwy wyników, oznaczenie większości i czytelność z końca sali

- **Przy widocznych wynikach pokaż cztery liczniki głosowania standardowego oraz próg, jeśli obowiązuje.** Zachowaj kolejność „Głosowało”, ewentualny kafelek większości, „Za”, „Przeciw”, „Wstrzymało się”. „Głosowało” obejmuje także osoby, które się wstrzymały. Do widoku z wynikami nie dodawaj dolnego paska statystyk ani osobnych liczników dla obecności, uprawnień, braku głosu, nieobecności czy wykluczeń.
- **Kafelek większości umieść bezpośrednio po „Głosowało”.** W widoku planu sali przenieś próg z nagłówka do drugiego kafelka. Użyj funkcji `majorityTileLabel` i kolejności z `SummaryGlosowanie` w `DisplayClient.tsx`. Wyświetl „W. bezwzględna”, „W. 2/3” albo „W. 3/5” wielkimi literami, a obok wartość `majorityThreshold`. Przy większości zwykłej lub braku progu pomiń kafelek i usuń odstęp po nim. Nie powtarzaj progu w nagłówku. Przy ukrytych wynikach w trakcie głosowania pomiń próg. Nie dodawaj rozwinięcia skrótu ani dodatkowego zdania o wymaganej liczbie głosów.
- Nazwy widocznych liczników głosów wyświetlaj w całości. Nie zastępuj ich skrótami, znakami plus i minus, ikonami ani samym kolorem. Nazwy muszą być widoczne stale, bez najechania kursorem i bez przewijania. Oznaczenie „Pkt 1, 2, 3 i 5 porz. obrad” pozostaje zgodne z rozdziałem 8.
- **Plan sali jest wariantem obecnej tablicy imiennej.** Wykorzystaj istniejący ekran prezentacji w `DisplayClient.tsx`. Zachowaj białe tło, pasek z nazwą organizacji, nazwą posiedzenia, logo i zegarem, ustawiony kolor nagłówka i krój pisma, a także wygląd liczników.
- **Wykorzystaj nagłówek z `NameBoardLayout` i powiększ tytuł w widoku planu.** W trakcie głosowania pokaż pulsującą kropkę i napis „TRWA GŁOSOWANIE”. Pod spodem umieść tytuł. Nie dopisuj numeru ani rodzaju jawności. Po zamknięciu w miejscu wskaźnika wyświetl „GŁOSOWANIE NR 12” z właściwym numerem albo „GŁOSOWANIE”, gdy numeru brak. Nie dodawaj rozstrzygnięcia do nagłówka. Przy szerokości odniesienia 1600 px ustaw tytuł 42 px o grubości 600 i interlinii 1,15. Zachowaj wyrównanie do lewej i obsługę krótkich wyrazów. Długi tytuł zawijaj, zwiększaj wysokość nagłówka i przesuwaj pozostałe elementy w dół. Dopiero przy ponad trzech wierszach stopniowo zmniejszaj pismo. Nie obcinaj tekstu ani nie nakładaj go na kafelki. Wyłącznie dla planu sali pomiń owal z progiem. Zachowaj dotychczasowy wygląd tablicy imiennej, widoku klasycznego i transmisji.
- **Dopasuj położenie liczników do proporcji ekranu i kształtu sali.** Na ekranie 16:9 pod tytułem umieść po lewej kafelki jeden pod drugim, a po prawej wyśrodkuj plan. Na liczniki przeznacz około jednej trzeciej szerokości. Wyrównaj liczby do prawej krawędzi. Na ekranie 4:3 przy szerokim układzie sali umieść kafelki nad planem. Przy pięciu kafelkach ustaw „Głosowało” i próg w pierwszym rzędzie, a trzy odpowiedzi w drugim. Przy czterech zastosuj dwa rzędy po dwa. Dla układów zbliżonych do kwadratu zachowaj kolumnę z lewej. W podglądzie pozwól wybrać „Automatycznie”, „Po lewej” lub „Nad planem”. Wybór dotyczy tylko prezentacji planu sali. Zachowaj rozmieszczenie i skalę podczas napływania głosów.
- **Rozmiar planu i średnicę kół ustawiaj osobno.** Dopasuj cały plan do wydzielonego dla niego pola z niewielkim marginesem. Wartość 100% oznacza maksymalny rozmiar mieszczący się w tym polu. Nie stosuj dodatkowego pomniejszenia po dopasowaniu. Zmiana skali przybliża lub oddala miejsca względem siebie i proporcjonalnie skaluje stoły. Zachowaj wybraną średnicę kół, o ile pozwalają na to odstępy. Nie skaluj nagłówka ani liczników. Pomiń prezydium, jego stół i podpis we wszystkich układach. Nie rezerwuj dla nich miejsca.
- **Wszystkie miejsca oznacz niewielkimi kołami tej samej wielkości.** Pozwól dopasować średnicę kół w podglądzie przed prezentacją bez zmiany rozstawu miejsc. Stan miejsca rozróżniaj wyłącznie kolorem. Zachowaj rozmiar i położenie koła przez całe głosowanie. Bez dodatkowych symboli, kreskowania, przerywanych obwódek ani zmiany kształtu. Domyślnie ukryj numery miejsc. Po ich włączeniu wyświetlaj je jednakowo dla wszystkich stanów.
- Użyj kolorów obecnej prezentacji. Liczby w kafelkach „Uprawnionych” i „Obecnych” mają odpowiednio kolor głównego tekstu i zielony. Liczby w kafelkach „Głosowało” i „Oddało głos” oraz neutralne potwierdzenie oddania głosu mają kolor niebieski (`C.accent`), „Za” zielony (`C.yes`), „Przeciw” czerwony (`C.no`), a „Wstrzymało się” złoty (`C.abstain`). Zastosuj te same barwy dla odpowiednich głosów na planie i liczb w podsumowaniu. Dla pozostałych stanów użyj trzech odcieni szarości od jasnego do ciemnego w kolejności „Głos nieoddany”, „Nieobecny”, „Wykluczony”. Te trzy stany oznaczaj bezpośrednio na planie, bez dodatkowej legendy na ekranie sali. Każde miejsce ma też tekstowy opis dostępny dla czytników ekranu, zgodny z zasadami jawności.
- Planuj dla projekcji 16:9 oraz 4:3. Przy licznych składach w pierwszej kolejności ogranicz detale stołów, nazwiska i numery na planie, zachowując położenie wszystkich miejsc, pełne nazwy liczników, dotychczasowe oznaczenie większości i duże liczniki. Zapewnij podgląd w docelowej rozdzielczości oraz możliwość sprawdzenia z ostatniego rzędu rzeczywistej sali.

Przydatne materiały do projektowania układów to [opracowanie XML o salach parlamentarnych](https://www.x-m-l.org/works/parliament-book) oraz [katalog ustawień sal Cornell University](https://scheduling.cornell.edu/event-scheduling/room-setup-diagrams-and-reference-information).

## 19. Kalendarz, zawiadomienia i powiadomienia

- **Subskrypcja kalendarza.** Udostępnij trzy zakresy subskrypcji: cały kalendarz posiedzeń, kalendarz wybranego organu oraz kalendarz posiedzeń właściwych dla konkretnego użytkownika.
- Subskrypcja aktualizuje terminy, miejsca, kontynuacje i odwołania bez ponownego ręcznego importu i bez tworzenia duplikatów. Zakres całego kalendarza obejmuje wyłącznie wydarzenia dostępne danemu odbiorcy; subskrypcja użytkownika zachowuje jego uprawnienia.
- Nie dodawaj funkcji jednorazowego pobierania ani importowania plików ICS; użytkownik wybiera zakres i subskrybuje kalendarz.
- Obsłuż osobne terminy kontynuacji posiedzenia, zmianę miejsca i odwołanie.
- Wysyłaj zawiadomienia o posiedzeniach oraz powiadomienia o odpowiedziach na interpelacje i komunikatach w Informatorze.
- Umożliw wybór dostępnych kanałów, preferencji i zbiorczych powiadomień ograniczających liczbę wiadomości.
- Udostępnij grupy stałych odbiorców zawiadomień niezależne od składu organu; kontakt nie musi mieć konta.
- Zachowaj szablony tekstów, wersje imienne, logo, papier firmowy, prawdziwą stopkę, edytowalną kopię porządku i eksport DOCX/PDF.
- Przy wysyłce rozróżniaj wygenerowanie dokumentu, wysłanie, błąd wysyłki i ewidencję otwarcia. Nie opisuj samego otwarcia jako dowodu zapoznania się.

## 20. Współpraca operatorów i bezpieczeństwo kont

- Zachowaj istniejące role i zakres dostępu do posiedzeń, materiałów i czynności. Zasady logowania kont tymczasowych z rozdziału 24A obowiązują wyłącznie w osobnej instancji wydarzeniowej.
- Zachowaj ograniczone konta odpowiadających na interpelacje i indywidualne prawo składania interpelacji.
- Pokaż, że inna osoba edytuje ten sam element. Wykrywaj konflikt przy zapisie, zamiast cicho nadpisywać zmiany.
- Aktualizacje na żywo powinny zachowywać wpisywany tekst, pozycję dokumentu i stan formularza. Dodanie materiału nie może przestawiać widoku prowadzącego.
- Dodaj 2FA dla administratorów i operatorów, możliwość wymuszenia przez administratora oraz bezpieczne odzyskiwanie dostępu.

## 21. Próba posiedzenia, diagnostyka i utrzymanie

- Umożliw próbę na kopii posiedzenia bez wpływu na oficjalną numerację, obecność i raporty.
- Próba obejmuje urządzenia uczestników, kartę głosowania, ekran sali, transmisję, materiały i dźwięk.
- Panel gotowości pokazuje niekompletne konfiguracje głosowań, niezgodności grup, problemy połączenia i brakujące materiały.
- Uczestnik widzi, czy głos przyjął serwer. Brak potwierdzenia nie może być przedstawiany jako skuteczne oddanie głosu; po ponownym połączeniu stan jest uzgadniany z serwerem.
- Operator widzi problemy łączności bez automatycznego utożsamiania ich z formalną nieobecnością.
- Udostępnij stan kopii zapasowych, ostatniego powodzenia i sprawdzenia odtworzenia. Uzupełnij harmonogram i przechowywanie poza serwerem w konfiguracji wdrożenia.
- Zachowaj działanie podstawowych paneli i czytelną prezentację przy niedostępności zewnętrznych zasobów, np. czcionek.

## 22. Nagrania i odnośniki do przebiegu posiedzenia

- Umożliw dołączenie nagrania lub linku do niego oraz powiązanie z posiedzeniem i jego częściami.
- Dodaj odnośniki do momentów rozpoczęcia punktów, wypowiedzi i głosowań, z możliwością korekty przesunięcia czasu względem nagrania.

## 23. Dostępność i wygoda codziennej pracy

- Sprawdź obsługę klawiaturą, kolejność fokusu, czytniki ekranu, powiększanie tekstu oraz działanie na telefonach i tabletach.
- W interfejsie i w podsumowaniu zawsze podawaj informację tekstową o głosie, obecności, błędzie lub priorytecie. Na planie sali zachowaj jednolite koła i opisy miejsc dla czytników ekranu oraz pełne nazwy liczników zgodnie z rozdziałem 18.6. Zachowaj możliwość przełączenia na istniejącą tablicę imienną w zakresie dozwolonym dla danego głosowania.
- Skróty nie działają podczas pisania w polach tekstowych ani nie powodują niezamierzonych czynności po pojawieniu się komunikatu.
- Generuj czytelne dokumenty A4, z poprawną strukturą nagłówków, tabel i list, a nie wyłącznie wizualnym formatowaniem.
- Ujednolić należy nazwy czynności, stany, sortowanie i zachowanie przycisków w panelach. Ustawienia zaawansowane pokazuj kontekstowo.

### 23.1. Weryfikacja UX/UI ekranu „Szczegóły posiedzenia” w panelu radnego

Przejdź przez posiedzenie na koncie radnego, od wejścia z listy posiedzeń po odszukanie wyniku po zakończeniu obrad. Oceń, czy na każdym etapie radny rozpoznaje, co się dzieje, czego dotyczy bieżąca czynność i jakie działania ma do dyspozycji. Zachowaj dotychczasowe uprawnienia i stylistykę aplikacji.

- **Przed posiedzeniem** sprawdź, czy od razu można ustalić nazwę organu, termin, miejsce i status posiedzenia. Oceń, jak łatwo znaleźć konkretny punkt porządku, rozpoznać przypisane do niego materiały i otworzyć właściwy załącznik.
- **W trakcie obrad** sprawdź, czy radny odróżnia aktualnie omawiany punkt od punktu, którego materiały sam przegląda. Zweryfikuj, czy po zamknięciu dokumentu wraca do tego samego miejsca w porządku i czy może szybko przejść do bieżącego punktu. Sprawdź również dyskusję łączną.
- **Obecność, dyskusja i głosowanie.** Oceń widoczność dostępnych czynności oraz czytelność potwierdzeń. Sprawdź, czy radny potrafi ustalić, czy potwierdził obecność, czy jego zgłoszenie do dyskusji jest aktywne i czy system przyjął głos. Przy wspólnym posiedzeniu sprawdź, czy przed oddaniem głosu jednoznacznie rozpoznaje właściwą komisję i przedmiot głosowania.
- **Po posiedzeniu** sprawdź, czy radny odnajduje wynik konkretnego głosowania i udostępnione dokumenty oraz odróżnia zakończone czynności od nadal dostępnych.
- **Czytelność i obsługa.** Porównaj widok na telefonie, tablecie w obu orientacjach i komputerze. Oceń hierarchię informacji, nazwy i rozmieszczenie przycisków, wielkość pól dotykowych, kontrast i czytelność po powiększeniu. Użyj długiego porządku z podpunktami, wielowierszowymi tytułami i kilkoma załącznikami przy jednym punkcie. Sprawdź, czy aktualizacja na żywo nie przerywa czytania, nie przenosi fokusu i nie powoduje przypadkowego uruchomienia czynności.

Dla każdego stwierdzonego problemu wskaż urządzenie, kroki odtworzenia, skutek dla radnego i proponowaną poprawkę. Dołącz zrzut ekranu. W pierwszej kolejności wskaż problemy grożące pomyłką przy głosowaniu lub uniemożliwiające udział w obradach. Po wprowadzeniu poprawek powtórz te same zadania i porównaj widoki przed zmianą i po niej.

## 24. Opcjonalne rozszerzenia dla organów, które ich potrzebują

### Głosowania obiegowe

- Osobny tryb z czasem otwarcia i zamknięcia, zakresem uprawnionych, materiałami oraz regułami rozstrzygnięcia.
- Przypomnienia, informacja o oddaniu głosu i raport; nie opieraj go na fizycznej obecności właściwej dla posiedzenia na żywo.
- Włączenie i konfiguracja zależą od zasad danego organu.

### Wagi głosów

- Przypisuj wagę do miejsca lub członkostwa w konkretnym organie, a nie globalnie do konta.
- Włączenie następuje świadomie dla danego głosowania. Raport rozróżnia liczbę osób i sumę wag.
- Zdefiniuj osobno podstawę kworum i podstawę większości. Wynik historyczny zachowuje wagi użyte w chwili głosowania.

## 24A. Posiedzenie jednorazowe - osobna instancja wydarzeniowa

### 24A.1. Sesja wydarzenia

- Wprowadź tryb „Posiedzenie jednorazowe” włączany globalnie dla osobnej instancji iOBRADY. W instancji standardowej pozostaje wyłączony. Tam nie udostępniaj logowania kodami wydarzeń, również przez bezpośrednie wywołanie usługi. Zmiana trybu nie może nastąpić z poziomu edycji pojedynczego posiedzenia.
- Organizator tworzy **sesję wydarzenia** z nazwą, okresem ważności, miejscem, listą uczestników i jednym lub wieloma posiedzeniami. Dla pojedynczego posiedzenia uprość tworzenie sesji do jednego formularza. Sesja wydarzenia może trwać kilka dni. Odróżnij ją od technicznej sesji logowania użytkownika i od części jednego posiedzenia z rozdziału 5.
- Przykładowo uczestnik symulatora parlamentu otrzymuje jedno konto na czas wydarzenia. W jego planie są spotkanie własnej grupy parlamentarnej, obrady komisji i posiedzenie plenarne. Zakończenie obrad komisji pozostawia dostęp do pozostałych przypisanych posiedzeń. Każde posiedzenie ma własny porządek, obecność, kworum, głosowania i dokumentację.
- Wykorzystaj istniejące grupy, składy i role. Pozwól przygotować uczestników i przypisania zbiorczo, np. z pliku CSV z podglądem danych, wykryciem duplikatów i wskazaniem nierozpoznanych grup. Jeden uczestnik ma jedną tożsamość w obrębie wydarzenia, nawet jeśli należy do kilku komisji i grup.
- Po zalogowaniu pokaż „Moje posiedzenia” z godziną, salą, nazwą organu i stanem obrad. Gdy dostępne jest tylko jedno posiedzenie, pozwól przejść do niego bezpośrednio. Przy równoległych obradach wyraźnie wskazuj, do którego posiedzenia i organu należy otwarta karta głosowania.
- Rejestracja na wydarzeniu, zalogowanie na urządzeniu, formalna obecność na posiedzeniu i prawo do oddania głosu są odrębnymi stanami. Samo wydanie identyfikatora nie zwiększa kworum. Dostęp do sesji nie daje dostępu do wszystkich posiedzeń, materiałów lub głosowań.

### 24A.2. Rejestracja uczestników i wydruk

- Obsługa wyszukuje osobę na liście, sprawdza jej tożsamość i przypisania, odnotowuje odbiór oraz wydaje indywidualny kod aktywacyjny. Uczestnik nie zakłada stałego konta, nie musi podawać adresu e-mail, ustawiać hasła ani przechodzić procedury jego zmiany.
- **Druk przy rejestracji.** Jednym poleceniem przygotuj pojedynczą etykietę na drukarkę etykiet. Pozwól zapisać profil wymiarów, orientacji i marginesów, obejrzeć podgląd oraz wykonać próbny wydruk z niedziałającym kodem.
- **Druk seryjny.** Przygotuj na zwykłą drukarkę arkusze A4 z etykietami lub kartami do wycięcia, dla całej sesji albo zaznaczonych osób. Obsłuż wybór układu, sortowanie według grupy lub nazwiska, rozpoczęcie od wskazanej pozycji arkusza oraz znaczniki cięcia. Zachowaj rzeczywiste wymiary, kontrast i wolne pole wokół QR.
- Wydruk zawiera nazwę sesji, adres właściwej instancji, identyfikator potrzebny do wydania, kod QR, wariant ręczny i krótką instrukcję. Oddziel poufną część logowania od widocznej strony identyfikatora noszonego na smyczy. Nie umieszczaj sekretu w publicznie widocznym kodzie identyfikacyjnym.
- Kody przygotowane hurtem pozostają nieaktywne do potwierdzenia wydania konkretnej osobie. Od tego momentu biegnie krótki czas na aktywację. Rozróżnij przygotowanie wydruku, wydanie, aktywację, wygaśnięcie i unieważnienie. Samo wygenerowanie PDF nie potwierdza odbioru.
- Przy zagubieniu, błędnym wydruku lub zmianie telefonu umożliw ponowne wydanie po sprawdzeniu osoby. Wycofaj poprzednie dane dostępu i powiązanie ze starym urządzeniem. Nie twórz drugiego uczestnika, nie kasuj obecności ani oddanych głosów.

### 24A.3. Pierwsze logowanie i zapamiętanie urządzenia

1. Uczestnik skanuje QR albo na stronie wydarzenia wpisuje indywidualny kod alfanumeryczny. Alternatywnie może podać identyfikator i jednorazowy PIN. Kod ręczny powinien być czytelny, z podziałem na grupy znaków i bez mylących się liter i cyfr.
2. Przy stanowisku rejestracji uczestnik potwierdza aktywację na swoim urządzeniu. Obsługa porównuje krótki numer wyświetlany na tym urządzeniu i w swoim panelu, a następnie zatwierdza właściwe urządzenie. Samo zdjęcie etykiety, znajomość loginu lub krótkiego PIN-u nie wystarcza do przejęcia konta. Przed potwierdzeniem nie ujawniaj materiałów ani nie udostępniaj głosowania.
3. Po zatwierdzeniu serwer aktywuje konto na wybranym urządzeniu. Wszystkie alternatywne kody z tego samego wydania tracą ważność razem. Samo otwarcie adresu QR przez aparat, podgląd linku lub skaner bezpieczeństwa nie zużywa kodu i nie tworzy zalogowanej sesji.
4. Na prywatnym urządzeniu uczestnik może wybrać **„Zapamiętaj mnie do końca wydarzenia”**. Po zamknięciu przeglądarki, przerwie lub przejściu do innego przypisanego posiedzenia nie trzeba ponownie wpisywać danych z kartki. Do bezpiecznego powrotu po wygaśnięciu sesji logowania wykorzystaj klucz dostępu WebAuthn z lokalnym potwierdzeniem użytkownika, np. odciskiem palca, twarzą lub kodem urządzenia. Pokaż datę i godzinę końca dostępu.
5. Na urządzeniu współdzielonym wyłącz trwałe zapamiętywanie. Po wylogowaniu usuń lokalne dane poprzedniego uczestnika i zablokuj powrót do treści z pamięci podręcznej przeglądarki. Jeżeli urządzenie nie obsługuje bezpiecznego powrotu, umożliw pracę w bieżącej sesji i ponowną weryfikację przez obsługę po jej wygaśnięciu. Nie zastępuj tego stałym kodem z kartki.
6. Udostępnij „Wyloguj” i „Zapomnij to urządzenie”. Druga czynność unieważnia również możliwość powrotu z tego urządzenia. Przy zmianie urządzenia poprzednia sesja traci dostęp także w otwartej karcie. Konto tymczasowe i zapamiętane logowanie wygasają najpóźniej z końcem sesji wydarzenia.

### 24A.4. Bezpieczeństwo i zakończenie sesji

- Odseparuj instancję wydarzeniową od standardowej. Użyj osobnego adresu, bazy danych, magazynu plików, kluczy, ciasteczek i konfiguracji uwierzytelniania. Żaden kod, klucz dostępu ani sesja uczestnika nie może działać między instancjami lub między wydarzeniami. Uproszczone logowanie nigdy nie otwiera panelu obsługi. Dla kont uprzywilejowanych instancji wydarzeniowej wymagaj uwierzytelniania wieloskładnikowego odpornego na phishing.
- Generuj nieprzewidywalne dane aktywacyjne przy użyciu sprawdzonych bibliotek. Dla QR stosuj losowy sekret o co najmniej 128 bitach entropii. Kod powiąż z jednym wydaniem, uczestnikiem i wydarzeniem. Stosuj krótki termin ważności i jednorazową, atomową realizację po zatwierdzeniu. Przechowuj wyłącznie dane potrzebne do bezpiecznej weryfikacji. Nie umieszczaj danych osobowych, uprawnień ani długotrwałego poświadczenia logowania w QR.
- Ogranicz liczbę prób przypadających na wydanie kodu, konto i źródło żądania. Uwzględnij wspólną sieć Wi-Fi sali. Pokaż neutralną odpowiedź przy błędzie, zapewnij możliwość wycofania kodu i wykrywaj masowe nieudane próby. Przypadkowe potwierdzenie niewłaściwego urządzenia musi być możliwe do natychmiastowego cofnięcia.
- Chroń dane podczas rejestracji i druku. Nie zapisuj kodów, PIN-ów, tokenów logowania ani treści QR w dziennikach, analityce, parametrach zapytania URL lub historii przeglądarki. Wydruki udostępniaj wyłącznie obsłudze, bez publicznych adresów i trwałych kopii w systemie. Usuń pliki tymczasowe po zakończeniu zadania. Uwzględnij ochronę arkuszy, kolejki druku i błędnych etykiet w instrukcji obsługi.
- Stosuj HTTPS, chronione ciasteczka Secure, HttpOnly i odpowiednie SameSite, ochronę przed CSRF i XSS oraz zmianę identyfikatora sesji po aktywacji. Ustal i egzekwuj po stronie serwera limit bezczynności oraz maksymalny czas sesji logowania. Nie przechowuj tokenów sesji w localStorage. Zapamiętanie urządzenia umożliwia ponowne uwierzytelnienie bez stałego hasła.
- Serwer przy każdym żądaniu sprawdza przypisanie do wydarzenia i posiedzenia oraz prawo do danej czynności. Obejmuje to pobieranie plików, raporty, aktualizacje na żywo i oddawanie głosów. Po cofnięciu dostępu zakończ także aktywne połączenia. Nie opieraj kontroli na ukrywaniu elementów interfejsu.
- Po utracie urządzenia, ponownym wydaniu kodu i wznowieniu połączenia zachowaj zasadę jednego głosu dla tego samego uprawnienia. Rejestruj wydanie, zatwierdzenie, wycofanie i zakończenie dostępu wraz z czasem i wykonawcą. Oddziel te zapisy od treści głosów tajnych. Nie pozwól odtworzyć wyboru uczestnika przez łączenie dzienników z kartami.
- Zakończenie wydarzenia ręcznie lub z upływem terminu unieważnia niewykorzystane kody, logowania, powiązania urządzeń i możliwość ponownego wejścia. Zachowaj wymaganą dokumentację, oddzielając ją od tymczasowych danych logowania. Ustal terminy usuwania danych roboczych. Ponowne otwarcie wydarzenia nie przywraca wycofanych kodów.
- Przed użyciem na rzeczywistym wydarzeniu przeprowadź niezależny przegląd bezpieczeństwa i testy w odrębnej instancji próbnej. Uwzględnij przejęcie etykiety przed wydaniem, jej skopiowanie, zgubienie telefonu, równoczesne aktywacje, granice między wydarzeniami, tajność głosowania i odwołanie dostępu. Udokumentuj ustalenia, poprawki i powtórne sprawdzenie. Nie deklaruj spełnienia standardu bez potwierdzenia właściwych wymagań.

Przy projektowaniu i odbiorze wykorzystaj [OWASP ASVS](https://asvs.owasp.org/), [zalecenia OWASP dotyczące sesji logowania](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) oraz [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) w zakresie właściwym dla przyjętych metod uwierzytelniania.

## 25. Weryfikacja wcześniejszych ustaleń przed wersją 1.0

Poniższe kwestie zauważono we wcześniejszym przeglądzie kodu. Najpierw sprawdź ich stan w aktualnej wersji; nie zakładaj, że nadal występują.

1. **Wyniki tajnych głosowań w protokole.** Generator powinien korzystać z właściwych zbiorczych wyników, bez rekonstruowania ich z kart imiennych i bez ujawniania wyborów osób.
2. **Podstawy większości i kworum.** Sprawdź wpływ wyłączeń, nieobecności, zastępstw i grup. Nie utożsamiaj automatycznie liczby uprawnionych po wyłączeniach z pełnym składem organu.
3. **Spójność raportów.** Sprawdź zgodność danych w protokole, raportach pojedynczych głosowań, zbiorczych zestawieniach i widoku publicznym.
4. **Obecność i głos.** Rozróżnij nieobecność, brak prawa głosu, wyłączenie, nieoddanie głosu, głos wstrzymujący się i głos nieważny tam, gdzie dany tryb go przewiduje.

## 26. Kolejność realizacji

| Etap | Zakres | Oczekiwany rezultat |
|---|---|---|
| 0 | Sprawdzenie istniejących funkcji i kwestii z pkt 25 oraz weryfikacja UX/UI szczegółów posiedzenia w panelu radnego zgodnie z pkt 23.1 | Stan wyjściowy, poprawne obliczenia i lista problemów w widoku radnego |
| 1 | Wspólne posiedzenia z wykorzystaniem istniejących grup, jednoczesne głosowania komisji, dyskusja łączna, komunikaty i ściąga prowadzącego | Pełna obsługa wspólnego posiedzenia komisji |
| 2 | Rejestry projektów i uchwał, opinie komisji, porządek obrad, lista obecności, raport zbiorczy w miejsce dotychczasowego „Protokołu” oraz nowy generator protokołu z załącznikami | Czytelne dokumenty z zachowaniem obecnego raportu indywidualnego |
| 3 | Szablony, operacje zbiorcze, posiedzenia wieloterminowe, profile dyskusji i przygotowanie serii głosowań | Szybsze przygotowanie i prowadzenie obrad |
| 4 | Ekrany, edytor planu sali, prezentacja głosowań na planie, plansze z obrazów, subskrypcje kalendarza, powiadomienia, współpraca operatorów, zastępstwa | Spójna praca obsługi i uczestników |
| 5 | Próby, diagnostyka, kopie zapasowe i dostępność | Gotowość do regularnej eksploatacji |
| 6 | Opcjonalne zgłaszanie projektów uchwał, pomocnicza obsługa wyborów, nagrania i odnośniki do ich fragmentów, opcjonalne głosowania obiegowe i ważone | Rozszerzenia stosowane według potrzeb organu |
| Osobna instancja | Tryb posiedzenia jednorazowego opisany w rozdziale 24A, rejestracja, wydruki, aktywacja urządzeń, próba wydarzenia i weryfikacja bezpieczeństwa | Dostęp uczestników do jednej sesji wydarzenia bez zmian w instancji standardowej |

Uprawnienia, poprawność obliczeń, tajność i podstawowa dostępność muszą być zapewniane na każdym etapie, a nie odkładane do końcowej fazy.

## 27. Scenariusze odbioru

1. W jednym posiedzeniu uczestniczą trzy komisje. Operator jedną czynnością uruchamia jednoczesne głosowania nad tym samym projektem, z osobnym kworum i wynikiem każdej komisji. Osoba należąca do dwóch komisji ma jednocześnie dostęp do obu kart i oddaje niezależny głos w każdej. Zakończenie głosowania jednej komisji nie zamyka pozostałych.
2. Jedna komisja nie ma kworum, pozostałe je mają. System przedstawia stany osobno i stosuje reguły właściwe każdemu głosowaniu.
3. Wspólne głosowanie wybranych grup liczy osobę należącą do kilku grup raz, zgodnie z jawnie wybranym wariantem.
4. Po objęciu punktów 1, 2, 3 i 5 dyskusją łączną na ekranie i w dokumentacji widnieje dokładnie „Pkt 1, 2, 3 i 5 porz. obrad”. Wspólna lista mówców zachowuje zgłoszenia, materiały pozostają dostępne, a głosowania są przypisane do właściwych punktów.
5. Operator wysyła pilny komunikat do prowadzącego podczas głosowania. Nie zasłania on karty, nie pojawia się w transmisji i wymaga odrębnego potwierdzenia.
6. Prywatną wiadomość widzą tylko nadawca i wskazani odbiorcy. Komunikat nie trafia do protokołu, raportów, widoku publicznego ani na ekran sali.
7. Członek i zastępca nie mogą oddać dwóch głosów z jednego miejsca, także przy rozłączeniu, ponownym połączeniu i równoczesnych żądaniach.
8. Posiedzenie jest kontynuowane po kilku dniach. Numeracja pozostaje ciągła, a obecność i przebieg są przypisane do właściwej części.
9. Nowa wersja projektu nie zmienia dokumentu wskazanego w historycznym głosowaniu. Opinie komisji są powiązane z odpowiednim projektem i źródłowym wynikiem.
10. Dwóch operatorów edytuje ten sam element. Konflikt jest wykryty, a zapis jednej osoby nie niszczy zmian drugiej bez informacji.
11. Tajne głosowanie ma zgodne zbiorcze wyniki we wszystkich raportach; nie pojawia się imienne przypisanie wyboru.
12. Osoba z ograniczonym dostępem nie uzyskuje materiałów ani czynności spoza uprawnień przez interfejs, bezpośredni adres lub API.
13. Próba posiedzenia nie zmienia oficjalnych danych; paczka dokumentacji obejmuje właściwe materiały, a odtworzenie kopii zostało sprawdzone w odrębnym środowisku.
14. Dwóch operatorów równocześnie rejestruje projekty lub uchwały. System nadaje unikalne numery według właściwych schematów, a ponowienie zapisu nie tworzy duplikatu. Wpis uchwały pozwala przejść do projektu i głosowania.
15. Opcjonalny formularz zgłoszeń przekazuje projekt do obsługi. Po akceptacji powstaje wpis w rejestrze projektów; zgłoszenie nie publikuje dokumentu i nie nadaje numeru uchwały.
16. Pomocnicze narzędzie wyborcze przygotowuje kolejną turę z właściwymi kandydatami i liczbą miejsc. Prowadzący sprawdza ją i uruchamia samodzielnie; zamknięcie głosowania w serii nie przełącza automatycznie na następne.
17. Wgrana wcześniej plansza nie pojawia się sama na ekranie. Operator wyświetla ją na żądanie, a po ukryciu wraca do poprzedniego widoku.
18. Subskrypcje całego kalendarza, organu i użytkownika pokazują właściwe wydarzenia i aktualizują zmianę terminu lub odwołanie bez duplikatów i bez ujawniania posiedzeń spoza dostępu odbiorcy.
19. Porównaj dostęp tych samych kont przed wdrożeniem i po nim. Zakres posiedzeń, materiałów i czynności dostępnych dla każdej roli pozostaje bez zmian. Wybór komisji nie przyznaje prawa głosu osobie, która go nie miała.
20. Konfiguracja raportu zbiorczego przed pobraniem ogranicza dokument do wybranych głosowań, organu i części posiedzenia oraz zachowuje wybraną kolejność i zakres danych imiennych.
21. Zmiana składu lub skopiowanie głosowania ujawnia niezgodności przed jego uruchomieniem. Zakończone głosowania zachowują historyczne dane.
22. Podczas obrad przypadkowe przeciągnięcie punktu nie zmienia porządku; uprawniony operator może zmienić kolejność w trybie edycji i ją zatwierdzić.
23. Wygeneruj porządek obrad, protokół, listę obecności i raport zbiorczy z tego samego posiedzenia z długimi tytułami, podpunktami, wielostronicowym wykazem nazwisk, dyskusją łączną i odmiennymi wynikami trzech komisji. Sprawdź również krótki porządek i raport zbiorczy obejmujący jedno głosowanie. W podglądzie oraz na czarno-białym wydruku A4 można łatwo odnaleźć punkt i jego wynik. Tabele mają powtarzane nagłówki, a treść nie jest obcięta.
24. Zmiana porządku obrad ani dodanie materiału nie wywołują powiadomienia. Zawiadomienia o posiedzeniu, odpowiedzi na interpelacje i komunikaty w Informatorze zachowują przewidzianą obsługę.
25. Pobierz raport indywidualny z tego samego głosowania przed zmianą i po niej. Porównaj sposób pobierania, układ, dane i podział stron z uwzględnieniem zmiennej daty wygenerowania. Zmiana ustawień raportu zbiorczego nie wpływa na raport indywidualny.
26. W miejscu poprzedniego „Protokołu” powstaje jeden raport zbiorczy. Dwa krótkie głosowania mieszczą się na jednej stronie. Długi wykaz przechodzi na następną z oznaczeniem kontynuacji. Zestawienie udziału obejmuje jedynie głosowania jawne w wybranym zakresie. Oddzielne polecenie generuje protokół z przebiegu obrad.
27. Do protokołu dodaj listę obecności, raport obejmujący siedem głosowań oraz opinię komisji. Powstają trzy pozycje spisu. Wstaw nowy załącznik na początku, przesuń opinię i sprawdź numery we wszystkich odwołaniach, spisie, PDF, DOCX i paczce. Po usunięciu przywołanego pliku system wskaże brakujące odwołanie. Zmiana pliku źródłowego po zatwierdzeniu nie narusza oryginału.
28. Sprawdź protokół bez głosowań i załączników oraz protokół z podpisanym plikiem i dokumentem, którego nie można scalić. Nie powstaje pusty spis. W drugim przypadku oryginały można pobrać z paczki, a spis wyjaśnia, które pliki dostarczono osobno.
29. Uczestnik symulatora parlamentu odbiera jedną etykietę, aktywuje konto i korzysta z posiedzenia grupy parlamentarnej, komisji oraz obrad plenarnych. Po zamknięciu przeglądarki wraca bez ponownego wpisywania kodu. Nie uzyskuje dostępu do innej komisji. Sprawdź również sesję z jednym posiedzeniem i rejestrację na wydarzeniu bez automatycznego naliczania kworum.
30. Sprawdź czytelność wydruku pojedynczego na drukarce etykiet i seryjnego na A4. Przetestuj skanowanie i wariant ręczny. Wcześniej wydrukowany, lecz niewydany kod pozostaje nieaktywny. Podgląd linku nie zużywa kodu. Z dwóch równoczesnych prób aktywacji dostęp otrzymuje wyłącznie zatwierdzone urządzenie.
31. Po wymianie telefonu poprzednie urządzenie traci dostęp, a nowy kod nie pozwala ponownie zagłosować w tej samej komisji. Po zakończeniu wydarzenia nie działają kody, zapamiętane logowania, otwarte połączenia ani bezpośrednie odnośniki do chronionych plików. Dokumentacja posiedzenia pozostaje dostępna uprawnionej obsłudze.
32. Sprawdź izolację dwóch sesji wydarzeń oraz instancji standardowej. Kod uczestnika nie otwiera panelu operatora. Na współdzielonym urządzeniu kolejna osoba nie widzi danych poprzednika. W dziennikach nie ma sekretów ani możliwości przypisania treści tajnego głosu do uczestnika.
33. Przy wyłączonym ustawieniu globalnym lub braku poprawnego planu działa dotychczasowy ekran. Po włączeniu i wyborze planu głosowanie oraz prezentacja wyniku zachowują ustawione miejsca. Włączenie planu nie zmienia nakładki OBS ani publicznego zakresu danych.
34. Sprawdź każdy układ z tabeli w pkt 18.3, ze stołami i bez nich. Rozmieść grupy w sektorach, zamień ręcznie dwie osoby, zablokuj miejsca i ponownie uruchom automat. Nie powstają duplikaty, a zmiana widoczności stołów nie przesuwa miejsc. Sprawdź także uczestników niezrzeszonych, wakat i zastępstwo.
35. W standardowym głosowaniu jawnym sprawdź wszystkie sześć stanów, w tym różnicę między wstrzymaniem się, brakiem głosu, nieobecnością i wykluczeniem. Po przyjęciu głosu zmienia się właściwe miejsce. Po rozłączeniu i powrocie stan oraz liczby zgadzają się z serwerem i raportem.
36. Sprawdź głosowanie jawne z ukrytym podglądem przy włączonym, a następnie wyłączonym liczniku. W obu wariantach widać „Uprawnionych” i „Obecnych”. Przy włączonym liczniku i dozwolonym podglądzie udziału sprawdź, czy każda odpowiedź powoduje takie samo niebieskie oznaczenie i zwiększa „Oddało głos” o jeden. Sprawdź zmianę odpowiedzi bez podwójnego zliczenia. Po wyłączeniu licznika znikają kafelek „Oddało głos” i cały plan sali. Kolejne głosy nie powodują zmian na ekranie. Po ponownym włączeniu licznika lub wybraniu jawnego wyniku sprawdź, czy plan wraca tylko wtedy, gdy był wcześniej włączony. Po odświeżeniu nie wracają ukryte informacje. Sprawdź dane przesyłane do ekranu, podpowiedzi i opisy dostępności. Sprawdź, czy podgląd planu oferuje tylko głosowanie jawne w toku i wynik głosowania jawnego. Sprawdź, czy przejście do jawnego wyniku wymaga dozwolonej publikacji.
37. Członek dwóch komisji oddaje odmienne głosy. Każdy plan i zestawienie pokazują stan właściwej komisji, również po zakończeniu głosowania tylko jednej z nich.
38. Sprawdź układ przy 17, 48, 100 i 460 miejscach, w proporcjach 16:9 i 4:3, z długim tytułem oraz każdym rodzajem większości. Porównaj plan sali z tablicą imienną w trakcie głosowania i po zamknięciu. Oznaczenia „W. BEZWZGLĘDNA”, „W. 2/3” i „W. 3/5” oraz progi muszą być identyczne w obu widokach. W planie sali próg występuje tylko raz, w drugim kafelku po „Głosowało”. Na tablicy imiennej pozostaje w owalu. Przy większości zwykłej i braku progu pomiń kafelek bez pustego miejsca. Sprawdź nagłówek w trakcie głosowania i po zamknięciu, także dla głosowania bez numeru. Dla widocznych wyników standardowego głosowania sprawdź cztery pełne nazwy liczników głosów oraz kolejność kafelków. Pod planem nie ma dodatkowego zestawienia. Sprawdź dobór położenia liczników oraz oba ustawienia ręczne. Plan i liczniki nie mogą na siebie nachodzić ani wychodzić poza ekran. Sprawdź, czy zmiana wielkości planu zmienia rozstaw miejsc, a zmiana średnicy kół zachowuje ich położenie. Po włączeniu stołów nie pojawia się stół prezydialny ani podpis „Prezydium”. Sprawdź, czy przełączenie z tablicy imiennej na plan zachowuje wygląd nagłówka, typografię i paletę prezentacji. Po oddaniu głosu koło zmienia tylko kolor. Oceń z ostatniego rzędu widoczność nazw, liczb, progów oraz odróżnialność stanów. Osobno odnotuj wynik próby na projektorze i kontroli w przeglądarce.
39. W projektancie utwórz własny plan z pustej sali i drugi na podstawie szablonu. Dodaj rząd, łuk i stół, przesuń kilka miejsc, cofnij i ponów zmianę. Sprawdź wykrywanie kolizji, zapis i ponowne otwarcie na innym stanowisku. Użyj przydziału według grup, upewniając się, że nie ma trybu prezentacji klubów. Zmiana projektu nie wpływa na bieżące głosowanie. Wygeneruj hemicykl dla czterech grup liczących 14, 10, 10 i 14 osób. Sprawdź 48 miejsc i trzy ciągłe przejścia, zmień kolejność grup oraz szerokość przejść. Zapisz układ i sprawdź, czy po ponownym otwarciu nie powstały dodatkowe miejsca. Powtórz próbę dla wachlarza i rzędów prostych.
40. Na koncie radnego otwórz „Szczegóły posiedzenia” i znajdź załącznik do podpunktu pod koniec porządku. W czasie czytania dokumentu zmień omawiany punkt z konta operatora. Po zamknięciu załącznika sprawdź, czy zachowała się pozycja na liście i czy można rozpoznać bieżący punkt. Przejdź do niego, zgłoś się do dyskusji, a po otwarciu głosowania oddaj głos i sprawdź potwierdzenie. Po zakończeniu posiedzenia odszukaj udostępniony wynik. Powtórz próbę na telefonie, tablecie i komputerze zgodnie z pkt 23.1.

## 28. Oczekiwany rezultat prac

Przekaż zestawienie zrealizowanych wymagań, pozostałych elementów i ograniczeń, opis migracji istniejących danych, krótką instrukcję nowych procesów oraz wyniki adekwatnych testów. Odróżniaj funkcję zaimplementowaną od funkcji faktycznie sprawdzonej. Nie przedstawiaj przeglądu statycznego jako testu działania.

Dołącz porównanie zmienianych wzorów na tych samych danych przykładowych, nowy protokół ze spisem i kompletem załączników, raport zbiorczy drukowany ciągiem oraz potwierdzenie zachowania raportu indywidualnego. Pokaż strony kontynuacji tabel i długich punktów.

Dla osobnej instancji przygotuj instrukcję organizatora i stanowiska rejestracji, przykładową etykietę i arkusz A4 z nieaktywnymi kodami, opis odzyskania dostępu i zakończenia wydarzenia oraz wyniki testów bezpieczeństwa. Odróżnij kontrole wykonane w aplikacji od prób wymagających fizycznych drukarek i urządzeń.

Dołącz podglądy projektanta sali oraz prezentacji podczas głosowania i po jego zakończeniu. Pokaż układ ze stołami i bez nich, jawne głosowanie z wynikami, plan bez wyników z niebieskimi kropkami i trzema licznikami, widok z ukrytym postępem i dwoma licznikami bez planu sali, hemicykl z przejściami między sektorami oraz wspólne posiedzenie komisji.

Zakres ma tworzyć spójny system obsługi organu kolegialnego: przygotowanie materiałów, wspólne obrady, odrębne rozstrzygnięcia właściwych organów, dyskretna komunikacja obsługi z prowadzącym oraz kompletna dokumentacja i publikacja.
