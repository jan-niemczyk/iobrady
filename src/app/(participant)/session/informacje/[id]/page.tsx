import { notFound } from "next/navigation";
import { isEnabled } from "@/lib/features";
import { InfoDetailClient } from "@/components/participant/info/InfoDetailClient";

export const dynamic = "force-dynamic";

export default async function InfoDetailPage({ params }: { params: Promise<{ id: string }> }) {
  if (!(await isEnabled("info"))) notFound();
  const { id } = await params;
  return <InfoDetailClient id={id} />;
}
