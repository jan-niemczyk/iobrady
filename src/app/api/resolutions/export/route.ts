import { NextResponse } from "next/server";
import { AlignmentType, BorderStyle, Document, Footer, Packer, PageNumber, PageOrientation, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from "docx";
import { prisma } from "@/lib/db";
import { guarded } from "@/lib/routeGuard";
import { buildXlsx } from "@/lib/xlsx";
import { DRAFT_STATUS_LABEL, PUBLICATION_LABEL, requireOperator } from "@/lib/registers";
import { filtersFrom, listDrafts, listResolutions } from "@/lib/registerList";

const FONT = "Arial";
const d = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw" }) : "");

/** GET ?rejestr=projekty|uchwaly&format=docx|xlsx + filtry spisu - eksport spisu. */
export async function GET(req: Request) {
  return guarded("register export", async () => {
    await requireOperator();
    const sp = new URL(req.url).searchParams;
    const f = filtersFrom(sp);
    const drafts = sp.get("rejestr") !== "uchwaly";
    const format = sp.get("format") === "xlsx" ? "xlsx" : "docx";
    const org = (await prisma.settings.findUnique({ where: { id: "singleton" }, select: { organizationName: true } }))?.organizationName ?? "";
    let head: string[]; let rows: string[][];
    if (drafts) {
      head = ["Nr projektu", "Tytuł", "Wnioskodawca", "Data zgłoszenia", "Referent", "Organ", "Komisje", "Stan", "Uchwała"];
      rows = (await listDrafts(f)).map((x) => [x.number, x.title, x.proposer, d(x.submittedAt), x.presenter ?? "", x.organ ?? org, x.committees.join(", "), DRAFT_STATUS_LABEL[x.status as keyof typeof DRAFT_STATUS_LABEL], x.resolution?.number ?? ""]);
    } else {
      head = ["Nr uchwały", "Tytuł", "Data podjęcia", "Organ", "Posiedzenie", "Projekt", "Publikacja"];
      rows = (await listResolutions(f)).map((x) => [x.number, x.title, d(x.adoptedAt), x.organ ?? org, x.meeting ? (x.meeting.number ? `${x.meeting.number} - ${x.meeting.name}` : x.meeting.name) : "", x.draft?.number ?? "", PUBLICATION_LABEL[x.publication] ?? x.publication]);
    }
    const title = drafts ? "Rejestr projektów uchwał" : "Rejestr uchwał";
    const fname = drafts ? "rejestr-projektow-uchwal" : "rejestr-uchwal";
    if (format === "xlsx") {
      const buf = await buildXlsx([{ name: drafts ? "Projekty" : "Uchwały", rows: [head, ...rows], colWidths: head.map((_, i) => (i === 1 ? 70 : 18)) }]);
      return new NextResponse(new Uint8Array(buf), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${fname}.xlsx"`, "Cache-Control": "private, no-store" } });
    }
    const line = { style: BorderStyle.SINGLE, size: 4, color: "000000" };
    const none = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
    const cell = (t: string, bold = false) => new TableCell({
      borders: { top: line, bottom: line, left: none, right: none },
      margins: { top: 60, bottom: 60, left: 80, right: 80 },
      children: [new Paragraph({ children: [new TextRun({ text: t, bold, font: FONT, size: 18 })] })],
    });
    const table = new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({ tableHeader: true, cantSplit: true, children: head.map((h) => cell(h, true)) }),
        ...rows.map((r) => new TableRow({ cantSplit: true, children: r.map((c) => cell(c)) })),
      ],
    });
    const doc = new Document({
      creator: "iOBRADY", title,
      styles: { default: { document: { run: { font: FONT, size: 20 } } } },
      sections: [{
        properties: { page: { size: { orientation: PageOrientation.LANDSCAPE }, margin: { top: 1000, bottom: 1000, left: 1000, right: 1000, footer: 500 } } },
        footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ children: [`${title} - strona `, PageNumber.CURRENT, " z ", PageNumber.TOTAL_PAGES], font: FONT, size: 16 })] })] }) },
        children: [
          new Paragraph({ children: [new TextRun({ text: org, font: FONT, size: 20 })] }),
          new Paragraph({ spacing: { after: 200 }, children: [new TextRun({ text: title, bold: true, font: FONT, size: 32 })] }),
          ...(rows.length ? [table] : [new Paragraph({ children: [new TextRun({ text: "Brak pozycji.", font: FONT })] })]),
        ],
      }],
    });
    const buf = await Packer.toBuffer(doc);
    return new NextResponse(new Uint8Array(buf), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "Content-Disposition": `attachment; filename="${fname}.docx"`, "Cache-Control": "private, no-store" } });
  });
}
