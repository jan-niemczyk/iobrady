"use client";

import { formatRegisterNumber } from "@/lib/registerNumber";
import { useEffect, useState, useTransition } from "react";
import type React from "react";
import { CardHeader } from "./ui";
import { RepresentationBoard } from "@/components/presentation/RepresentationBoard";
import { resolveBoardLogo } from "@/lib/board";
import { PRESENTATION_FONTS, fontStack } from "@/lib/presentationFonts";
import { PRINT_FONTS } from "@/lib/printFonts";
import { ask, notify, notifyFailure, readUserError } from "@/lib/feedback";
import type { MajorityKind, MajorityBase, QuorumRule, AttendanceMode, VoteVisibility } from "@prisma/client";
import { IconCheck } from "@/components/ui/Icon";
import { ModulesPanel, OptionSwitches, useFeatureState, type FeatureState } from "@/components/operator/FeatureSwitches";

interface Settings {
  organizationName: string;
  groupsEnabled: boolean;
  defaultQuorumRule: QuorumRule;
  defaultQuorumValue: number | null;
  defaultMajorityKind: MajorityKind;
  defaultMajorityBase: MajorityBase;
  defaultAttendanceMode: AttendanceMode;
  defaultVoteVisibility: VoteVisibility;
  sessionIdleMinutes: number;
  totpRequiredOperators: boolean;
  logoutParticipantsOnMeetingClose: boolean;
  retentionAuditDays: number | null;
  retentionLoginDays: number | null;
  retentionEmailLogDays: number | null;
  presentationFont: string;
  printFont: string;
  presentationHeaderColor: string;
  /** Własny kolor planszy; null = kolor nagłówka. */
  boardColor: string | null;
  presentationLogoUrl: string | null;
  /** Białe logo na ciemne tła; null = wszędzie logo domyślne. */
  presentationLogoLightUrl: string | null;
  /** Czcionka planszy reprezentacyjnej; null = czcionka prezentacji. */
  boardFont: string | null;
  boardBackgroundUrl: string | null;
  boardLogoMode: string;
  boardLogoUrl: string | null;
  boardText: string | null;
  boardOverlayOpacity: number;
  firstVoteFinalOpen: boolean;
  voteConfirmAll: boolean;
  deputyAutoMinutes: number | null;
  firstVoteFinalSecret: boolean;
  autoCloseDelaySec: number;
  openVoteWithoutQuorum: boolean;
  defaultSpeechLimitSec: number | null;
  defaultAdVocemLimitSec: number | null;
  defaultFormalMotionLimitSec: number | null;
  autoAdHocOnFormalMotion: boolean;
  speechOvertimeSound: boolean;
  overlayFont: string;
  overlayResultsMode: string;
  overlayBoardTiming: string;
  overlayShowSpeechClock: boolean;
  defaultShowCastCount: boolean;
  roomPlanEnabled: boolean;
  defaultShowByName: boolean;
  defaultShowIndividualVotes: boolean;
  colorItemBar: string;
  colorSpeakerBar: string;
  colorVoteBar: string;
  colorSessionBar: string;
  defaultMaterialsVisibleToParticipants: boolean;
  defaultMaterialsPublic: boolean;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecure: boolean;
  smtpUser: string | null;
  /** Czy hasło SMTP jest zapisane - samo hasło nigdy nie trafia do przeglądarki (SA-11). */
  smtpPasswordSet: boolean;
  /** Nowe hasło SMTP do zapisania (puste = bez zmian). */
  smtpPassword?: string;
  /** Usuń zapisane hasło SMTP. */
  smtpPasswordClear?: boolean;
  smtpFrom: string | null;
  attendanceLateToleranceMin: number;
  attendanceEarlyToleranceMin: number;
  currentTermLabel: string | null;
  inquiriesPublicArchive: boolean;
  inquiryNumberScope: string;
  inquiryDueRules: DueRules | null;
  draftNumberPattern: string;
  draftNumberScope: string;
  resolutionNumberPattern: string;
  resolutionNumberScope: string;
}

type DueRule = { days: number | null; start: "FORWARDED" | "RECEIVED" } | null;
type DueRules = { INTERPELLATION?: DueRule; QUESTION?: DueRule };

const QUORUM_LABELS: Record<QuorumRule, string> = {
  MORE_THAN_HALF: "Więcej niż połowa składu",
  AT_LEAST_HALF: "Co najmniej połowa składu",
  PERCENTAGE: "Procent składu (PERCENTAGE)",
  COUNT: "Konkretna liczba osób (COUNT)",
  CUSTOM: "Reguła własna",
};

const SETTINGS_TABS = [["general", "Ogólne"], ["screen", "Ekran sali i transmisja"], ["session", "Obrady"], ["modules", "Moduły"], ["mail", "Poczta"], ["security", "Bezpieczeństwo"]] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number][0];

