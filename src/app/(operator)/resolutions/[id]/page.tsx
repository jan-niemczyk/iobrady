import { isEnabled } from "@/lib/features";
import { prisma } from "@/lib/db";
import { ResolutionDetailClient } from "@/components/operator/registers/ResolutionDetailClient";

export const dynamic = "force-dynamic";

export default async function ResolutionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { id: true } });
  return <ResolutionDetailClient id={id} enabled={await isEnabled("resolutions")} />;
}
