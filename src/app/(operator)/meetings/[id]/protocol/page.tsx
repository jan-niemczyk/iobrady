import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { ProtocolEditorClient } from "@/components/operator/ProtocolEditorClient";

export const dynamic = "force-dynamic";

export default async function MeetingProtocolPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const m = await prisma.meeting.findUnique({ where: { id }, select: { number: true, name: true } });
  if (!m) notFound();
  return <ProtocolEditorClient meetingId={id} meetingNumber={m.number} meetingName={m.name} />;
}
