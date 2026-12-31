import { featureGate } from "@/lib/features";
import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { guarded } from "@/lib/routeGuard";
import { requireOperator } from "@/lib/registers";
import { HttpError } from "@/lib/booth";
import { normalizeAgenda, normalizeContent, normalizeRecipients } from "@/lib/noticeText";
import { noticeValues } from "@/lib/notices";
import { logoFilePath } from "@/lib/noticeDocx";
import { buildNoticePdf } from "@/lib/noticePdf";
import { sendMail } from "@/lib/mail";
import { isEmailAddress } from "@/lib/login";
import { noticeEmail } from "@/lib/mailTemplates";
import { appOrigin, validationError } from "@/lib/http";
import { safeErrorText } from "@/lib/logSafe";

const schema = z.object({
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(10000),
  /** Tylko wybrani adresaci (np. ponowienie po błędzie); brak - wszyscy z adresem e-mail. */
  keys: z.array(z.string().max(80)).max(1000).optional(),
});

const slug = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").replace(/Ł/g, "L").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "dokument";

/**
 * POST - wysyłka zapisanej wersji zawiadomienia: dla każdego adresata z e-mailem osobny dokument
 * imienny (PDF w załączniku i pod odnośnikiem). Status zapisywany osobno: wygenerowano, wysłano,
 * błąd wysyłki. Adresaci z kontem dostają też powiadomienie w aplikacji.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await featureGate("POST", ["notices", "dispatch"]); if (gate) return gate;
  return guarded("notice-send", async () => {
    const session = await requireOperator();
    const { id } = await ctx.params;
    const parsed = schema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return validationError(parsed.error);
    const d = parsed.data;
    const n = await prisma.notice.findUnique({ where: { id }, include: { meeting: { select: { id: true, number: true, name: true } } } });
    if (!n) throw new HttpError(404, "Nie znaleziono zawiadomienia");
    const settings = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { smtpHost: true, organizationName: true, presentationLogoUrl: true } });
    if (!settings?.smtpHost) throw new HttpError(400, "Skonfiguruj SMTP w Ustawieniach, zanim wyślesz e-mail.");

    const all = normalizeRecipients(n.recipients).filter((r) => !d.keys || d.keys.includes(r.key));
    const targets = all.filter((r) => isEmailAddress(r.email));
    if (!targets.length) throw new HttpError(400, "Żaden z wybranych adresatów nie ma adresu e-mail.");
    const content = normalizeContent(n.content);
    const agenda = normalizeAgenda(n.agenda);
    const values = await noticeValues(n.meetingId, content);
    const logoPath = logoFilePath(settings.presentationLogoUrl);
    const origin = appOrigin(req);

    let sent = 0, failed = 0;
    const emailed = new Set<string>();
    for (const r of targets) {
      const pdf = await buildNoticePdf({ content, agenda, recipient: r, values, logoPath });
      const del = await prisma.noticeDelivery.create({
        data: { noticeId: id, recipientKey: r.key, name: r.name, email: r.email!, status: "GENERATED", token: randomBytes(24).toString("base64url"), subject: d.subject, pdf: new Uint8Array(pdf), sentById: session.user.id },
      });
      const { subject, html } = noticeEmail({ orgName: settings.organizationName || "iOBRADY", subject: d.subject, bodyText: d.body, link: `${origin}/api/notice-file/${del.token}` });
      try {
        await sendMail({ to: r.email!, subject, html, kind: "notice", meetingId: n.meetingId, sentByUserId: session.user.id,
          attachments: [{ filename: `zawiadomienie-${slug(n.meeting.number)}-${slug(r.name)}.pdf`, content: pdf, contentType: "application/pdf" }] });
        await prisma.noticeDelivery.update({ where: { id: del.id }, data: { status: "SENT", sentAt: new Date() } });
        sent++;
        if (r.source === "user") emailed.add(r.key.slice(5));
      } catch (e) {
        await prisma.noticeDelivery.update({ where: { id: del.id }, data: { status: "FAILED", error: safeErrorText(e).slice(0, 300) } });
        failed++;
      }
    }

    // Kanał w aplikacji: adresaci z kontem (także bez e-maila w zawiadomieniu). Gdy zawiadomienie
    // poszło e-mailem, powiadomienie nie jest wysyłane e-mailem drugi raz.
    const accounts = [...new Set(all.filter((r) => r.source === "user").map((r) => r.key.slice(5)))];
    const participants = accounts.length ? await prisma.user.findMany({ where: { id: { in: accounts }, active: true }, select: { id: true, role: true } }) : [];
    if (participants.length) {
      await prisma.notification.createMany({
        data: participants.map((u) => ({
          userId: u.id, kind: "MEETING", title: `Zawiadomienie: ${n.meeting.number} - ${n.meeting.name}`.slice(0, 300),
          link: u.role === "PARTICIPANT" ? `/session/posiedzenie/${n.meetingId}` : `/meetings/${n.meetingId}`,
          emailSkipped: emailed.has(u.id),
        })),
      });
    }
    await audit({ action: "NOTICE_SENT", description: `Wysłano zawiadomienie e-mailem: wysłano ${sent}, błąd ${failed}, bez adresu ${all.length - targets.length}`, meetingId: n.meetingId, userId: session.user.id, metadata: { noticeId: id, sent, failed, withoutEmail: all.length - targets.length } });
    return NextResponse.json({ ok: true, sent, failed, withoutEmail: all.length - targets.length });
  });
}
