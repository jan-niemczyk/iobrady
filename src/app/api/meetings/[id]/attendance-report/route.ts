import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { meetingAttendance } from "@/lib/attendanceReport";

/** Lista obecności posiedzenia z historią (operator - także usprawiedliwienia i uwagi). */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const sp = new URL(req.url).searchParams;
  const sitting = /^\d{1,3}$/.test(sp.get("czesc") ?? "") ? Number(sp.get("czesc")) : undefined;
  const r = await meetingAttendance(id, { withNotes: true, sitting });
  if (!r) return new NextResponse("Nie znaleziono posiedzenia", { status: 404 });
  return NextResponse.json(r);
}