export function SettingsForm({ initial, securityExtra, features }: { initial: Settings; securityExtra?: React.ReactNode; features: FeatureState }) {
  const fctl = useFeatureState(features);
  const fon = fctl.state.features;
  // Tekst planszy: dopóki nie ustawiony - nazwa organizacji jako punkt wyjścia.
  const [s, setS] = useState({ ...initial, boardText: initial.boardText ?? initial.organizationName });
  const [pending, startTransition] = useTransition();
  const [saved, setSaved] = useState(false);
  // Karta wybrana w adresie (#ekran itd.), żeby odświeżenie strony nie wracało do pierwszej.
  const [tab, setTab] = useState<SettingsTab>("general");
  useEffect(() => {
    const h = window.location.hash.slice(1);
    if (SETTINGS_TABS.some(([k]) => k === h)) setTab(h as SettingsTab);
  }, []);
  function selectTab(k: SettingsTab) { setTab(k); history.replaceState(null, "", `#${k}`); }

  function update<K extends keyof Settings>(k: K, v: Settings[K]) {
    setS((prev) => ({ ...prev, [k]: v }));
    setSaved(false);
  }

  function save() {
    startTransition(async () => {
      const r = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(s),
      });
      if (!r.ok) { await notifyFailure(r); return; }
      // Hasło SMTP po zapisie nie wraca do formularza - tylko informacja, czy jest ustawione.
      setS((prev) => ({
        ...prev,
        smtpPasswordSet: prev.smtpPasswordClear ? false : prev.smtpPassword ? true : prev.smtpPasswordSet,
        smtpPassword: "", smtpPasswordClear: false,
      }));
      notify.success("Zmiany zapisano.");
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    });
  }

  return (
    <>
    <form onSubmit={(e) => { e.preventDefault(); save(); }} className="d-flex flex-column gap-4">
      <ul className="nav nav-tabs" role="tablist">
        {SETTINGS_TABS.map(([k, l]) => (
          <li key={k} className="nav-item" role="presentation">
            <button type="button" role="tab" aria-selected={tab === k} className={`nav-link${tab === k ? " active" : ""}`} onClick={() => selectTab(k)}>{l}</button>
          </li>
        ))}
      </ul>
      <div className={tab === "general" ? "d-flex flex-column gap-4" : "d-none"}>
      <Section title="Organizacja">
        <div className="row g-3">
          <div className="col-12">
            <label className="form-label" htmlFor="set-org">Nazwa organizacji</label>
            <input id="set-org" className="form-control" value={s.organizationName} onChange={(e) => update("organizationName", e.target.value)} />
          </div>
          <div className="col-12 col-sm-6">
            <label className="form-label" htmlFor="set-term">Oznaczenie bieżącej kadencji</label>
            <input id="set-term" className="form-control" maxLength={40} value={s.currentTermLabel ?? ""} placeholder="np. IX" onChange={(e) => update("currentTermLabel", e.target.value || null)} />
          </div>
          <div className="col-12 col-sm-6">
            <label className="form-label" htmlFor="set-printfont">Czcionka wydruków</label>
            <select id="set-printfont" className="form-select" value={s.printFont} onChange={(e) => update("printFont", e.target.value)}>
              {PRINT_FONTS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
            </select>
          </div>
          <div className="col-12">
            <Check id="set-groups" checked={s.groupsEnabled} onChange={(v) => update("groupsEnabled", v)}
              label="Włącz kluby / koła" hint="Gdy wyłączone - uczestnicy są listowani bez przynależności grupowej." />
          </div>
        </div>
      </Section>

      <Section title="Domyślne wartości dla nowych posiedzeń">
        <div className="row g-3">
          <div className="col-12 col-md-6">
            <label className="form-label" htmlFor="set-qrule">Reguła kworum</label>
            <select id="set-qrule" className="form-select" value={s.defaultQuorumRule} onChange={(e) => update("defaultQuorumRule", e.target.value as QuorumRule)}>
              {Object.entries(QUORUM_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div className="col-12 col-md-6">
            <label className="form-label" htmlFor="set-qval">Wartość (% lub liczba)</label>
            <input
              id="set-qval"
              type="number"
              className="form-control"
              value={s.defaultQuorumValue ?? ""}
              onChange={(e) => update("defaultQuorumValue", e.target.value === "" ? null : parseFloat(e.target.value))}
              placeholder="dla PERCENTAGE / COUNT"
            />
          </div>
          <div className="col-12 col-md-6">
            <label className="form-label" htmlFor="set-mkind">Domyślny typ większości</label>
            <select id="set-mkind" className="form-select" value={s.defaultMajorityKind} onChange={(e) => update("defaultMajorityKind", e.target.value as MajorityKind)}>
              <option value="SIMPLE">Zwykła</option>
              <option value="ABSOLUTE">Bezwzględna</option>
              <option value="QUALIFIED_TWO_THIRDS">Kwalifikowana 2/3</option>
              <option value="QUALIFIED_THREE_FIFTHS">Kwalifikowana 3/5</option>
            </select>
          </div>
          <div className="col-12 col-md-6">
            <label className="form-label" htmlFor="set-mbase">Domyślny mianownik</label>
            <select
              id="set-mbase"
              className="form-select"
              value={s.defaultMajorityBase}
              onChange={(e) => update("defaultMajorityBase", e.target.value as MajorityBase)}
              disabled={s.defaultMajorityKind === "SIMPLE"}
            >
              <option value="OF_VOTERS">Od głosujących</option>
              <option value="OF_PRESENT">Od obecnych</option>
              <option value="OF_FULL_BODY">Od pełnego składu</option>
            </select>
          </div>
          <div className="col-12 col-md-6">
            <label className="form-label" htmlFor="set-vis">Domyślna widoczność głosowań</label>
            <select id="set-vis" className="form-select" value={s.defaultVoteVisibility} onChange={(e) => update("defaultVoteVisibility", e.target.value as VoteVisibility)}>
              <option value="OPEN">Jawne</option>
              <option value="SECRET">Tajne</option>
            </select>
          </div>
          <div className="col-12 col-md-6">
            <label className="form-label" htmlFor="set-att">Tryb listy obecności</label>
            <select id="set-att" className="form-select" value={s.defaultAttendanceMode} onChange={(e) => update("defaultAttendanceMode", e.target.value as AttendanceMode)}>
              <option value="MANUAL">Operator ręcznie</option>
              <option value="SELF_CONFIRMATION">Samodzielne potwierdzenie</option>
            </select>
          </div>
        </div>

      </Section>

      {/* ─── PREZENTACJA ─────────────────────────────────────────── */}
      </div>
      <div className={tab === "screen" ? "d-flex flex-column gap-4" : "d-none"}>
      <Section title="Stałe adresy ekranów i plansze">
        <a className="btn btn-sm" href="/settings/screens">Zarządzaj ekranami i planszami</a>
      </Section>
      <OptionSwitches ctl={fctl} section="screen" title="Plan sali" />
      {fon.roomPlan && (
        <Section title="Sale i plany">
          <div className="d-flex flex-column gap-2">
            <Check id="set-roomplan" checked={s.roomPlanEnabled} onChange={(v) => update("roomPlanEnabled", v)}
              label="Pokazuj plan sali podczas głosowania" />
            <div><a className="btn btn-sm" href="/settings/rooms">Sale i projektant sali</a></div>
          </div>
        </Section>
      )}
      <Section title="Prezentacja (ekran sali)">
        <p className="small text-body-secondary mb-2">
          Domyślne dla nowych posiedzeń (można zmienić per posiedzenie w panelu prezentacji):
        </p>
        <div className="d-flex flex-column gap-2 mb-4">
          <Check id="set-castcount" checked={s.defaultShowCastCount} onChange={(v) => { update("defaultShowCastCount", v); if (!v) update("defaultShowByName", false); }}
            label="Pokaż licznik oddanych głosów w trakcie głosowania" />
          <Check id="set-byname" checked={s.defaultShowByName && s.defaultShowCastCount} disabled={!s.defaultShowCastCount} onChange={(v) => update("defaultShowByName", v)}
            label="Pokazuj imienne wyniki głosowań jawnych (tablica)" />
          <Check id="set-indiv" checked={s.defaultShowIndividualVotes} onChange={(v) => update("defaultShowIndividualVotes", v)}
            label="Pokazuj indywidualne stanowiska (za / przeciw / wstrzym.)" />
        </div>

        <div className="row g-3">
          <div className="col-12 col-md-6">
            <label className="form-label" htmlFor="set-pfont">Czcionka prezentacji</label>
            <select id="set-pfont" className="form-select" value={s.presentationFont} onChange={(e) => update("presentationFont", e.target.value)}>
              {PRESENTATION_FONTS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
            </select>
          </div>
          <div className="col-12 col-md-6">
            <label className="form-label" htmlFor="set-hcolor">Kolor nagłówka</label>
            <div className="d-flex align-items-center gap-2">
              <input
                type="color"
                className="form-control form-control-color flex-shrink-0"
                aria-label="Kolor nagłówka"
                value={s.presentationHeaderColor}
                onChange={(e) => update("presentationHeaderColor", e.target.value)}
              />
              <input
                id="set-hcolor"
                className="form-control" style={{ maxWidth: 130 }}
                value={s.presentationHeaderColor}
                onChange={(e) => update("presentationHeaderColor", e.target.value)}
                placeholder="#0B2A4A"
              />
              <button type="button" className="btn btn-sm" onClick={() => update("presentationHeaderColor", "#FFFFFF")}>
                Biały (bez koloru)
              </button>
            </div>
            <div className="form-text">Biały = pasek bez koloru.</div>
          </div>

          <div className="col-12">
            <label className="form-label">Logo w nagłówku <span className="fw-normal text-body-secondary">(opcjonalne)</span></label>
            <div className="d-flex align-items-center flex-wrap gap-2">
              {s.presentationLogoUrl && (
                <img src={s.presentationLogoUrl} alt="logo" className="border rounded p-1 bg-white" style={{ height: 40, width: "auto", objectFit: "contain" }} />
              )}
              <label className={`btn${pending ? " disabled" : ""}`}>
                {s.presentationLogoUrl ? "Zmień logo…" : "Wybierz plik…"}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/svg+xml,image/webp"
                  className="d-none"
                  disabled={pending}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    if (file.size > 2_000_000) { notify.error("Plik logo jest za duży (maks. 2 MB)."); return; }
                    const fd = new FormData();
                    fd.append("file", file);
                    const r = await fetch("/api/settings/logo", { method: "POST", body: fd });
                    if (!r.ok) { await notifyFailure(r); return; }
                    const { url } = await r.json();
                    update("presentationLogoUrl", url);
                  }}
                />
              </label>
              {s.presentationLogoUrl && (
                <button type="button" className="btn btn-outline-danger" onClick={async () => {
                  await fetch("/api/settings/logo", { method: "DELETE" });
                  update("presentationLogoUrl", null);
                }}>Usuń logo</button>
              )}
            </div>
            <div className="form-text">PNG/JPG/SVG/WEBP, maks. 2 MB.</div>
          </div>

          <div className="col-12">
            <label className="form-label">Logo białe (na ciemne tła) <span className="fw-normal text-body-secondary">(opcjonalne)</span></label>
            <div className="d-flex align-items-center flex-wrap gap-2">
              {s.presentationLogoLightUrl && (
                <img src={s.presentationLogoLightUrl} alt="białe logo" className="border rounded p-1" style={{ height: 40, width: "auto", objectFit: "contain", background: "#0B2A4A" }} />
              )}
              <label className={`btn${pending ? " disabled" : ""}`}>
                {s.presentationLogoLightUrl ? "Zmień białe logo…" : "Wybierz plik…"}
                <input
                  type="file"
                  accept="image/png,image/svg+xml,image/webp"
                  className="d-none"
                  disabled={pending}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    if (file.size > 2_000_000) { notify.error("Plik logo jest za duży (maks. 2 MB)."); return; }
                    const fd = new FormData();
                    fd.append("file", file);
                    const r = await fetch("/api/settings/logo?variant=light", { method: "POST", body: fd });
                    if (!r.ok) { await notifyFailure(r); return; }
                    const { url } = await r.json();
                    update("presentationLogoLightUrl", url);
                  }}
                />
              </label>
              {s.presentationLogoLightUrl && (
                <button type="button" className="btn btn-outline-danger" onClick={async () => {
                  await fetch("/api/settings/logo?variant=light", { method: "DELETE" });
                  update("presentationLogoLightUrl", null);
                }}>Usuń białe logo</button>
              )}
            </div>
            <div className="form-text">Na ciemnym tle. Bez tego pliku - logo powyżej. PNG/SVG/WEBP z przezroczystością, maks. 2 MB.</div>
          </div>
        </div>
      </Section>

      {/* ─── PLANSZA REPREZENTACYJNA ─────────────────────────────────── */}
      <BoardSection s={s} update={update} pending={pending} />

      {/* ─── TRANSMISJA (NAKŁADKA OBS) ─────────────────────────────── */}
      <Section title="Transmisja (nakładka OBS)">
        <div className="row g-3">
          <div className="col-12 col-md-6">
            <label className="form-label" htmlFor="set-ofont">Czcionka transmisji</label>
            <select id="set-ofont" className="form-select" value={s.overlayFont} onChange={(e) => update("overlayFont", e.target.value)}>
              {PRESENTATION_FONTS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
            </select>
          </div>
          <div className="col-12 col-md-6">
            <label className="form-label" htmlFor="set-ores">Wyniki głosowania na transmisji</label>
            <select id="set-ores" className="form-select" value={s.overlayResultsMode} onChange={(e) => update("overlayResultsMode", e.target.value)}>
              <option value="BARS">Poziome paski (podsuma)</option>
              <option value="BOARD">Tablica jak na prezentacji</option>
            </select>
          </div>
          <div className="col-12 col-md-6">
            <label className="form-label" htmlFor="set-otiming">Tablica na transmisji - kiedy</label>
            <select id="set-otiming" className="form-select" value={s.overlayBoardTiming} onChange={(e) => update("overlayBoardTiming", e.target.value)}>
              <option value="AFTER_CLOSE">Dopiero po zamknięciu głosowania</option>
              <option value="FROM_START">Już od rozpoczęcia głosowania</option>
            </select>
            <div className="form-text">Dotyczy trybu „Tablica jak na prezentacji".</div>
          </div>
          <div className="col-12">
            <Check id="set-oclock" checked={s.overlayShowSpeechClock} onChange={(v) => update("overlayShowSpeechClock", v)}
              label="Pokazuj licznik czasu wypowiedzi na transmisji"
              hint="Widoczny przy mówcy, gdy wystąpienie ma ustawiony limit czasu." />
          </div>
        </div>

        <h3 className="h6 mt-4 mb-2">Kolory teł pasków (prezentacja i transmisja)</h3>
        <div className="row g-3">
          {([
            ["colorSessionBar", "Nazwa posiedzenia"],
            ["colorItemBar", "Punkt porządku"],
            ["colorSpeakerBar", "Mówca"],
            ["colorVoteBar", "Głosowanie"],
          ] as const).map(([key, lbl]) => (
            <div key={key} className="col-6 col-md-3">
              <label className="form-label small mb-1" htmlFor={`set-${key}`}>{lbl}</label>
              <div className="d-flex align-items-center gap-2">
                <input type="color" className="form-control form-control-color form-control-sm flex-shrink-0" aria-label={lbl} value={s[key]} onChange={(e) => update(key, e.target.value)} />
                <input id={`set-${key}`} className="form-control form-control-sm" value={s[key]} onChange={(e) => update(key, e.target.value)} />
              </div>
            </div>
          ))}
        </div>
      </Section>

      {/* ─── ZACHOWANIE GŁOSOWAŃ ─────────────────────────────────── */}
      </div>
      <div className={tab === "session" ? "d-flex flex-column gap-4" : "d-none"}>
      <Section title="Zachowanie głosowań">
        <div className="d-flex flex-column gap-3">
          <Check id="set-firstfinal" checked={s.firstVoteFinalOpen} onChange={(v) => update("firstVoteFinalOpen", v)}
            label={<>Pierwszy głos ostateczny - głosowania <strong>jawne</strong></>}
            hint={<>Po oddaniu głosu radny nie może go już zmienić. W głosowaniach <strong>tajnych</strong> głos jest zawsze jednorazowy (wynika z anonimowości) - niezależnie od tego ustawienia.</>} />
          <Check id="set-voteconfirm" checked={s.voteConfirmAll} onChange={(v) => update("voteConfirmAll", v)}
            label="Podwójne zatwierdzenie oddania głosu dla wszystkich"
            hint="Gdy wyłączone, każda osoba może włączyć je u siebie." />
          <Check id="set-adhoc" checked={s.autoAdHocOnFormalMotion} onChange={(v) => update("autoAdHocOnFormalMotion", v)}
            label="Automatyczne głosowanie przy wniosku formalnym"
            hint={<>Rozpoczęcie wystąpienia „wniosek formalny" tworzy głosowanie ad hoc „wniosek formalny: Nazwisko Imię".</>} />
          <Check id="set-open-noquorum" checked={s.openVoteWithoutQuorum} onChange={(v) => update("openVoteWithoutQuorum", v)}
            label="Otwieranie głosowania bez kworum" />
          <div style={{ maxWidth: 320 }}>
            <label className="form-label" htmlFor="set-autoclose-delay">Opóźnienie automatycznego zamknięcia (sekundy)</label>
            <input id="set-autoclose-delay" className="form-control" type="number" min={0} max={600} value={s.autoCloseDelaySec}
              onChange={(e) => update("autoCloseDelaySec", Math.min(600, Math.max(0, Math.floor(Number(e.target.value)) || 0)))} />
          </div>
          <Check id="set-gong" checked={s.speechOvertimeSound} onChange={(v) => update("speechOvertimeSound", v)}
            label="Sygnał dźwiękowy po przekroczeniu czasu wypowiedzi"
            hint="Prezentacja odtwarza łagodny gong (trzy uderzenia, ok. 3 s), gdy mówca przekroczy limit czasu." />
        </div>
      </Section>

      <OptionSwitches ctl={fctl} section="session" title="Funkcje obrad i głosowań" />

      <Section title="Domyślne limity czasu wypowiedzi" sub="W sekundach; puste = bez limitu. Stosowane przy nowych wystąpieniach; można je zmienić na bieżąco przy każdym mówcy.">
        <div className="row g-3">
          {([
            ["defaultSpeechLimitSec", "Przemówienie"],
            ["defaultAdVocemLimitSec", "Ad vocem"],
            ["defaultFormalMotionLimitSec", "Wniosek formalny"],
          ] as const).map(([key, lbl]) => (
            <div key={key} className="col-12 col-sm-4">
              <label className="form-label" htmlFor={`set-${key}`}>{lbl}</label>
              <input
                id={`set-${key}`}
                className="form-control" type="number" min={0} placeholder="bez limitu"
                value={s[key] ?? ""}
                onChange={(e) => update(key, e.target.value === "" ? null : Number(e.target.value))}
              />
            </div>
          ))}
        </div>
      </Section>

      <Section title="Profile dyskusji">
        <a className="btn btn-sm" href="/settings/discussion-profiles">Zarządzaj profilami</a>
      </Section>

      <Section title="Materiały posiedzeń" sub="Wartości domyślne przy wgrywaniu materiału - edytowalne indywidualnie przy każdym pliku.">
        <div className="d-flex flex-column gap-2">
          <Check id="set-matp" checked={s.defaultMaterialsVisibleToParticipants} onChange={(v) => update("defaultMaterialsVisibleToParticipants", v)}
            label="Domyślnie widoczne dla radnych" />
          <Check id="set-matpub" checked={s.defaultMaterialsPublic} onChange={(v) => update("defaultMaterialsPublic", v)}
            label="Domyślnie publiczne (widok publiczny posiedzenia)" />
        </div>
      </Section>

      <Section title="Raporty obecności" sub="Tolerancja przy wyliczaniu spóźnienia (od otwarcia posiedzenia albo pierwszego ustalenia obecności) i wcześniejszego wyjścia (przed zamknięciem posiedzenia).">
        <div className="row g-3">
          <div className="col-6">
            <label className="form-label" htmlFor="set-late">Spóźnienie - tolerancja (minuty)</label>
            <input id="set-late" className="form-control" type="number" min={0} max={240} value={s.attendanceLateToleranceMin}
              onChange={(e) => update("attendanceLateToleranceMin", Math.min(240, Math.max(0, Number(e.target.value) || 0)))} />
          </div>
          <div className="col-6">
            <label className="form-label" htmlFor="set-early">Wcześniejsze wyjście - tolerancja (minuty)</label>
            <input id="set-early" className="form-control" type="number" min={0} max={240} value={s.attendanceEarlyToleranceMin}
              onChange={(e) => update("attendanceEarlyToleranceMin", Math.min(240, Math.max(0, Number(e.target.value) || 0)))} />
          </div>
        </div>
      </Section>

      </div>
      <div className={tab === "modules" ? "d-flex flex-column gap-4" : "d-none"}>
        <ModulesPanel ctl={fctl} config={{
          resolutions: <ResolutionsSection s={s} update={update} />,
          inquiries: <InquiriesSection s={s} update={update} />,
          dispatch: <button type="button" className="btn btn-sm" onClick={() => selectTab("mail")}>Poczta (SMTP)</button>,
          deputies: (
            <div style={{ maxWidth: 420 }}>
              <label className="form-label" htmlFor="set-deputy-auto">Automatyczne zastępstwo członka (minuty nieobecności lub rozłączenia)</label>
              <input id="set-deputy-auto" className="form-control" type="number" min={0} max={240} placeholder="wyłączone"
                value={s.deputyAutoMinutes ?? ""}
                onChange={(e) => update("deputyAutoMinutes", e.target.value === "" ? null : Number(e.target.value))} />
            </div>
          ),
        }} />
      </div>
      <div className={tab === "mail" ? "d-flex flex-column gap-4" : "d-none"}>
        <SmtpSection s={s} update={update} />
      </div>
      <div className={tab === "security" ? "d-flex flex-column gap-4" : "d-none"}>
        <SecuritySection s={s} update={update} />
      </div>

      <div className="card position-sticky bottom-0 z-1">
        <div className="card-body py-2 d-flex align-items-center justify-content-end gap-3">
          {saved && <span className="small text-success d-inline-flex align-items-center gap-1"><IconCheck size={14} /> Zapisano</span>}
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {pending ? "Zapisuję…" : "Zapisz ustawienia"}
          </button>
        </div>
      </div>
    </form>
    {tab === "security" && securityExtra && <div className="mt-4">{securityExtra}</div>}
    </>
  );
}

