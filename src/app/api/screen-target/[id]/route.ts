import { NextResponse } from "next/server";
import { screenByToken, screenTarget } from "@/lib/screens";

/**
 * GET /api/screen-target/<id>?t=<token> - co pokazuje stały ekran (bez sesji, z tokenem ekranu).
 * Zwraca wyłącznie adres ekranu wskazanego posiedzenia.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const s = await screenByToken(id, new URL(req.url).searchParams.get("t"));
  if (!s) return new NextResponse("Not found", { status: 404 });
  const target = await screenTarget(s);
  return NextResponse.json({ name: s.name, kind: s.kind, target }, { headers: { "Cache-Control": "no-store" } });
}
