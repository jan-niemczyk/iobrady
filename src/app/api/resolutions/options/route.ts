import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { guarded } from "@/lib/routeGuard";
import { registersEnabled, requireOperator } from "@/lib/registers";

/** GET - projekty do powiązania z punktem porządku obrad (pusta lista przy wyłączonym module). */
export async function GET() {
  return guarded("draft options", async () => {
    await requireOperator();
    if (!(await registersEnabled())) return NextResponse.json({ enabled: false, drafts: [] });
    const drafts = await prisma.resolutionDraft.findMany({
      where: { status: { not: "WITHDRAWN" } }, orderBy: [{ year: "desc" }, { seq: "desc" }], take: 500,
      select: { id: true, number: true, title: true, presenter: true },
    });
    return NextResponse.json({ enabled: true, drafts });
  });
}
