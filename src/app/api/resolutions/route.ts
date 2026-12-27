import { NextResponse } from "next/server";
import { guarded } from "@/lib/routeGuard";
import { requireOperator } from "@/lib/registers";
import { filtersFrom, listResolutions } from "@/lib/registerList";

/** GET - rejestr uchwał (operator). */
export async function GET(req: Request) {
  return guarded("resolutions GET", async () => {
    await requireOperator();
    return NextResponse.json(await listResolutions(filtersFrom(new URL(req.url).searchParams)));
  });
}
