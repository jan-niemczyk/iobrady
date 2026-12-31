import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import nodemailer from "nodemailer";
import { decryptSecret } from "@/lib/secretBox";
import { safeErrorText } from "@/lib/logSafe";
import { isEmailAddress } from "@/lib/login";

/** Kontekst szyfrowania hasła SMTP w bazie (lib/secretBox). */
export const SMTP_PASSWORD_CONTEXT = "settings.smtpPassword";

export class MailNotConfiguredError extends Error {
  constructor() { super("Skonfiguruj SMTP w Ustawieniach, zanim wyślesz e-mail."); }
}

/** Żaden odbiorca nie ma adresu e-mail (login konta bez „@”). */
export class NoEmailAddressError extends Error {
  constructor() { super("Brak adresu e-mail - login konta nie jest adresem e-mail."); }
}

/**
 * Wysyła e-mail, budując transport NA ŻĄDANIE z bieżącej konfiguracji w Settings (działa od razu
 * po zmianie w UI, bez restartu aplikacji). Zawsze zapisuje EmailLog + audit "EMAIL_SENT",
 * niezależnie od wyniku (success/error).
 */
export async function sendMail(params: {
  to: string | string[];
  subject: string;
  html: string;
  kind: "welcome" | "password_reset" | "meeting_adhoc" | "public_link" | "custom" | "notice" | "notification";
  meetingId?: string;
  sentByUserId?: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}) {
  const settings = await prisma.settings.findUnique({ where: { id: "singleton" } });
  // Loginy niebędące adresami e-mail są pomijane (lib/login).
  const recipients = (Array.isArray(params.to) ? params.to : [params.to]).filter(isEmailAddress);
  if (recipients.length === 0) throw new NoEmailAddressError();

  if (!settings?.smtpHost) {
    await logEmail({ ...params, recipients, success: false, error: "SMTP nieskonfigurowane" });
    throw new MailNotConfiguredError();
  }

  try {
    const transport = nodemailer.createTransport({
      host: settings.smtpHost,
      port: settings.smtpPort ?? 587,
      secure: settings.smtpSecure,
      auth: settings.smtpUser
        ? { user: settings.smtpUser, pass: settings.smtpPassword ? decryptSecret(settings.smtpPassword, SMTP_PASSWORD_CONTEXT) : "" }
        : undefined,
    });
    await transport.sendMail({
      from: settings.smtpFrom || settings.smtpUser || undefined,
      // Kilku odbiorców: ukryta kopia (BCC) - adresaci nie widzą swoich adresów.
      ...(recipients.length > 1 ? { bcc: recipients.join(", ") } : { to: recipients[0] }),
      subject: params.subject,
      html: params.html,
      ...(params.attachments?.length ? { attachments: params.attachments } : {}),
    });
    await logEmail({ ...params, recipients, success: true });
  } catch (e) {
    await logEmail({ ...params, recipients, success: false, error: safeErrorText(e) }); // H-05: bez adresów i treści
    throw e;
  }
}

async function logEmail(params: {
  subject: string; kind: string; meetingId?: string; sentByUserId?: string;
  recipients: string[]; success: boolean; error?: string;
}) {
  await prisma.emailLog.create({
    data: {
      subject: params.subject, kind: params.kind, meetingId: params.meetingId,
      sentByUserId: params.sentByUserId, recipientCount: params.recipients.length,
      success: params.success, error: params.error,
    },
  });
  await audit({
    action: "EMAIL_SENT",
    description: `E-mail (${params.kind}) do ${params.recipients.length} odbiorców${params.success ? "" : " - BŁĄD"}`,
    meetingId: params.meetingId, userId: params.sentByUserId,
    metadata: { subject: params.subject, success: params.success, error: params.error },
  });
}
