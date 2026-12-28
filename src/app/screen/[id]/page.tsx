import { notFound } from "next/navigation";
import { ScreenGuard } from "@/components/presentation/ScreenGuard";
import { screenByToken, screenTarget } from "@/lib/screens";
import { ScreenClient } from "./ScreenClient";

export const dynamic = "force-dynamic";

/** Stały adres ekranu sali albo nakładki (rozdz. 18.1): pokazuje posiedzenie wskazane przez operatora. */
export default async function ScreenPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ t?: string }> }) {
  const { id } = await params;
  const { t } = await searchParams;
  const s = await screenByToken(id, t);
  if (!s) notFound();
  const target = await screenTarget(s);
  return <ScreenGuard><ScreenClient screenId={id} token={t!} overlay={s.kind === "OVERLAY"} initial={target?.src ?? null} /></ScreenGuard>;
}
