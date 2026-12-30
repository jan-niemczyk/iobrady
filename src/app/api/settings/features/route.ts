import { NextResponse } from "next/server";
import { z } from "zod";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { getFeatures, pendingDisables, setFeature } from "@/lib/features";
import { featureDef, isFeatureKey } from "@/lib/featureCatalog";

/** GET - stan modułów i opcji; PATCH {key, enabled} - zmiana dla całej instalacji (operator). */
export async function GET() {
  return guarded("features get", async () => {
    await requireOperator();
    return NextResponse.json({ features: await getFeatures(), pending: await pendingDisables() });
  });
}

const schema = z.object({ key: z.string().max(40), enabled: z.boolean() });

export async function PATCH(req: Request) {
  return guarded("features set", async () => {
    const session = await requireOperator();
    const p = schema.safeParse(await req.json().catch(() => ({})));
    if (!p.success || !isFeatureKey(p.data.key) || featureDef(p.data.key).status !== "active") throw new HttpError(400, "Nieprawidłowe dane.");
    const r = await setFeature(p.data.key, p.data.enabled, session.user.id);
    return NextResponse.json({ ok: true, ...r, features: await getFeatures(), pending: await pendingDisables() });
  });
}
