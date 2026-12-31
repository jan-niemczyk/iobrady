import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { loginCardsDoc, type LoginCard } from "@/lib/loginCards";
import { pdfResponse } from "@/lib/serverPdf";

/**
 * POST /api/users/login-cards - PDF z odcinkami logowania. Hasła istnieją tylko w chwili nadania,
 * więc przychodzą w treści żądania; serwer renderuje dokument i niczego nie zapisuje.
 */
export async function POST(req: Request) {
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });
  const body = await req.json().catch(() => null) as { cards?: unknown; loginUrl?: unknown; fileName?: unknown } | null;
  const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : null);
  const loginUrl = str(body?.loginUrl, 300);
  if (!loginUrl || !/^https?:\/\//.test(loginUrl)) return new NextResponse("Nieprawidłowy adres logowania", { status: 400 });
  if (!Array.isArray(body?.cards) || body.cards.length === 0 || body.cards.length > 2000) return new NextResponse("Brak kont do wygenerowania", { status: 400 });
  const cards: LoginCard[] = [];
  for (const c of body.cards as Record<string, unknown>[]) {
    const name = str(c?.name, 300), email = str(c?.email ?? "", 320), password = str(c?.password, 200);
    if (name == null || email == null || password == null) return new NextResponse("Nieprawidłowe dane odcinka", { status: 400 });
    cards.push({ name, email, password });
  }
  const fileName = body?.fileName === "odcinek-logowania" ? "odcinek-logowania" : "odcinki-logowania";
  return pdfResponse(await loginCardsDoc(cards, loginUrl), fileName);
}
