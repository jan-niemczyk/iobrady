import { prisma } from "@/lib/db";
import { guarded } from "@/lib/routeGuard";
import { requireOperator } from "@/lib/registers";
import { loadDraftView } from "@/lib/registerDraft";
import { draftSheetPdf } from "@/lib/draftSheetPdf";
import { fileResponse, MIME } from "@/lib/serverPdf";

/** GET - metryczka projektu (PDF). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guarded("draft sheet", async () => {
    await requireOperator();
    const { id } = await ctx.params;
    const d = await loadDraftView(id);
    const s = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { organizationName: true } });
    const pdf = await draftSheetPdf(d, s?.organizationName ?? "");
    return fileResponse(pdf, `Metryczka projektu ${d.number.replace(/\//g, "-")}.pdf`, MIME.pdf);
  });
}
