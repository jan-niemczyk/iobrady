import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { activeGrants, moduleEnabled } from "@/lib/inquiryAccess";

/** GET - stan modułu i prawa składania zalogowanej osoby (do interfejsu; API i tak sprawdza samo). */
export async function GET() {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const enabled = await moduleEnabled();
  const grants = session.user.role === "PARTICIPANT"
    ? await (async () => {
        // Tylko prawa obowiązujące teraz (prawo kadencyjne po zakończeniu kadencji nie daje zakresu).
        const active = await activeGrants(session.user.id);
        const units = await prisma.orgUnit.findMany({ where: { id: { in: active.map((g) => g.orgUnitId).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
        return active.map((g) => ({ orgUnit: units.find((u) => u.id === g.orgUnitId) ?? null }));
      })()
    : [];
  const s = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { inquiriesPublicArchive: true } });
  return NextResponse.json({ enabled, canSubmit: enabled && grants.length > 0, publicArchive: s?.inquiriesPublicArchive === true, scopes: grants.map((g) => g.orgUnit ?? { id: null, name: "Cała jednostka" }) });
}
