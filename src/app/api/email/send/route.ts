import { featureGate } from "@/lib/features";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { MailNotConfiguredError, sendMail } from "@/lib/mail";
import { mailAddressOf } from "@/lib/login";
import { meetingAdHocEmail } from "@/lib/mailTemplates";
import { NextResponse } from "next/server";
import { z } from "zod";
import { validationError } from "@/lib/http";
import { safeErrorText } from "@/lib/logSafe";

const schema = z.object({
  userIds: z.array(z.string().max(64)).min(1).max(5000),
  subject: z.string().min(1).max(200),
  body: z.string().min(1).max(10000),
});

/** POST /api/email/send - dowolna wiadomość do wybranych użytkowników, niezwiązana z posiedzeniem. */
export async function POST(req: Request) {
  const gate = await featureGate("POST", "dispatch"); if (gate) return gate;
  const session = await auth();
  if (!session || session.user.role !== "OPERATOR") return new NextResponse("Unauthorized", { status: 401 });

  const body = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(body);
  if (!parsed.success) return validationError(parsed.error);
  const d = parsed.data;

  const [settings, users] = await Promise.all([
    prisma.settings.findUnique({ where: { id: "singleton" } }),
    prisma.user.findMany({ where: { id: { in: d.userIds } }, select: { email: true, contactEmail: true } }),
  ]);
  if (users.length === 0) return new NextResponse("Brak odbiorców", { status: 400 });
  const withAddress = users.map(mailAddressOf).filter((a): a is string => !!a);
  if (withAddress.length === 0) return new NextResponse("Wybrane osoby nie mają adresu e-mail.", { status: 400 });

  const { subject, html } = meetingAdHocEmail({
    orgName: settings?.organizationName ?? "iOBRADY",
    subject: d.subject, bodyText: d.body,
  });

  try {
    await sendMail({ to: withAddress, subject, html, kind: "custom", sentByUserId: session.user.id });
  } catch (e) {
    // Szczegóły błędu SMTP tylko w logu i EmailLog (diagnostyka: Ustawienia -> test e-mail).
    console.error(`[mail] ${safeErrorText(e)}`);
    return new NextResponse(e instanceof MailNotConfiguredError ? e.message : "Nie udało się wysłać wiadomości. Sprawdź konfigurację SMTP (Ustawienia - test e-mail).", { status: 400 });
  }

  return NextResponse.json({ ok: true, count: withAddress.length, skipped: users.length - withAddress.length });
}
