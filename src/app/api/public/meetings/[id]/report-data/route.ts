import { prisma } from "@/lib/db";
import { buildVoteReportData } from "@/lib/voteReportData";
import { NextResponse } from "next/server";
import { reportsDoc } from "@/lib/generatePdf";
import { pdfResponse } from "@/lib/serverPdf";

// Raporty PDF dla widoku publicznego (bez logowania), renderowane na serwerze tym samym
// szablonem co raporty operatora (&format=pdf; bez parametru - dane JSON). Tylko posiedzenia z Meeting.publicEnabled
// i tylko głosowania ZAKOŃCZONE (wynik ostateczny). Głosowania tajne: raport zawiera
// wyłącznie udział („ob.”), bez treści głosu osób - tak jak wydruk operatora.
// GET /api/public/meetings/[id]/report-data           -> wszystkie zakończone głosowania
// GET /api/public/meetings/[id]/report-data?vote=xxx  -> jedno głosowanie
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const meeting = await prisma.meeting.findUnique({ where: { id }, select: { publicEnabled: true } });
  // Brak rozróżnienia „nie istnieje” / „nie udostępnione”.
  if (!meeting?.publicEnabled) return new NextResponse("Not found", { status: 404 });

  const sp = new URL(req.url).searchParams;
  const voteId = sp.get("vote");
  const votes = await prisma.vote.findMany({
    where: { meetingId: id, status: "CLOSED", ...(voteId ? { id: voteId } : {}) },
    orderBy: { number: "asc" },
    select: { id: true },
  });
  if (voteId && votes.length === 0) return new NextResponse("Not found", { status: 404 });

  const reports = [];
  for (const v of votes) {
    const d = await buildVoteReportData(v.id);
    if (d) reports.push(d);
  }
  if (sp.get("format") === "pdf") {
    if (!reports.length) return new NextResponse("Brak zakończonych głosowań.", { status: 404 });
    const name = voteId ? `glosowanie-${reports[0].voteNumber}` : `glosowania-posiedzenie-${reports[0].meetingNumber}`.replace(/[^\p{L}\p{N}_-]+/gu, "-");
    return pdfResponse(reportsDoc(reports, name), name);
  }
  return NextResponse.json({ reports }, { headers: { "Cache-Control": "no-store" } });
}
