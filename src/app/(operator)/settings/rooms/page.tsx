import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { PageContainer, PageHeader } from "@/components/operator/ui";
import { RoomsClient } from "@/components/operator/RoomsClient";

export const dynamic = "force-dynamic";

export default async function RoomsPage() {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") redirect("/login");
  return (
    <PageContainer size="lg">
      <PageHeader kicker={<Link href="/settings#screen">Ustawienia</Link>} title="Sale i plany" />
      <RoomsClient />
    </PageContainer>
  );
}
