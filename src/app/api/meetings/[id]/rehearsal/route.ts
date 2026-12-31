import { NextResponse } from "next/server";
import { guarded } from "@/lib/routeGuard";
import { requireOperator } from "@/lib/registers";
import { createRehearsal } from "@/lib/rehearsal";

type Ctx = { params: Promise<{ id: string }> };

/** POST - próba posiedzenia (rozdz. 21): kopia do sprawdzenia urządzeń, kart, ekranu i transmisji. */
export async function POST(_req: Request, ctx: Ctx) {
  return guarded("rehearsal POST", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const rehearsalId = await createRehearsal(id, session.user.id);
    return NextResponse.json({ id: rehearsalId });
  });
}
