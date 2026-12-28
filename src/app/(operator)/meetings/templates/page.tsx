import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { PageContainer, PageHeader } from "@/components/operator/ui";
import { TemplatesClient } from "@/components/operator/TemplatesClient";

export const dynamic = "force-dynamic";

export default async function TemplatesPage() {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") redirect("/login");
  const [units, notices] = await Promise.all([
    prisma.orgUnit.findMany({ where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.noticeTemplate.findMany({ where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  return (
    <PageContainer size="lg">
      <PageHeader kicker="Posiedzenia" title="Szablony posiedzeń" />
      <TemplatesClient units={units} notices={notices} />
    </PageContainer>
  );
}
