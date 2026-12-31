import { readFile } from "fs/promises";
import path from "path";
import { NextResponse } from "next/server";
import { PRINT_STYLES, printFontFile, type PrintStyle } from "@/lib/printFonts";
import { currentPrintFont } from "@/lib/serverPdf";

/** Plik czcionki wydruków (wybranej w ustawieniach) dla generatorów PDF w przeglądarce. Publiczny jak public/fonts. */
export async function GET(_req: Request, ctx: { params: Promise<{ style: string }> }) {
  const { style } = await ctx.params;
  if (!(style in PRINT_STYLES)) return new NextResponse("Not found", { status: 404 });
  const font = await currentPrintFont();
  const buf = await readFile(path.join(process.cwd(), "public", "fonts", printFontFile(font, style as PrintStyle)));
  return new Response(new Uint8Array(buf), { headers: { "Content-Type": "font/ttf", "Cache-Control": "public, max-age=60" } });
}
