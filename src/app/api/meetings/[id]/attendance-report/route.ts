import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { meetingAttendance } from "@/lib/attendanceReport";
import { checkReportData } from "@/lib/attendanceCheckReport";
import { checkReportDoc } from "@/lib/generatePdf";
import { pdfResponse } from "@/lib/serverPdf";

/** Lista obecności posiedzenia z historią (operator - także usprawiedliwienia i uwagi).
 *  ?check=<id>&format=pdf - raport jednego zamkniętego sprawdzenia obecności (PDF). */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const sp = new URL(req.url).searchParams;
  if (sp.get("format") === "pdf") {
    const rep = await checkReportData(id, sp.get("check"));
    if (!rep) return new NextResponse("Nie znaleziono sprawdzenia obecności", { status: 404 });
    const name = `obecnosc-${rep.meetingNumber}-${rep.checkId.slice(-6)}`;
    return pdfResponse(checkReportDoc(rep, name), name);
  }
  const sitting = /^\d{1,3}$/.test(sp.get("czesc") ?? "") ? Number(sp.get("czesc")) : undefined;
  const r = await meetingAttendance(id, { withNotes: true, sitting });
  if (!r) return new NextResponse("Nie znaleziono posiedzenia", { status: 404 });
  return NextResponse.json(r);
}
