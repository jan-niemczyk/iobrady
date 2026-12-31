import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { buildVoteReportData } from "@/lib/voteReportData";
import { secretTallyHidden } from "@/lib/secretTally";
import { NextResponse } from "next/server";
import { reportsDoc, reportsZip } from "@/lib/generatePdf";
import { fileResponse, MIME, pdfResponse, renderPdf, safeFileName } from "@/lib/serverPdf";

// Raporty głosowań: dane (JSON) albo plik wyrenderowany na serwerze.
// GET /api/meetings/[id]/report-data           → wszystkie zamknięte głosowania posiedzenia
// GET /api/meetings/[id]/report-data?vote=xxx  → pojedyncze głosowanie
// &format=pdf → jeden plik PDF; &format=zip → osobny PDF każdego głosowania w archiwum ZIP
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR")
    return new NextResponse("Unauthorized", { status: 401 });

  const { id } = await ctx.params;
  const url = new URL(req.url);
  const voteId = url.searchParams.get("vote");
  const format = url.searchParams.get("format");

  if (voteId) {
    // Głosowanie tajne: żadnych wyników cząstkowych przed zamknięciem (SA-01), także w raporcie.
    const v = await prisma.vote.findUnique({ where: { id: voteId }, select: { visibility: true, status: true, meetingId: true } });
    if (!v || v.meetingId !== id) return new NextResponse("Not found", { status: 404 });
    if (v.status === "OPEN" && secretTallyHidden(v))
      return new NextResponse("Raport głosowania tajnego jest dostępny po jego zamknięciu.", { status: 409 });
    const data = await buildVoteReportData(voteId);
    if (!data) return new NextResponse("Not found", { status: 404 });
    if (format === "pdf") {
      const name = `posiedzenie-${data.meetingNumber.replace(/[/\\]/g, "-")}-glosowanie-${data.voteNumber ?? voteId.slice(-6)}`;
      return pdfResponse(reportsDoc([data], name), name);
    }
    return NextResponse.json({ reports: [data] });
  }

  // Wszystkie zakończone głosowania posiedzenia (po numerze rosnąco).
  const votes = await prisma.vote.findMany({
    where: { meetingId: id, status: { in: ["CLOSED", "INTERRUPTED"] } },
    orderBy: { number: "asc" },
    select: { id: true },
  });
  const reports = [];
  for (const v of votes) {
    const d = await buildVoteReportData(v.id);
    if (d) reports.push(d);
  }
  if (format === "pdf" || format === "zip") {
    if (!reports.length) return new NextResponse("Brak zakończonych głosowań do raportu.", { status: 404 });
    const name = `raporty-posiedzenie-${reports[0].meetingNumber}`;
    if (format === "zip") return fileResponse(await reportsZip(reports, renderPdf), `${safeFileName(name)}.zip`, MIME.zip);
    return pdfResponse(reportsDoc(reports, name), name);
  }
  return NextResponse.json({ reports });
}
