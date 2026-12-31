import { NextResponse } from "next/server";
import { guarded } from "@/lib/routeGuard";
import { requireOperator } from "@/lib/registers";
import { HttpError } from "@/lib/booth";
import { meetingReadiness } from "@/lib/readiness";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** GET - gotowość posiedzenia (rozdz. 21): konfiguracje głosowań, grupy, materiały, skład, połączenia. */
export async function GET(_req: Request, ctx: Ctx) {
  return guarded("readiness GET", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const r = await meetingReadiness(id);
    if (!r) throw new HttpError(404, "Nie znaleziono posiedzenia.");
    return NextResponse.json(r);
  });
}
