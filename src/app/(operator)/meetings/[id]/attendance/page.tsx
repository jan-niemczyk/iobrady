import { notFound } from "next/navigation";
import { meetingAttendance } from "@/lib/attendanceReport";
import { MeetingAttendanceClient } from "@/components/operator/MeetingAttendanceClient";

export const dynamic = "force-dynamic";

export default async function MeetingAttendancePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ czesc?: string }> }) {
  const { id } = await params;
  const q = (await searchParams).czesc;
  const sitting = q && /^\d{1,3}$/.test(q) ? Number(q) : undefined;
  const r = await meetingAttendance(id, { withNotes: true, sitting });
  if (!r) notFound();
  const all = sitting ? (await meetingAttendance(id, { withNotes: false }))?.sittings : r.sittings;
  return <MeetingAttendanceClient key={sitting ?? 0} initial={r} sittings={all ?? []} sitting={sitting ?? null} />;
}
