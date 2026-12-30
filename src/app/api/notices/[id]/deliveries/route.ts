import { featureGate } from "@/lib/features";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { guarded } from "@/lib/routeGuard";
import { requireOperator } from "@/lib/registers";

/** GET - ewidencja wysyłki zawiadomienia (najnowsze na górze). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("GET", "notices", { operatorRead: true }); if (gate) return gate;
  return guarded("notice-deliveries", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const rows = await prisma.noticeDelivery.findMany({
      where: { noticeId: id }, orderBy: { generatedAt: "desc" }, take: 2000,
      select: { id: true, recipientKey: true, name: true, email: true, status: true, error: true, generatedAt: true, sentAt: true, firstOpenedAt: true, lastOpenedAt: true, openCount: true },
    });
    return NextResponse.json({ deliveries: rows });
  });
}
