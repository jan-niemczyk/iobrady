import { NextResponse } from "next/server";
import { guarded } from "@/lib/routeGuard";
import { requireOperator } from "@/lib/registers";
import { termOptions } from "@/lib/terms";

/** GET - kadencje wszystkich organów do filtrów rejestrów (pusta lista - filtr ukryty). */
export async function GET() {
  return guarded("terms options", async () => {
    await requireOperator();
    return NextResponse.json(await termOptions());
  });
}
