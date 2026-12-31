/**
 * Katalog modułów i opcji globalnych iOBRADY (docs/MODULY.md). Bez zależności serwerowych -
 * importowany także przez komponenty klienta. Dostępność funkcji nie nadaje uprawnień.
 *
 *  - CORE: zawsze dostępne, bez wpisu w katalogu.
 *  - MODULE: większa grupa funkcji, przełącznik w „Ustawienia - Moduły”.
 *  - OPTION: pojedyncza funkcja, przełącznik w dziale ustawień swojej dziedziny (section).
 *  - status "planned": funkcja przewidziana, jeszcze niezaimplementowana - bez przełącznika,
 *    zawsze niedostępna (opis docelowego miejsca w docs/MODULY.md).
 *
 * upgradeDefault - stan po aktualizacji instalacji, w której funkcja już działała bez przełącznika
 * (zachowanie dostępności). Nowa instalacja: wszystko wyłączone (prosty profil).
 */
export type FeatureKind = "MODULE" | "OPTION";

export interface FeatureDef {
  key: string;
  kind: FeatureKind;
  name: string;
  /** Krótko: co się pojawia po włączeniu. */
  effect: string;
  status: "active" | "planned";
  /** Stan po aktualizacji: true, "legacy:<kolumna Settings>" albo false. */
  upgradeDefault: true | false | `legacy:${string}`;
  /** Dział ustawień opcji (karta formularza). */
  section?: "session" | "screen";
  /** Konfiguracja modułu: kotwica albo adres. */
  config?: { label: string; href: string };
  /** Funkcje wymagane do części czynności (np. wysyłka zawiadomień = notices + dispatch). */
  related?: string[];
}

