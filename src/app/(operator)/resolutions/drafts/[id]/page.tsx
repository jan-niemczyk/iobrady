import { prisma } from "@/lib/db";
import { DraftDetailClient } from "@/components/operator/registers/DraftDetailClient";

export const dynamic = "force-dynamic";

export default async function DraftPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [s, units] = await Promise.all([
    prisma.settings.findUnique({ where: { id: "singleton" }, select: { resolutionsEnabled: true } }),
    prisma.orgUnit.findMany({ where: { active: true, kind: { not: "BODY" } }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  return <DraftDetailClient id={id} enabled={s?.resolutionsEnabled === true} committees={units} />;
}
