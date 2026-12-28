import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { AgendaEditorClient } from "@/components/operator/AgendaEditorClient";

export const dynamic = "force-dynamic";

export default async function AgendaEditPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const meeting = await prisma.meeting.findUnique({
    where: { id },
    include: {
      agenda: { orderBy: { order: "asc" }, include: { resolutionDraft: { select: { id: true, number: true } } } },
      votes: { select: { id: true, title: true, agendaItemId: true, status: true, number: true } },
    },
  });
  if (!meeting) notFound();

  return (
    <AgendaEditorClient
      meetingId={meeting.id}
      meetingName={meeting.name}
      meetingNumber={meeting.number}
      meetingStatus={meeting.status}
      initialAgenda={meeting.agenda.map((a) => ({
        id: a.id,
        order: a.order,
        number: a.number,
        title: a.title,
        description: a.description,
        presenter: a.presenter,
        proposer: a.proposer,
        committee: a.committee,
        withdrawnNote: a.withdrawnNote,
        speechLimitSec: a.speechLimitSec,
        discussionProfileId: a.discussionProfileId,
        status: a.status,
        isSubItem: a.isSubItem,
        unnumbered: a.unnumbered,
        hiddenFromDisplay: a.hiddenFromDisplay,
        resolutionDraftId: a.resolutionDraftId,
        draftNumber: a.resolutionDraft?.number ?? null,
      }))}
      initialVotes={meeting.votes}
    />
  );
}
