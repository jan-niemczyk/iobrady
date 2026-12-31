import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { buildProtocolData } from "@/lib/protocolData";
import { agendaDocx, agendaPdfDoc } from "@/lib/generateAgenda";
import { fileResponse, MIME, pdfResponse, safeFileName } from "@/lib/serverPdf";

/** Dane porządku obrad; ?format=pdf|docx - wydruk porządku obrad wyrenderowany na serwerze. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR")
    return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const data = await buildProtocolData(id);
  if (!data) return new NextResponse("Not found", { status: 404 });
  const format = new URL(req.url).searchParams.get("format");
  const name = `porzadek-${data.meetingNumber}`;
  if (format === "pdf") return pdfResponse(agendaPdfDoc(data, name), name);
  if (format === "docx") return fileResponse(await agendaDocx(data), `${safeFileName(name)}.docx`, MIME.docx);
  return NextResponse.json(data);
}
