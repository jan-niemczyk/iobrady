import { featureGate } from "@/lib/features";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { guarded } from "@/lib/routeGuard";
import { requireOperator } from "@/lib/registers";
import { normalizeRecipients } from "@/lib/noticeText";
import { validationError } from "@/lib/http";
import { audit } from "@/lib/audit";

const schema = z.object({ name: z.string().trim().min(1).max(120), members: z.array(z.unknown()).max(1000) });

/** Stałe grupy odbiorców zawiadomień (tylko operator). */
export async function GET() {
  const gate = await featureGate("GET", "notices", { operatorRead: true }); if (gate) return gate;
  return guarded("recipient-groups:list", async () => {
  await requireOperator();
  return NextResponse.json({ groups: await prisma.recipientGroup.findMany({ orderBy: { name: "asc" } }) });
  });
}

export async function POST(req: Request) {
  const gate = await featureGate("POST", "notices", { operatorRead: true }); if (gate) return gate;
  return guarded("recipient-groups:create", async () => {
  const session = await requireOperator();
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return validationError(parsed.error);
  const members = normalizeRecipients(parsed.data.members);
  if (!members.length) return new NextResponse("Grupa musi mieć co najmniej jednego odbiorcę.", { status: 400 });
  const g = await prisma.recipientGroup.create({ data: { name: parsed.data.name, members: members as object[] } });
  await audit({ action: "SETTINGS_CHANGED", description: `Utworzono grupę odbiorców „${g.name}" (${members.length})`, userId: session.user.id, metadata: { groupId: g.id } });
  return NextResponse.json({ ok: true, id: g.id });
  });
}
