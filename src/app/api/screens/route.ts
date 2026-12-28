import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { newDisplayToken } from "@/lib/displayAccess";

export async function GET() {
  return guarded("screens list", async () => {
    await requireOperator();
    const screens = await prisma.displayScreen.findMany({ orderBy: [{ kind: "asc" }, { name: "asc" }], include: { meeting: { select: { id: true, number: true, name: true, status: true } } } });
    return NextResponse.json({ screens });
  });
}

const schema = z.object({ name: z.string().trim().min(1, "Podaj nazwę.").max(200), kind: z.enum(["DISPLAY", "OVERLAY"]).default("DISPLAY") });

export async function POST(req: Request) {
  return guarded("screens create", async () => {
    const session = await requireOperator();
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const s = await prisma.displayScreen.create({ data: { ...parsed.data, token: newDisplayToken() } });
    await audit({ action: "SCREEN_CHANGED", description: `Utworzono stały ${s.kind === "OVERLAY" ? "adres nakładki" : "adres ekranu"} „${s.name}”`, userId: session.user.id, metadata: { screenId: s.id } });
    return NextResponse.json({ ok: true, screen: s });
  });
}
