import { NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { requireOperator } from "@/lib/registers";
import { approveProtocol } from "@/lib/meetingProtocol";

type Ctx = { params: Promise<{ id: string }> };

/** POST - zatwierdzenie: walidacja kompletności i odwołań, utrwalenie wersji z kopiami plików. */
export async function POST(_req: Request, ctx: Ctx) {
  return guarded("protocol approve", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const r = await approveProtocol(id, session.user.id);
    if (!r.version) return NextResponse.json({ error: "Protokół wymaga poprawy przed zatwierdzeniem.", problems: r.problems }, { status: 409 });
    await audit({ action: "PROTOCOL_APPROVED", description: `Zatwierdzono protokół, wersja ${r.version.version}`, meetingId: id, userId: session.user.id, metadata: { version: r.version.version } });
    return NextResponse.json({ ok: true, version: r.version.version, problems: r.problems });
  });
}
