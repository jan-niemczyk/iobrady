import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { PageContainer, PageHeader } from "@/components/operator/ui";
import { ScreensClient } from "@/components/operator/ScreensClient";

export const dynamic = "force-dynamic";

export default async function ScreensPage() {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") redirect("/login");
  const [screens, slides, meetings] = await Promise.all([
    prisma.displayScreen.findMany({ orderBy: [{ kind: "asc" }, { name: "asc" }] }),
    prisma.displaySlide.findMany({ orderBy: { name: "asc" } }),
    prisma.meeting.findMany({ where: { status: { notIn: ["ARCHIVED", "CANCELLED"] } }, orderBy: { scheduledAt: "desc" }, take: 80, select: { id: true, number: true, name: true, scheduledAt: true } }),
  ]);
  return (
    <PageContainer size="lg">
      <PageHeader kicker={<Link href="/settings#screen">Ustawienia</Link>} title="Ekrany i plansze" />
      <ScreensClient
        initialScreens={screens.map((s) => ({ id: s.id, name: s.name, kind: s.kind, token: s.token, meetingId: s.meetingId }))}
        initialSlides={slides.map((s) => ({ id: s.id, name: s.name, imageUrl: s.imageUrl }))}
        meetings={meetings.map((m) => ({ id: m.id, label: `${m.number} - ${m.name}`, date: m.scheduledAt.toISOString() }))}
      />
    </PageContainer>
  );
}
