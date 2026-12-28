import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { SeatingClient } from "@/components/operator/SeatingClient";

export const dynamic = "force-dynamic";

export default async function SeatingPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") redirect("/login");
  const { id } = await params;
  const m = await prisma.meeting.findUnique({ where: { id }, select: { id: true, number: true, name: true } });
  if (!m) notFound();
  return <SeatingClient meetingId={m.id} meetingLabel={`${m.number} - ${m.name}`} />;
}
