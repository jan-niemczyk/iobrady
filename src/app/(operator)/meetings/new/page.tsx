import { newDisplayToken } from "@/lib/displayAccess";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth";
import { newMeetingId } from "@/lib/ids";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { PageContainer, PageHeader } from "@/components/operator/ui";
import { applyOrgUnitsToMeeting } from "@/lib/orgUnits";
import { applyBlueprint, applySettings, blueprintOf, cleanBlueprint, cleanSettings, copySources, type CopyParts } from "@/lib/meetingCopy";
import { NewMeetingSource } from "@/components/operator/NewMeetingSource";

export const dynamic = "force-dynamic";

async function createMeeting(formData: FormData) {
  "use server";
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") redirect("/login");

  const number = String(formData.get("number") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  const meetingType = String(formData.get("meetingType") ?? "").trim() || null;
  const scheduledAt = new Date(String(formData.get("scheduledAt")));
  const attendanceMode = (String(formData.get("attendanceMode")) === "SELF_CONFIRMATION" ? "SELF_CONFIRMATION" : "MANUAL") as "MANUAL" | "SELF_CONFIRMATION";
  const description = String(formData.get("description") ?? "").trim() || null;
  const location = String(formData.get("location") ?? "").trim().slice(0, 300) || null;
  let orgUnitIds = formData.getAll("orgUnitIds").map(String).filter(Boolean).slice(0, 50);
  // Źródło przebiegu: szablon ("t:id") albo posiedzenie ("m:id"); obecność, głosy i czasy nie są przenoszone.
  const source = String(formData.get("source") ?? "");
  const parts: CopyParts = {
    content: formData.get("copyContent") === "on", materials: formData.get("copyMaterials") === "on",
    settings: formData.get("copySettings") === "on", votes: formData.get("copyVotes") === "on",
  };
  const template = source.startsWith("t:") ? await prisma.proceedingTemplate.findUnique({ where: { id: source.slice(2) } }) : null;
  const sourceMeeting = source.startsWith("m:") ? await prisma.meeting.findUnique({ where: { id: source.slice(2) }, include: { orgUnits: { select: { orgUnitId: true } } } }) : null;
  if (!orgUnitIds.length) orgUnitIds = template?.orgUnitIds ?? sourceMeeting?.orgUnits.map((u) => u.orgUnitId) ?? [];

  if (!number || !name || isNaN(scheduledAt.getTime())) {
    throw new Error("Niepełne dane");
  }

  // Domyślne ustawienia z ustawień globalnych przenoszone na nowe posiedzenie (m.in. reguła kworum).
  const settings = await prisma.settings.findUnique({ where: { id: "singleton" } });

  const m = await prisma.meeting.create({
    data: {
      id: newMeetingId(),
      displayToken: newDisplayToken(),
      number, name, description, scheduledAt, attendanceMode, status: "PREPARED", sourceTemplateId: template?.id ?? null,
      location: location ?? template?.location ?? sourceMeeting?.location ?? null,
      meetingType: meetingType ?? template?.meetingType ?? sourceMeeting?.meetingType ?? null,
      quorumRule: settings?.defaultQuorumRule ?? undefined,
      quorumValue: settings?.defaultQuorumValue ?? undefined,
      // Domyślne dla prezentacji głosowań z ustawień globalnych (operator może zmienić per posiedzenie).
      displayShowCastCount: settings?.defaultShowCastCount ?? true,
      // Tablica imienna tylko przy włączonym liczniku oddanych głosów.
      displayShowByName: (settings?.defaultShowByName ?? true) && (settings?.defaultShowCastCount ?? true),
      displayShowIndividualVotes: settings?.defaultShowIndividualVotes ?? true,
    },
  });

  await audit({ action: "MEETING_CREATED", description: `Utworzono posiedzenie ${number} - ${name}`, meetingId: m.id, userId: session.user.id });

  // Grupy organizacyjne: powiązanie i wczytanie składu (członkostwa obejmujące termin posiedzenia).
  // Skład operator może zmienić w panelu posiedzenia.
  if (orgUnitIds.length) {
    await prisma.$transaction(async (tx) => {
      const r = await applyOrgUnitsToMeeting(tx, m.id, orgUnitIds, scheduledAt);
      await audit({ action: "ORG_UNIT_CHANGED", description: `Przypisano grupy do nowego posiedzenia: dodano ${r.added} os.`, meetingId: m.id, userId: session.user.id, metadata: { orgUnitIds, ...r } }, tx);
    });
  }

  if (template || sourceMeeting) {
    const items = template ? cleanBlueprint(template.agenda) : await blueprintOf(sourceMeeting!.id, { withMaterials: parts.materials });
    const settingsSrc = template ? cleanSettings(template.settings) : cleanSettings(sourceMeeting);
    await prisma.$transaction(async (tx) => {
      const r = await applyBlueprint(tx, m.id, items, parts, { userId: session.user.id });
      if (parts.settings) await applySettings(tx, m.id, settingsSrc);
      await audit({ action: "MEETING_COPIED", description: `Utworzono z ${template ? `szablonu „${template.name}”` : `posiedzenia ${sourceMeeting!.number}`}: ${r.items} pkt, ${r.votes} głos., ${r.materials} mat.${parts.settings ? ", ustawienia" : ""}`, meetingId: m.id, userId: session.user.id, metadata: { templateId: template?.id ?? null, sourceMeetingId: sourceMeeting?.id ?? null, parts, ...r } }, tx);
    }, { timeout: 60000 });
  }

  redirect(`/meetings/${m.id}`);
}

export default async function NewMeetingPage() {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") redirect("/login");

  const settings = await prisma.settings.findUnique({ where: { id: "singleton" } });
  const defaultAttMode = settings?.defaultAttendanceMode === "SELF_CONFIRMATION" ? "SELF_CONFIRMATION" : "MANUAL";
  const sources = await copySources();
  const orgUnits = await prisma.orgUnit.findMany({ where: { active: true }, orderBy: { name: "asc" }, include: { _count: { select: { members: true } } } });

  return (
    <PageContainer size="sm">
      <PageHeader
        kicker="Posiedzenia"
        title="Nowe posiedzenie"
      />

      <form action={createMeeting} className="card">
        <div className="card-body">
          <div className="row g-3">
            {(sources.templates.length > 0 || sources.meetings.length > 0) && <NewMeetingSource templates={sources.templates} meetings={sources.meetings} />}
            <div className="col-12 col-sm-6">
              <label className="form-label" htmlFor="number">Numer posiedzenia</label>
              <input className="form-control" id="number" name="number" required placeholder="np. II/2026" />
            </div>
            <div className="col-12 col-sm-6">
              <label className="form-label" htmlFor="meetingType">Typ</label>
              <input className="form-control" id="meetingType" name="meetingType" placeholder="np. sesja zwyczajna" />
            </div>
            <div className="col-12">
              <label className="form-label" htmlFor="name">Nazwa</label>
              <input className="form-control" id="name" name="name" required placeholder="np. II sesja Rady Miasta" />
            </div>
            <div className="col-12 col-sm-6">
              <label className="form-label" htmlFor="scheduledAt">Termin</label>
              <input className="form-control" type="datetime-local" id="scheduledAt" name="scheduledAt" required />
            </div>
            <div className="col-12 col-sm-6">
              <label className="form-label" htmlFor="attendanceMode">Tryb listy obecności</label>
              <select className="form-select" id="attendanceMode" name="attendanceMode" defaultValue={defaultAttMode}>
                <option value="MANUAL">Operator potwierdza ręcznie</option>
                <option value="SELF_CONFIRMATION">Uczestnik potwierdza samodzielnie</option>
              </select>
            </div>
            <div className="col-12">
              <label className="form-label" htmlFor="location">Miejsce <span className="text-body-secondary fw-normal">(opcjonalnie)</span></label>
              <input className="form-control" id="location" name="location" maxLength={300} placeholder="np. sala obrad, ul. Ratuszowa 1" />
            </div>
            {orgUnits.length > 0 && (
              <fieldset className="col-12">
                <legend className="form-label fs-6 mb-1">Grupy organizacyjne</legend>
                <div className="d-flex flex-wrap gap-3">
                  {orgUnits.map((u) => (
                    <div key={u.id} className="form-check">
                      <input className="form-check-input" type="checkbox" name="orgUnitIds" value={u.id} id={`ou-${u.id}`} />
                      <label className="form-check-label" htmlFor={`ou-${u.id}`}>{u.name} <span className="text-body-secondary small">({u._count.members})</span></label>
                    </div>
                  ))}
                </div>
              </fieldset>
            )}
            <div className="col-12">
              <label className="form-label" htmlFor="description">Opis <span className="text-body-secondary fw-normal">(opcjonalnie)</span></label>
              <textarea className="form-control" id="description" name="description" rows={3} />
            </div>
          </div>
        </div>
        <div className="card-footer d-flex justify-content-end gap-2">
          <a href="/meetings" className="btn">Anuluj</a>
          <button type="submit" className="btn btn-primary">Utwórz posiedzenie</button>
        </div>
      </form>
    </PageContainer>
  );
}