/** Sekcja formularza ustawień - karta z nagłówkiem. */
// Plansza reprezentacyjna: zdjęcie tła, logo, tekst, krycie nakładki i podgląd na żywo.
// Kolor planszy = kolor nagłówka prezentacji (bez osobnego wyboru koloru).
function BoardSection({ s, update, pending }: {
  s: Settings;
  update: <K extends keyof Settings>(k: K, v: Settings[K]) => void;
  pending: boolean;
}) {
  const [busy, setBusy] = useState<"background" | "logo" | null>(null);

  async function upload(kind: "background" | "logo", file: File) {
    const limit = kind === "background" ? 8_000_000 : 2_000_000;
    if (file.size > limit) { notify.error(kind === "background" ? "Zdjęcie jest za duże (maks. 8 MB)." : "Logo jest za duże (maks. 2 MB)."); return; }
    setBusy(kind);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch(`/api/settings/board-image?kind=${kind}`, { method: "POST", body: fd });
      if (!r.ok) { await notifyFailure(r); return; }
      const { url } = await r.json();
      update(kind === "background" ? "boardBackgroundUrl" : "boardLogoUrl", url);
      notify.success(kind === "background" ? "Zdjęcie tła zostało zapisane." : "Logo planszy zostało zapisane.");
    } catch (e) {
      await notifyFailure(e);
    } finally {
      setBusy(null);
    }
  }

  async function removeFile(kind: "background" | "logo") {
    const ok = await ask({
      title: kind === "background" ? "Usunąć zdjęcie tła?" : "Usunąć logo planszy?",
      message: kind === "background" ? "Plansza będzie miała jednolite tło w kolorze nagłówka." : "Plik wariantu logo zostanie usunięty.",
      confirmLabel: "Usuń", danger: true,
    });
    if (!ok) return;
    setBusy(kind);
    try {
      const r = await fetch(`/api/settings/board-image?kind=${kind}`, { method: "DELETE" });
      if (!r.ok) { await notifyFailure(r); return; }
      update(kind === "background" ? "boardBackgroundUrl" : "boardLogoUrl", null);
      notify.success(kind === "background" ? "Zdjęcie tła zostało usunięte." : "Logo planszy zostało usunięte.");
    } catch (e) {
      await notifyFailure(e);
    } finally {
      setBusy(null);
    }
  }

  const logo = resolveBoardLogo(s.boardLogoMode, s.presentationLogoUrl, s.boardLogoUrl, s.presentationLogoLightUrl);
  const disabled = pending || busy !== null;

  return (
    <Section title="Plansza reprezentacyjna">
      <p className="small text-body-secondary">
        Ekran pokazywany na prezentacji na żądanie (pozycja „Plansza reprezentacyjna” na liście trybów ekranu w panelu posiedzenia).
        Kolor planszy: kolor nagłówka prezentacji albo własny (poniżej). Tekst, kolor, tryb logo i krycie zapisuje przycisk „Zapisz”; pliki zapisują się od razu.
      </p>
      <div className="row g-4">
        <div className="col-12 col-lg-6 d-flex flex-column gap-3">
          <div>
            <div className="form-label">Zdjęcie tła</div>
            <div className="d-flex align-items-center flex-wrap gap-2">
              <label className={`btn${disabled ? " disabled" : ""}`}>
                {busy === "background" ? "Wgrywanie…" : s.boardBackgroundUrl ? "Wymień zdjęcie…" : "Wybierz zdjęcie…"}
                <input type="file" accept="image/jpeg,image/png,image/webp" className="d-none" disabled={disabled}
                  onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload("background", f); }} />
              </label>
              {s.boardBackgroundUrl && (
                <button type="button" className="btn btn-outline-danger" disabled={disabled} onClick={() => removeFile("background")}>Usuń zdjęcie</button>
              )}
            </div>
            <div className="form-text">JPG, PNG lub WEBP, maks. 8 MB.</div>
          </div>

          <fieldset>
            <legend className="form-label fs-6 mb-1">Logo</legend>
            {([
              ["ORG", "Logo organizacji (białe, jeśli wgrane; inaczej z nagłówka)"],
              ["CUSTOM", "Osobny wariant logo dla planszy (np. białe na przezroczystym tle)"],
              ["NONE", "Bez logo"],
            ] as const).map(([v, label]) => (
              <div className="form-check" key={v}>
                <input className="form-check-input" type="radio" name="board-logo" id={`board-logo-${v}`} checked={s.boardLogoMode === v}
                  onChange={() => update("boardLogoMode", v)} />
                <label className="form-check-label" htmlFor={`board-logo-${v}`}>{label}</label>
              </div>
            ))}
            {s.boardLogoMode === "ORG" && !s.presentationLogoUrl && (
              <div className="form-text">Organizacja nie ma jeszcze logo - plansza pokaże sam tekst.</div>
            )}
            {s.boardLogoMode === "CUSTOM" && (
              <div className="d-flex align-items-center flex-wrap gap-2 mt-2">
                <label className={`btn btn-sm${disabled ? " disabled" : ""}`}>
                  {busy === "logo" ? "Wgrywanie…" : s.boardLogoUrl ? "Wymień logo…" : "Wybierz plik logo…"}
                  <input type="file" accept="image/png,image/webp,image/svg+xml,image/jpeg" className="d-none" disabled={disabled}
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload("logo", f); }} />
                </label>
                {s.boardLogoUrl && (
                  <button type="button" className="btn btn-sm btn-outline-danger" disabled={disabled} onClick={() => removeFile("logo")}>Usuń logo</button>
                )}
                <div className="form-text w-100 mt-0">PNG/WEBP/SVG z przezroczystością lub JPG, maks. 2 MB.</div>
              </div>
            )}
          </fieldset>

          <fieldset>
            <legend className="form-label fs-6 mb-1">Kolor planszy</legend>
            <div className="form-check">
              <input className="form-check-input" type="radio" name="board-color" id="board-color-header" checked={s.boardColor == null}
                onChange={() => update("boardColor", null)} />
              <label className="form-check-label" htmlFor="board-color-header">Kolor nagłówka prezentacji</label>
            </div>
            <div className="form-check">
              <input className="form-check-input" type="radio" name="board-color" id="board-color-custom" checked={s.boardColor != null}
                onChange={() => update("boardColor", s.boardColor ?? (/^#[0-9A-Fa-f]{6}$/.test(s.presentationHeaderColor) ? s.presentationHeaderColor : "#0B2A4A"))} />
              <label className="form-check-label" htmlFor="board-color-custom">Własny kolor</label>
            </div>
            {s.boardColor != null && (
              <div className="d-flex align-items-center gap-2 mt-2">
                <input
                  type="color" className="form-control form-control-color flex-shrink-0" aria-label="Własny kolor planszy"
                  value={s.boardColor} onChange={(e) => update("boardColor", e.target.value)}
                />
                <input
                  id="board-color" className="form-control" style={{ maxWidth: 130 }} aria-label="Własny kolor planszy (#RRGGBB)"
                  value={s.boardColor} onChange={(e) => update("boardColor", e.target.value)} placeholder="#0B2A4A"
                />
              </div>
            )}
          </fieldset>

          <div>
            <label className="form-label" htmlFor="board-font">Czcionka planszy</label>
            <select id="board-font" className="form-select" value={s.boardFont ?? ""} onChange={(e) => update("boardFont", e.target.value || null)}>
              <option value="">Jak prezentacja ({s.presentationFont})</option>
              {PRESENTATION_FONTS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
            </select>
          </div>

          <div>
            <label className="form-label" htmlFor="board-text">Tekst pod logo</label>
            <textarea id="board-text" className="form-control" rows={4} maxLength={600}
              value={s.boardText ?? ""} onChange={(e) => update("boardText", e.target.value)} />
          </div>

          <div>
            <label className="form-label d-flex justify-content-between" htmlFor="board-opacity">
              <span>Intensywność nakładki koloru</span>
              <span className="mono">{s.boardOverlayOpacity}%</span>
            </label>
            <input id="board-opacity" type="range" className="form-range" min={0} max={100} step={5}
              value={s.boardOverlayOpacity} onChange={(e) => update("boardOverlayOpacity", Number(e.target.value))} />
          </div>
        </div>

        <div className="col-12 col-lg-6">
          <div className="form-label">Podgląd</div>
          <div className="border rounded overflow-hidden" style={{ aspectRatio: "16 / 9", width: "100%" }}>
            <RepresentationBoard
              color={s.boardColor ?? s.presentationHeaderColor}
              backgroundUrl={s.boardBackgroundUrl}
              logoUrl={logo}
              text={s.boardText}
              overlayOpacity={s.boardOverlayOpacity}
              fontFamily={fontStack(s.boardFont ?? s.presentationFont)}
            />
          </div>
        </div>
      </div>
    </Section>
  );
}

function Section({ title, sub, children }: { title: string; sub?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="card">
      <CardHeader title={title} />
      <div className="card-body">
        {sub && <p className="small text-body-secondary mb-3">{sub}</p>}
        {children}
      </div>
    </section>
  );
}

/** Pole wyboru z etykietą i opcjonalnym opisem pod spodem. */
function Check({ id, checked, onChange, label, hint, disabled }: {
  id: string; checked: boolean; onChange: (v: boolean) => void;
  label: React.ReactNode; hint?: React.ReactNode; disabled?: boolean;
}) {
  return (
    <div className="form-check mb-0">
      <input className="form-check-input" type="checkbox" id={id} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <label className="form-check-label" htmlFor={id}>{label}</label>
      {hint && <div className="form-text mt-0">{hint}</div>}
    </div>
  );
}

function SmtpSection({ s, update }: {
  s: Settings;
  update: <K extends keyof Settings>(k: K, v: Settings[K]) => void;
}) {
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);

  async function sendTest() {
    setTestBusy(true); setTestResult(null);
    const r = await fetch("/api/settings/test-email", { method: "POST" });
    setTestBusy(false);
    setTestResult(r.ok ? "Wysłano testowy e-mail." : await readUserError(r));
  }

  return (
    <Section title="Poczta e-mail (SMTP)" sub="Konfiguracja skrzynki używanej do wysyłki e-maili (założenie konta, reset hasła na żądanie, wiadomości dotyczące posiedzeń).">
      <div className="row g-3">
        <div className="col-12 col-sm-8">
          <label className="form-label" htmlFor="smtp-host">Host SMTP</label>
          <input id="smtp-host" className="form-control" placeholder="smtp.example.com" value={s.smtpHost ?? ""} onChange={(e) => update("smtpHost", e.target.value || null)} />
        </div>
        <div className="col-12 col-sm-4">
          <label className="form-label" htmlFor="smtp-port">Port</label>
          <input id="smtp-port" className="form-control" type="number" placeholder="587" value={s.smtpPort ?? ""} onChange={(e) => update("smtpPort", e.target.value === "" ? null : Number(e.target.value))} />
        </div>
        <div className="col-12 col-sm-6">
          <label className="form-label" htmlFor="smtp-user">Użytkownik</label>
          <input id="smtp-user" className="form-control" value={s.smtpUser ?? ""} onChange={(e) => update("smtpUser", e.target.value || null)} />
        </div>
        <div className="col-12 col-sm-6">
          <label className="form-label" htmlFor="smtp-pass">Hasło</label>
          <input
            id="smtp-pass" className="form-control" type="password" autoComplete="new-password"
            placeholder={s.smtpPasswordSet && !s.smtpPasswordClear ? "zapisane - wpisz, aby zmienić" : ""}
            value={s.smtpPassword ?? ""}
            onChange={(e) => { update("smtpPassword", e.target.value); if (e.target.value) update("smtpPasswordClear", false); }}
          />
          {s.smtpPasswordSet && (
            <div className="form-check mt-1">
              <input className="form-check-input" type="checkbox" id="smtp-pass-clear" checked={!!s.smtpPasswordClear}
                onChange={(e) => { update("smtpPasswordClear", e.target.checked); if (e.target.checked) update("smtpPassword", ""); }} />
              <label className="form-check-label small" htmlFor="smtp-pass-clear">Usuń zapisane hasło</label>
            </div>
          )}
        </div>
        <div className="col-12 col-sm-6">
          <label className="form-label" htmlFor="smtp-from">Adres nadawcy</label>
          <input id="smtp-from" className="form-control" placeholder="iobrady@twoja-domena.pl" value={s.smtpFrom ?? ""} onChange={(e) => update("smtpFrom", e.target.value || null)} />
        </div>
        <div className="col-12 col-sm-6 d-flex align-items-sm-end">
          <div className="pb-sm-2">
            <Check id="smtp-secure" checked={s.smtpSecure} onChange={(v) => update("smtpSecure", v)} label="Połączenie szyfrowane (TLS/SSL)" />
          </div>
        </div>
      </div>
      <div className="mt-3 d-flex align-items-center flex-wrap gap-2">
        <button type="button" className="btn btn-sm" disabled={testBusy || !s.smtpHost} onClick={sendTest}>
          {testBusy ? "Wysyłanie…" : "Wyślij testowy e-mail"}
        </button>
        {testResult && <span className="small text-body-secondary">{testResult}</span>}
      </div>
      <div className="form-text">
        Uwaga: przycisk testowy wysyła na podstawie aktualnie WPISANYCH powyżej wartości dopiero
        po zapisaniu formularza - zapisz ustawienia przed testem.
      </div>
    </Section>
  );
}

// Bezpieczeństwo sesji i przechowywanie dzienników.
function SecuritySection({ s, update }: {
  s: Settings;
  update: <K extends keyof Settings>(k: K, v: Settings[K]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const days = (k: "retentionAuditDays" | "retentionLoginDays" | "retentionEmailLogDays", label: string, id: string) => (
    <div className="col-12 col-sm-4">
      <label className="form-label" htmlFor={id}>{label}</label>
      <input
        id={id} className="form-control" type="number" min={30} placeholder="bez usuwania"
        value={s[k] ?? ""}
        onChange={(e) => update(k, e.target.value === "" ? null : Math.max(30, Number(e.target.value)))}
      />
    </div>
  );

  async function applyNow() {
    if (!(await ask({
      title: "Zastosować retencję teraz?",
      message: "Wpisy dzienników starsze niż zapisane okresy przechowywania zostaną trwale usunięte. Najpierw zapisz ustawienia.",
      confirmLabel: "Usuń starsze wpisy", danger: true,
    }))) return;
    setBusy(true);
    const r = await fetch("/api/settings/retention", { method: "POST" });
    setBusy(false);
    if (!r.ok) { await notifyFailure(r); return; }
    const d = await r.json();
    notify.success(`Usunięto: dziennik zdarzeń ${d.audit}, logowania ${d.login}, e-maile ${d.email}.`);
  }

  return (
    <Section title="Bezpieczeństwo sesji i dzienniki" sub="Limit bezczynności liczy wyłącznie aktywność użytkownika (klawiatura, mysz, dotyk) - odświeżanie danych i połączenie na żywo jej nie przedłużają.">
      <div className="row g-3">
        <div className="col-12 col-sm-6">
          <label className="form-label" htmlFor="sec-idle">Wylogowanie po bezczynności (minuty)</label>
          <input id="sec-idle" className="form-control" type="number" min={0} max={480}
            value={s.sessionIdleMinutes}
            onChange={(e) => update("sessionIdleMinutes", Math.min(480, Math.max(0, Number(e.target.value) || 0)))} />
          <div className="form-text">0 = wyłączone. Sesja i tak wygasa po 8 godzinach.</div>
        </div>
        <div className="col-12 col-sm-6 d-flex align-items-sm-end">
          <div className="pb-sm-2">
            <Check id="sec-logout-close" checked={s.logoutParticipantsOnMeetingClose} onChange={(v) => update("logoutParticipantsOnMeetingClose", v)}
              label="Wyloguj radnych po zamknięciu posiedzenia"
              hint="Nie dotyczy osób uczestniczących w innym trwającym posiedzeniu." />
          </div>
        </div>
        <div className="col-12">
          <Check id="sec-totp" checked={s.totpRequiredOperators} onChange={(v) => update("totpRequiredOperators", v)}
            label="Wymagaj weryfikacji dwuetapowej od operatorów" />
        </div>
        {days("retentionAuditDays", "Dziennik zdarzeń (dni)", "sec-ret-audit")}
        {days("retentionLoginDays", "Logowania i próby (dni)", "sec-ret-login")}
        {days("retentionEmailLogDays", "Wysłane e-maile (dni)", "sec-ret-email")}
      </div>
      <div className="form-text">
        Puste pole = wpisy nie są usuwane. Retencja działa raz na dobę; minimalny okres to 30 dni.
      </div>
      <div className="mt-2">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={applyNow}>
          {busy ? "Usuwanie…" : "Zastosuj retencję teraz"}
        </button>
      </div>
    </Section>
  );
}

/** Moduł projektów uchwał i uchwał: włączenie, schematy numerów i zakres numeracji. */
function ResolutionsSection({ s, update }: {
  s: Settings;
  update: <K extends keyof Settings>(k: K, v: Settings[K]) => void;
}) {
  const reg = (label: string, patKey: "draftNumberPattern" | "resolutionNumberPattern", scopeKey: "draftNumberScope" | "resolutionNumberScope", id: string) => (
    <div className="col-12 col-md-6">
      <fieldset>
        <legend className="form-label fs-6 mb-1">{label}</legend>
        <div className="input-group">
          <input id={id} className="form-control" maxLength={80} aria-label={`${label}: schemat`} value={s[patKey]} onChange={(e) => update(patKey, e.target.value)} />
          <select className="form-select" style={{ maxWidth: "11rem" }} aria-label={`${label}: zakres numeracji`} value={s[scopeKey]} onChange={(e) => update(scopeKey, e.target.value)}>
            <option value="YEAR">od 1 w roku</option>
            <option value="TERM">od 1 w kadencji</option>
            <option value="CONTINUOUS">ciągła</option>
          </select>
        </div>
        <div className="form-text">Przykład: {formatRegisterNumber(s[patKey] || "{nr}", { nr: 12, rok: new Date().getFullYear(), kadencja: s.currentTermLabel || "IX", organ: "RM", posiedzenie: patKey === "resolutionNumberPattern" ? "XII" : null })}</div>
      </fieldset>
    </div>
  );
  return (
    <div>
      <p className="small text-body-secondary mb-2">Znaczniki schematu: {"{nr}, {rok}, {kadencja}, {organ}, {posiedzenie}"} (tylko uchwały). Numeracja osobno dla każdego organu.</p>
      <div className="row g-3">
        {reg("Numer projektu", "draftNumberPattern", "draftNumberScope", "set-res-dpat")}
        {reg("Numer uchwały", "resolutionNumberPattern", "resolutionNumberScope", "set-res-rpat")}
      </div>
    </div>
  );
}

const DUE_KINDS: ["INTERPELLATION" | "QUESTION", string][] = [["INTERPELLATION", "Interpelacje"], ["QUESTION", "Zapytania"]];

/**
 * Moduł interpelacji i zapytań: włączenie, publiczne archiwum, numeracja i terminy odpowiedzi.
 * Terminy nie mają wartości domyślnej - zależą od właściwych przepisów i aktów jednostki.
 */
function InquiriesSection({ s, update }: {
  s: Settings;
  update: <K extends keyof Settings>(k: K, v: Settings[K]) => void;
}) {
  const rules: DueRules = s.inquiryDueRules ?? {};
  const setRule = (k: "INTERPELLATION" | "QUESTION", r: DueRule) => update("inquiryDueRules", { ...rules, [k]: r });
  return (
    <div>
      <div className="d-flex flex-column gap-2 mb-3">
        <Check id="set-inq-pub" checked={s.inquiriesPublicArchive} onChange={(v) => update("inquiriesPublicArchive", v)}
          label="Publiczny rejestr opublikowanych spraw" hint="Pokazuje wyłącznie sprawy i pisma oznaczone przez operatora do publikacji, w wersji publicznej." />
      </div>
      <div className="row g-3">
        <div className="col-12 col-sm-6">
          <label className="form-label" htmlFor="set-inq-scope">Numeracja spraw</label>
          <select id="set-inq-scope" className="form-select" value={s.inquiryNumberScope} onChange={(e) => update("inquiryNumberScope", e.target.value)}>
            <option value="YEAR">Od 1 w każdym roku (np. 12/2026)</option>
            <option value="TERM">Od 1 w kadencji (np. 12/IX)</option>
          </select>
        </div>
        {DUE_KINDS.map(([k, label]) => {
          const r = rules[k] ?? null;
          return (
            <div key={k} className="col-12 col-sm-6">
              <fieldset>
                <legend className="form-label fs-6 mb-1">Termin odpowiedzi - {label.toLowerCase()}</legend>
                <div className="input-group">
                  <input className="form-control" type="number" min={1} max={365} aria-label={`${label}: liczba dni`} placeholder="brak reguły" value={r?.days ?? ""}
                    onChange={(e) => setRule(k, e.target.value === "" ? null : { days: Math.min(365, Math.max(1, Number(e.target.value))), start: r?.start ?? "FORWARDED" })} />
                  <span className="input-group-text">dni od</span>
                  <select className="form-select" aria-label={`${label}: zdarzenie początkowe`} disabled={!r} value={r?.start ?? "FORWARDED"} onChange={(e) => r && setRule(k, { ...r, start: e.target.value as "FORWARDED" | "RECEIVED" })}>
                    <option value="FORWARDED">przekazania adresatowi</option>
                    <option value="RECEIVED">wpływu / złożenia</option>
                  </select>
                </div>
              </fieldset>
            </div>
          );
        })}
      </div>
    </div>
  );
}