export const FEATURES = [
  { key: "calendar", kind: "MODULE", name: "Kalendarz", status: "active", upgradeDefault: true,
    effect: "Zbiorcze subskrypcje kalendarza posiedzeń (iCalendar) na kontach uczestników i obsługi." },
  { key: "notices", kind: "MODULE", name: "Zawiadomienia", status: "active", upgradeDefault: true,
    effect: "Zawiadomienia o posiedzeniach, szablony dokumentów i adresaci. Druk i pobranie DOCX oraz PDF bez wysyłki.",
    config: { label: "Szablony dokumentów", href: "/notice-templates" }, related: ["dispatch"] },
  { key: "dispatch", kind: "MODULE", name: "Wysyłka", status: "active", upgradeDefault: true,
    effect: "Wiadomości e-mail do uczestników, powiadomienia e-mail i wysyłanie zawiadomień. Logowanie i komunikaty w trakcie obrad działają bez modułu.",
    config: { label: "Poczta", href: "/settings#mail" } },
  { key: "info", kind: "MODULE", name: "Informator", status: "active", upgradeDefault: true,
    effect: "Informacje i materiały stałe, odbiorcy, potwierdzenia odczytu i raporty." },
  { key: "inquiries", kind: "MODULE", name: "Interpelacje i zapytania", status: "active", upgradeDefault: "legacy:inquiriesEnabled",
    effect: "Składanie, rejestr spraw, odpowiedzi i publikacja zanonimizowanych dokumentów." },
  { key: "resolutions", kind: "MODULE", name: "Projekty uchwał i uchwały", status: "active", upgradeDefault: "legacy:resolutionsEnabled",
    effect: "Zgłaszanie projektów, rejestr projektów i rejestr uchwał z odrębną numeracją, opinie komisji." },
  { key: "portal", kind: "MODULE", name: "Portal posiedzeń", status: "planned", upgradeDefault: false,
    effect: "Zbiorcza strona posiedzeń dla mieszkańców z listą, wyszukiwarką i filtrami." },
  { key: "jointCommittees", kind: "MODULE", name: "Wspólne posiedzenia i głosowania komisji", status: "active", upgradeDefault: true,
    effect: "Kilka organów na jednym posiedzeniu, wybór komisji przy głosowaniu, równoległe głosowania komisji i wspólne rozstrzygnięcie." },
  { key: "deputies", kind: "MODULE", name: "Zastępstwa i upoważnienia", status: "active", upgradeDefault: true,
    effect: "Członek i zastępca na jednym miejscu: przekazanie głosu i zastępstwo automatyczne." },
  { key: "elections", kind: "MODULE", name: "Wybory wieloturowe", status: "active", upgradeDefault: true,
    effect: "Wybory w turach: przygotowanie kolejnej tury i dogrywki. Zwykła karta kandydatów działa bez modułu.", related: ["voteBlocks"] },
  { key: "voteBlocks", kind: "MODULE", name: "Bloki głosowań", status: "active", upgradeDefault: true,
    effect: "Serie przygotowanych głosowań otwieranych kolejno przez prowadzącego." },
  { key: "circulation", kind: "MODULE", name: "Głosowania obiegowe", status: "planned", upgradeDefault: false,
    effect: "Oddawanie głosów w określonym przedziale czasu poza obradami na żywo." },
  { key: "weightedVotes", kind: "MODULE", name: "Głosy ważone", status: "active", upgradeDefault: false,
    effect: "Waga głosu przy członkostwie w organie i uczestniku posiedzenia, głosowania ważone z osobną podstawą kworum i większości, sumy wag w wynikach i raportach.",
    related: ["splitVoting"] },

  { key: "preVoteQuestions", kind: "OPTION", name: "Pytania przed głosowaniem", status: "active", upgradeDefault: false, section: "session",
    effect: "Zapisy do pytań przed wskazanym przygotowanym głosowaniem, otwierane na żądanie." },
  { key: "jointDiscussion", kind: "OPTION", name: "Dyskusja łączna", status: "active", upgradeDefault: true, section: "session",
    effect: "Łączenie dyskusji nad kilkoma punktami porządku." },
  { key: "packageVotes", kind: "OPTION", name: "Głosowania pakietowe", status: "active", upgradeDefault: true, section: "session",
    effect: "Rodzaj głosowania z wieloma pozycjami, każda za, przeciw, wstrzymuję się." },
  { key: "polls", kind: "OPTION", name: "Ankiety i własne odpowiedzi", status: "active", upgradeDefault: true, section: "session",
    effect: "Lista odpowiedzi bez progu i rozstrzygnięcia." },
  { key: "booth", kind: "OPTION", name: "Tryb kotarkowy", status: "active", upgradeDefault: true, section: "session",
    effect: "Głosowanie tajne przy stanowisku udostępnianym kolejno przez operatora." },
  { key: "votePin", kind: "OPTION", name: "PIN głosowania", status: "active", upgradeDefault: true, section: "session",
    effect: "Kod potwierdzający oddanie głosu." },
  { key: "splitVoting", kind: "OPTION", name: "Głosowanie odmienne z każdej akcji", status: "active", upgradeDefault: false, section: "session",
    effect: "W głosowaniu ważonym uczestnik dzieli swoją wagę między za, przeciw i wstrzymuję się (art. 411³ KSH). Wymaga modułu „Głosy ważone”.",
    related: ["weightedVotes"] },
  { key: "proxyCast", kind: "OPTION", name: "Głos przez operatora w imieniu uczestnika", status: "active", upgradeDefault: true, section: "session",
    effect: "Operator oddaje głos jawny w imieniu obecnego uczestnika." },
  { key: "roomPlan", kind: "OPTION", name: "Plan sali z projektantem", status: "active", upgradeDefault: true, section: "screen",
    effect: "Projektant sal, rozmieszczanie uczestników i plan sali na ekranie.",
    config: { label: "Sale", href: "/settings/rooms" } },
] as const satisfies readonly FeatureDef[];

export type FeatureKey = (typeof FEATURES)[number]["key"];
export type FeatureMap = Record<FeatureKey, boolean>;

export const featureDef = (key: FeatureKey): FeatureDef => FEATURES.find((f) => f.key === key)!;
export const isFeatureKey = (k: string): k is FeatureKey => FEATURES.some((f) => f.key === k);
