import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { ensureProtocol } from "@/lib/meetingProtocol";

type Ctx = { params: Promise<{ id: string; n: string }> };
const schema = z.object({ approvalVoteId: z.string().max(40).nullable() });

/** PATCH - powiązanie zatwierdzonej wersji z głosowaniem, w którym przyjęto protokół. */
export async function PATCH(req: Request, ctx: Ctx) {
  return guarded("protocol version PATCH", async () => {
    const session = await requireOperator();
    const { id, n } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, "Nieprawidłowe dane.");
    const p = await ensureProtocol(id);
    const v = await prisma.protocolVersion.findUnique({ where: { protocolId_version: { protocolId: p.id, version: Number(n) } } });
    if (!v) throw new HttpError(404, "Nie znaleziono wersji.");
    if (parsed.data.approvalVoteId) {
      const vote = await prisma.vote.findUnique({ where: { id: parsed.data.approvalVoteId }, select: { status: true } });
      if (vote?.status !== "CLOSED") throw new HttpError(400, "Wskaż zamknięte głosowanie.");
    }
    await prisma.protocolVersion.update({ where: { id: v.id }, data: { approvalVoteId: parsed.data.approvalVoteId } });
    await audit({ action: "PROTOCOL_UPDATED", description: `Protokół, wersja ${n}: ${parsed.data.approvalVoteId ? "powiązano z głosowaniem" : "usunięto powiązanie z głosowaniem"}`, meetingId: id, userId: session.user.id, metadata: { version: Number(n), approvalVoteId: parsed.data.approvalVoteId } });
    return NextResponse.json({ ok: true });
  });
}
