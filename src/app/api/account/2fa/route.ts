import { NextResponse } from "next/server";
import { z } from "zod";
import bcrypt from "bcryptjs";
import QRCode from "qrcode";
import { auth, TOTP_CONTEXT } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { encryptSecret, decryptSecret } from "@/lib/secretBox";
import { newRecoveryCodes, newTotpSecret, otpauthUri, recoveryHash, verifyTotp } from "@/lib/totp";
import { refreshUserSessionsCache } from "@/lib/sessions";
import { validationError } from "@/lib/http";
import { isLoginBlocked, recordLoginAttempt } from "@/lib/loginThrottle";
import { clientIp } from "@/lib/clientIp";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("confirm"), code: z.string().max(20) }),
  z.object({ action: z.literal("recovery"), code: z.string().max(20) }),
  z.object({ action: z.literal("disable"), code: z.string().max(20), password: z.string().min(1).max(200) }),
]);

async function required(user: { role: string; totpRequired: boolean }) {
  if (user.totpRequired) return true;
  if (user.role !== "OPERATOR") return false;
  return !!(await prisma.settings.findUnique({ where: { id: "singleton" }, select: { totpRequiredOperators: true } }))?.totpRequiredOperators;
}

/** GET - stan weryfikacji dwuetapowej własnego konta. */
export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return new NextResponse("Unauthorized", { status: 401 });
  const u = await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true, totpEnabledAt: true, totpRequired: true, totpRecovery: true } });
  if (!u) return new NextResponse("Not found", { status: 404 });
  return NextResponse.json({ enabled: !!u.totpEnabledAt, enabledAt: u.totpEnabledAt, required: await required(u), recoveryLeft: u.totpRecovery.length });
}

/**
 * POST - start (nowy sekret do zeskanowania), confirm (pierwszy kod włącza 2FA i zwraca kody
 * odzyskiwania - pokazywane jeden raz), recovery (nowe kody po podaniu kodu), disable (hasło + kod;
 * niedostępne, gdy 2FA jest wymagane).
 */
export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return new NextResponse("Unauthorized", { status: 401 });
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return validationError(parsed.error);
  const d = parsed.data;
  const u = await prisma.user.findUnique({ where: { id: session.user.id } });
  if (!u) return new NextResponse("Not found", { status: 404 });
  const ip = clientIp(req.headers);
  // Kody podawane tutaj podlegają tym samym limitom prób co logowanie.
  if (d.action !== "start" && (await isLoginBlocked(u.email, ip))) return new NextResponse("Zbyt wiele nieudanych prób. Spróbuj ponownie za kilka minut.", { status: 429 });

  if (d.action === "start") {
    if (u.totpEnabledAt) return new NextResponse("Weryfikacja dwuetapowa jest już włączona.", { status: 409 });
    const secret = newTotpSecret();
    await prisma.user.update({ where: { id: u.id }, data: { totpPendingSecret: encryptSecret(secret, TOTP_CONTEXT) } });
    const s = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { organizationName: true } });
    const uri = otpauthUri(u.email, s?.organizationName ? `iOBRADY ${s.organizationName}`.slice(0, 60) : "iOBRADY", secret);
    const qr = await QRCode.toString(uri, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    return NextResponse.json({ secret, uri, qr });
  }

  if (d.action === "confirm") {
    if (u.totpEnabledAt) return new NextResponse("Weryfikacja dwuetapowa jest już włączona.", { status: 409 });
    if (!u.totpPendingSecret) return new NextResponse("Najpierw rozpocznij konfigurację.", { status: 400 });
    const secret = decryptSecret(u.totpPendingSecret, TOTP_CONTEXT);
    const step = verifyTotp(secret, d.code, null);
    if (step == null) { await recordLoginAttempt(u.email, ip, false); return new NextResponse("Nieprawidłowy kod. Sprawdź czas w telefonie i spróbuj ponownie.", { status: 400 }); }
    const codes = newRecoveryCodes();
    await prisma.user.update({ where: { id: u.id }, data: { totpSecret: u.totpPendingSecret, totpPendingSecret: null, totpEnabledAt: new Date(), totpLastStep: step, totpRecovery: codes.map(recoveryHash) } });
    await refreshUserSessionsCache(u.id);
    await audit({ action: "TOTP_CHANGED", description: "Włączono weryfikację dwuetapową", userId: u.id });
    return NextResponse.json({ ok: true, recoveryCodes: codes });
  }

  // Pozostałe akcje wymagają włączonego 2FA i aktualnego kodu z aplikacji.
  if (!u.totpEnabledAt || !u.totpSecret) return new NextResponse("Weryfikacja dwuetapowa nie jest włączona.", { status: 400 });
  const step = verifyTotp(decryptSecret(u.totpSecret, TOTP_CONTEXT), d.code, u.totpLastStep);
  if (step == null) { await recordLoginAttempt(u.email, ip, false); return new NextResponse("Nieprawidłowy kod.", { status: 400 }); }
  await prisma.user.update({ where: { id: u.id }, data: { totpLastStep: step } });

  if (d.action === "recovery") {
    const codes = newRecoveryCodes();
    await prisma.user.update({ where: { id: u.id }, data: { totpRecovery: codes.map(recoveryHash) } });
    await audit({ action: "TOTP_CHANGED", description: "Utworzono nowe kody odzyskiwania 2FA", userId: u.id });
    return NextResponse.json({ ok: true, recoveryCodes: codes });
  }

  // disable
  if (await required(u)) return new NextResponse("Weryfikacja dwuetapowa jest wymagana dla tego konta.", { status: 409 });
  if (!(await bcrypt.compare(d.password, u.passwordHash))) { await recordLoginAttempt(u.email, ip, false); return new NextResponse("Nieprawidłowe hasło.", { status: 400 }); }
  await prisma.user.update({ where: { id: u.id }, data: { totpSecret: null, totpPendingSecret: null, totpEnabledAt: null, totpLastStep: null, totpRecovery: [] } });
  await refreshUserSessionsCache(u.id);
  await audit({ action: "TOTP_CHANGED", description: "Wyłączono weryfikację dwuetapową", userId: u.id });
  return NextResponse.json({ ok: true });
}
