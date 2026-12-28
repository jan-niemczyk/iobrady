import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { sanitizeItems } from "@/lib/roomPlan";
import { RoomDesigner } from "@/components/operator/RoomDesigner";

export const dynamic = "force-dynamic";

/** Projektant sali (rozdz. 18.3). Otwarcie i zapis szkicu nie zmieniają tego, co oglądają uczestnicy. */
export default async function RoomDesignerPage({ params, searchParams }: { params: Promise<{ layoutId: string }>; searchParams: Promise<{ meeting?: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") redirect("/login");
  const { layoutId } = await params;
  const { meeting } = await searchParams;
  const l = await prisma.roomLayout.findUnique({ where: { id: layoutId }, include: { room: { select: { id: true, name: true, defaultLayoutId: true } } } });
  if (!l) notFound();
  const meetingId = meeting && (await prisma.meeting.findUnique({ where: { id: meeting }, select: { id: true } }))?.id;
  return (
    <RoomDesigner
      layout={{
        id: l.id, name: l.name, version: l.version, approved: !!l.items,
        roomId: l.room.id, roomName: l.room.name, isDefault: l.room.defaultLayoutId === l.id,
        draft: sanitizeItems(l.draftItems ?? l.items) ?? [],
        approvedItems: sanitizeItems(l.items),
      }}
      meetingId={meetingId ?? null}
    />
  );
}
