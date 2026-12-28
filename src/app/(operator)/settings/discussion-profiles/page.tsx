import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { PageContainer, PageHeader } from "@/components/operator/ui";
import { DiscussionProfilesClient } from "@/components/operator/DiscussionProfilesClient";

export const dynamic = "force-dynamic";

export default async function DiscussionProfilesPage() {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") redirect("/login");
  const [profiles, units] = await Promise.all([
    prisma.discussionProfile.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }] }),
    prisma.orgUnit.findMany({ where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true, discussionProfileId: true } }),
  ]);
  return (
    <PageContainer size="lg">
      <PageHeader kicker={<Link href="/settings#session">Ustawienia</Link>} title="Profile dyskusji" />
      <DiscussionProfilesClient initial={profiles.map((p) => ({ ...p, createdAt: p.createdAt.toISOString(), updatedAt: p.updatedAt.toISOString() }))} units={units} />
    </PageContainer>
  );
}
