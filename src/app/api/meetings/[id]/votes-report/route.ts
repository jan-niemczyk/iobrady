import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { buildVotesReport } from "@/lib/votesReport";
import { votesReportDocx, votesReportPdf } from "@/lib/votesReportRender";
import { fileResponse, MIME } from "@/lib/serverPdf";

/**
 * GET - raport z głosowań (PDF albo DOCX).
 * ?ids=a,b (wybrane; brak - wszystkie zamknięte) &order=time|agenda &variant=full|short
 * &participation=1 &organ=main|<oznaczenie organu> &blok=<id bloku> &pozycje=1 (wewnętrzny: nieprzeprowadzone)
 * &format=pdf|docx
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const q = new URL(req.url).searchParams;
  const ids = (q.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 2000);
  const r = await buildVotesReport(id, {
    voteIds: ids,
    order: q.get("order") === "agenda" ? "agenda" : "time",
    variant: q.get("variant") === "short" ? "short" : "full",
    participation: q.get("participation") === "1",
    organ: q.get("organ") || null,
    block: q.get("blok") || null,
    unheld: q.get("pozycje") === "1",
    sitting: /^\d{1,3}$/.test(q.get("czesc") ?? "") ? Number(q.get("czesc")) : null,
  });
  if (!r) return NextResponse.json({ error: "Nie znaleziono posiedzenia." }, { status: 404 });
  const base = `Raport z głosowań - ${r.meetingNumber || r.meetingName}${q.get("czesc") ? ` - część ${q.get("czesc")}` : ""}`.replace(/[\\/:*?"<>|]/g, "-");
  if (q.get("format") === "docx") return fileResponse(await votesReportDocx(r), `${base}.docx`, MIME.docx);
  return fileResponse(await votesReportPdf(r), `${base}.pdf`, MIME.pdf);
}
