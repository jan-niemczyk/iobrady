/**
 * Migracje danych wykonywane PO `prisma db push` (scripts/migrate.sh). Idempotentne.
 *  - SA-07: token ekranu dla posiedzeń sprzed migracji,
 *  - SA-11: szyfrowanie hasła SMTP zapisanego jawnie + usunięcie haseł SMTP z dawnych wpisów dziennika,
 *  - rotacja klucza (`--rotate`): ponowne zaszyfrowanie kluczem głównym APP_ENCRYPTION_KEY,
 *  - dyskusja łączna: wspólna lista grupy jako osobna lista (jointLeadId),
 *  - dawne szablony składu -> grupy organizacyjne (OrgUnit, mapowanie przez legacyTemplateId).
 *  - system modułów: stan początkowy przełączników (aktualizacja zachowuje działające funkcje),
 * Nie wypisuje żadnych sekretów.
 */
import { PrismaClient } from "@prisma/client";
import { randomBytes } from "crypto";
import { encryptSecret, decryptSecret, needsReencrypt } from "../src/lib/secretBox";
import { seedFeatures } from "../src/lib/features";

const SMTP_CONTEXT = "settings.smtpPassword";
const prisma = new PrismaClient();

async function main() {
  const rotate = process.argv.includes("--rotate");

  // System modułów (docs/MODULY.md): raz, przy pierwszym uruchomieniu po aktualizacji.
  const seeded = await seedFeatures(prisma);
  if (seeded) console.log(`[migrate] Moduły: stan początkowy (${seeded === "upgrade" ? "aktualizacja - zachowane dotychczasowe funkcje" : "nowa instalacja - profil prosty"})`);

  // Etap 3/8: przekazanie głosu zastępcy (seatHandover) -> ręczny wybór reprezentanta na wierszu członka.
  const handovers = await prisma.meetingParticipant.findMany({ where: { seatHandover: true, deputyForUserId: { not: null } }, select: { id: true, meetingId: true, userId: true, deputyForUserId: true } });
  for (const h of handovers) {
    await prisma.meetingParticipant.updateMany({ where: { meetingId: h.meetingId, userId: h.deputyForUserId!, seatActiveUserId: null }, data: { seatActiveUserId: h.userId } });
    await prisma.meetingParticipant.update({ where: { id: h.id }, data: { seatHandover: false } });
  }
  if (handovers.length) console.log(`[migrate] Przekazania głosu zastępcom przeniesione do wyboru reprezentanta: ${handovers.length}`);

  // SA-07
  // Bloki głosowań (etap 6/8): dawna seria bez pozycji do przeprowadzenia, z co najmniej jednym
  // przeprowadzonym głosowaniem, jest blokiem zakończonym (a nie „przygotowanym”). Idempotentne.
  const doneBlocks = await prisma.$executeRaw`
    UPDATE "VoteSeries" s SET state = 'FINISHED',
      "startedAt" = COALESCE(s."startedAt", (SELECT min(v."openedAt") FROM "Vote" v WHERE v."seriesId" = s.id)),
      "finishedAt" = COALESCE(s."finishedAt", (SELECT max(v."closedAt") FROM "Vote" v WHERE v."seriesId" = s.id))
    WHERE s.kind = 'SERIES' AND s.state = 'PREPARED'
      AND EXISTS (SELECT 1 FROM "Vote" v WHERE v."seriesId" = s.id AND v.status = 'CLOSED')
      AND NOT EXISTS (SELECT 1 FROM "Vote" v WHERE v."seriesId" = s.id AND v.status IN ('DRAFT', 'READY', 'OPEN'))`;
  if (doneBlocks) console.log(`[migrate] Dawne serie przeprowadzone w całości oznaczone jako zakończone bloki: ${doneBlocks}`);

  const noToken = await prisma.meeting.findMany({ where: { displayToken: null }, select: { id: true } });
  for (const m of noToken) {
    await prisma.meeting.updateMany({ where: { id: m.id, displayToken: null }, data: { displayToken: randomBytes(18).toString("base64url") } });
  }
  if (noToken.length) console.log(`[migrate] Token ekranu nadany posiedzeniom: ${noToken.length}`);

  // Tablica imienna wymaga licznika oddanych głosów.
  const byName = await prisma.meeting.updateMany({ where: { displayShowCastCount: false, displayShowByName: true }, data: { displayShowByName: false } });
  if (byName.count) console.log(`[migrate] Tablica imienna wyłączona bez licznika: ${byName.count}`);
  await prisma.settings.updateMany({ where: { defaultShowCastCount: false, defaultShowByName: true }, data: { defaultShowByName: false } });

  // Dyskusja łączna (wcześniejszy zapis): pierwszy punkt grupy bez wskazania na siebie, a wspólna
  // lista na liście tego punktu. Teraz: discussionLeadId także w pierwszym punkcie, lista z jointLeadId.
  const members = await prisma.agendaItem.findMany({ where: { discussionLeadId: { not: null } }, select: { discussionLeadId: true } });
  const leads = [...new Set(members.map((m) => m.discussionLeadId as string))];
  for (const leadId of leads) {
    const lead = await prisma.agendaItem.findUnique({ where: { id: leadId }, select: { discussionLeadId: true } });
    if (!lead || lead.discussionLeadId) continue;
    await prisma.$transaction(async (tx) => {
      await tx.agendaItem.update({ where: { id: leadId }, data: { discussionLeadId: leadId } });
      const joint = await tx.speakerList.findUnique({ where: { jointLeadId: leadId } });
      if (!joint) await tx.speakerList.updateMany({ where: { agendaItemId: leadId }, data: { agendaItemId: null, jointLeadId: leadId } });
    });
    console.log(`[migrate] Dyskusja łączna: przeniesiono wspólną listę grupy ${leadId}.`);
  }

  // SA-11: hasło SMTP zaszyfrowane (także rotacja klucza)
  const s = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { smtpPassword: true } });
  if (s?.smtpPassword && (needsReencrypt(s.smtpPassword) || rotate)) {
    try {
      const plain = decryptSecret(s.smtpPassword, SMTP_CONTEXT);
      await prisma.settings.update({ where: { id: "singleton" }, data: { smtpPassword: encryptSecret(plain, SMTP_CONTEXT) } });
      console.log("[migrate] Hasło SMTP zaszyfrowane kluczem głównym.");
    } catch (e) {
      // Nie blokujemy startu aplikacji - wysyłka e-maili nie zadziała do czasu podania właściwego
      // klucza (APP_ENCRYPTION_KEYS_OLD) albo ponownego wpisania hasła SMTP w Ustawieniach.
      console.warn(`[migrate] UWAGA: nie można odszyfrować hasła SMTP: ${e instanceof Error ? e.message : e}`);
      if (rotate) process.exitCode = 1;
    }
  }

  // SA-11: dawne wpisy dziennika z jawnym hasłem SMTP w metadanych
  const scrubbed = await prisma.$executeRaw`
    UPDATE "AuditLog"
    SET metadata = jsonb_set(metadata::jsonb, '{changes,smtpPassword}', '"[usunięto]"'::jsonb)
    WHERE action = 'SETTINGS_CHANGED'
      AND metadata IS NOT NULL
      AND jsonb_typeof(metadata::jsonb -> 'changes') = 'object'
      AND (metadata::jsonb -> 'changes') ? 'smtpPassword'
      AND (metadata::jsonb -> 'changes' ->> 'smtpPassword') IS NOT NULL
      AND (metadata::jsonb -> 'changes' ->> 'smtpPassword') <> '[usunięto]'`;
  if (scrubbed) console.log(`[migrate] Usunięto hasło SMTP z wpisów dziennika: ${scrubbed}`);

  // H-02: treści głosów tajnych nie przechowujemy wcale - czyszczenie pozostałości po wersji
  // z zerowaniem tajnego głosu (także w głosowaniach otwartych w chwili aktualizacji).
  const purged = await prisma.$executeRaw`
    UPDATE "SecretBallotMarker" SET "resetPayload" = NULL WHERE "resetPayload" IS NOT NULL`;
  if (purged) console.log(`[migrate] Usunięto zapisane treści głosów tajnych: ${purged}`);

  // Goście nie głosują i nie wliczają się do kworum - także ci, którym wcześniej zaznaczono prawo głosu.
  // Dotyczy wyłącznie posiedzeń jeszcze niezakończonych (historia zakończonych posiedzeń bez zmian).
  const guests = await prisma.$executeRaw`
    UPDATE "MeetingParticipant" mp SET "hasVotingRight" = false
    FROM "Meeting" m WHERE m.id = mp."meetingId" AND mp."isInvitedGuest" = true AND mp."hasVotingRight" = true
      AND m.status NOT IN ('CLOSED', 'ARCHIVED', 'CANCELLED')`;
  if (guests) console.log(`[migrate] Goście bez prawa głosu: ${guests}`);

  // Dawne szablony składu -> grupy organizacyjne. Nazwa, opis, osoby i domyślne prawo głosu bez zmian;
  // typ neutralny (UNCLASSIFIED) do klasyfikacji przez operatora, bez dat członkostwa (brak danych).
  // Mapowanie identyfikowalne: OrgUnit.legacyTemplateId = MeetingTemplate.id. Dawnych posiedzeń nie
  // przypisujemy do grup (brak zapisanego powiązania). Szablony zostają w bazie bez zmian.
  const templates = await prisma.meetingTemplate.findMany({ include: { members: true } });
  let movedUnits = 0, movedMembers = 0;
  for (const t of templates) {
    const exists = await prisma.orgUnit.findUnique({ where: { legacyTemplateId: t.id }, select: { id: true } });
    if (exists) continue;
    await prisma.$transaction(async (tx) => {
      const unit = await tx.orgUnit.create({
        data: { name: t.name, description: t.description, kind: "UNCLASSIFIED", legacyTemplateId: t.id },
      });
      if (t.members.length) {
        await tx.orgUnitMember.createMany({
          data: t.members.map((m) => ({ orgUnitId: unit.id, userId: m.userId, defaultVotingRight: m.hasVotingRight })),
        });
      }
    });
    movedUnits++; movedMembers += t.members.length;
  }
  if (movedUnits) console.log(`[migrate] Szablony składu przeniesione do grup organizacyjnych: ${movedUnits} (osób: ${movedMembers})`);

  // Numer porządkowy pism w sprawach (dawniej kolejność wynikała z dat): pismo wnoszące pierwsze,
  // pozostałe utrwalone w kolejności dodania. Szkice bez numeru (dostaną go przy złożeniu).
  const casesToNumber = await prisma.inquiryCase.findMany({ where: { letters: { some: { seq: null, OR: [{ state: "FINAL" }, { kind: "SUBMISSION" }] } } }, select: { id: true } });
  for (const c of casesToNumber) {
    await prisma.$transaction(async (tx) => {
      const letters = await tx.inquiryLetter.findMany({ where: { caseId: c.id }, orderBy: { createdAt: "asc" }, select: { id: true, seq: true, kind: true, state: true } });
      let next = Math.max(0, ...letters.map((l) => l.seq ?? 0));
      const pending = letters.filter((l) => l.seq == null && (l.state === "FINAL" || l.kind === "SUBMISSION"))
        .sort((a, b) => (a.kind === "SUBMISSION" ? -1 : 0) - (b.kind === "SUBMISSION" ? -1 : 0));
      for (const l of pending) await tx.inquiryLetter.update({ where: { id: l.id }, data: { seq: ++next } });
    });
  }
  if (casesToNumber.length) console.log(`[migrate] Numery porządkowe pism nadane w sprawach: ${casesToNumber.length}`);

  // Rejestr czynności bez treści informacji: dawne wpisy zawierały tytuł w cudzysłowie - usuwamy go.
  const infoScrubbed = await prisma.$executeRaw`
    UPDATE "AuditLog" SET description = regexp_replace(description, '\s*„[^”]*”', '', 'g')
    WHERE action = 'INFO_POST_CHANGED' AND description LIKE '%„%'`;
  if (infoScrubbed) console.log(`[migrate] Rejestr czynności: usunięte tytuły informacji z ${infoScrubbed} wpisów`);

  // Części posiedzenia (rozdz. 5): posiedzenia otwarte przed ich wprowadzeniem mają jedną część
  // z godzin otwarcia i zamknięcia. Idempotentne - tylko posiedzenia bez żadnej części.
  const sittingsAdded = await prisma.$executeRaw`
    INSERT INTO "MeetingSitting" (id, "meetingId", seq, "plannedAt", location, "startedAt", "endedAt", "endKind", "createdAt", "updatedAt")
    SELECT 'sit_' || m.id, m.id, 1, m."scheduledAt", m.location, m."openedAt", m."closedAt",
           CASE WHEN m."closedAt" IS NOT NULL THEN 'CLOSED' END, now(), now()
    FROM "Meeting" m
    WHERE m."openedAt" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "MeetingSitting" s WHERE s."meetingId" = m.id)`;
  if (sittingsAdded) console.log(`[migrate] Części posiedzeń utworzone dla ${sittingsAdded} posiedzeń`);
}

main()
  .catch((e) => { console.error("[migrate] Błąd migracji danych:", e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
