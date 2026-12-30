import { featureGate } from "@/lib/features";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { guarded } from "@/lib/routeGuard";
import { requireOperator } from "@/lib/registers";
import { normalizeRecipients } from "@/lib/noticeText";
import { validationError } from "@/lib/http";
import { audit } from "@/lib/audit";

const schema = z.object({ name: z.string().trim().min(1).max(120).optional(), members: z.array(z.unknown()).max(1000).optional() });
type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, ctx: Ctx) {
  const gate = await featureGate("PATCH", "notices", { operatorRead: true }); if (gate) return gate;
  return guarded("recipient-groups:update", async () => {
  const session = await requireOperator();
  const { id } = await ctx.params;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return validationError(parsed.error);
  const data: { name?: string; members?: object[] } = {};
  if (parsed.data.name) data.name = parsed.data.name;
  if (parsed.data.members) {
    const members = normalizeRecipients(parsed.data.members);
    if (!members.length) return new NextResponse("Grupa musi mieć co najmniej jednego odbiorcę.", { status: 400 });
    data.members = members as object[];
  }
  const g = await prisma.recipientGroup.update({ where: { id }, data }).catch(() => null);
  if (!g) return new NextResponse("Nie znaleziono grupy.", { status: 404 });
  await audit({ action: "SETTINGS_CHANGED", description: `Zmieniono grupę odbiorców „${g.name}"`, userId: session.user.id, metadata: { groupId: id } });
  return NextResponse.json({ ok: true });
  });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const gate = await featureGate("DELETE", "notices", { operatorRead: true }); if (gate) return gate;
  return guarded("recipient-groups:delete", async () => {
  const session = await requireOperator();
  const { id } = await ctx.params;
  const g = await prisma.recipientGroup.delete({ where: { id } }).catch(() => null);
  if (!g) return new NextResponse("Nie znaleziono grupy.", { status: 404 });
  await audit({ action: "SETTINGS_CHANGED", description: `Usunięto grupę odbiorców „${g.name}"`, userId: session.user.id, metadata: { groupId: id } });
  return NextResponse.json({ ok: true });
  });
}
