import { featureGate } from "@/lib/features";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { HttpError } from "@/lib/booth";
import { requireOperator } from "@/lib/registers";
import { TEMPLATES, templateItems, sanitizeItems, type PlanItem } from "@/lib/roomPlan";

const schema = z.object({
  name: z.string().trim().min(1, "Podaj nazwę planu.").max(200),
  /** Punkt wyjścia: pusty plan, szablon albo kopia zapisanego wariantu (także z innej sali). */
  from: z.enum(["EMPTY", "TEMPLATE", "COPY", "FILE"]).default("EMPTY"),
  template: z.string().max(40).optional(),
  withTables: z.boolean().default(true),
  copyOf: z.string().max(64).optional(),
  items: z.unknown().optional(),
});

/** POST - nowy wariant planu sali (szkic; zatwierdzenie osobno). */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("POST", "roomPlan", { operatorRead: true }); if (gate) return gate;
  return guarded("layout create", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Nieprawidłowe dane.");
    const d = parsed.data;
    const room = await prisma.room.findUnique({ where: { id } });
    if (!room) throw new HttpError(404, "Nie znaleziono sali.");
    let items: PlanItem[] = [];
    if (d.from === "TEMPLATE") {
      const t = TEMPLATES.find((x) => x.key === d.template);
      if (!t) throw new HttpError(400, "Nieznany szablon.");
      items = templateItems(t.key, d.withTables);
    } else if (d.from === "COPY") {
      const src = await prisma.roomLayout.findUnique({ where: { id: d.copyOf ?? "" } });
      if (!src) throw new HttpError(404, "Nie znaleziono planu do skopiowania.");
      items = sanitizeItems(src.draftItems ?? src.items) ?? [];
    } else if (d.from === "FILE") {
      const s = sanitizeItems(d.items);
      if (!s) throw new HttpError(400, "Plik nie zawiera poprawnego układu.");
      items = s;
    }
    const layout = await prisma.roomLayout.create({ data: { roomId: id, name: d.name, draftItems: items as unknown as object } });
    await audit({ action: "ROOM_CHANGED", description: `Sala „${room.name}”: nowy plan „${layout.name}”`, userId: session.user.id, metadata: { roomId: id, layoutId: layout.id, from: d.from } });
    return NextResponse.json({ ok: true, layoutId: layout.id });
  });
}
