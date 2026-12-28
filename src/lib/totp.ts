import { createHmac, randomBytes, timingSafeEqual } from "crypto";

/** TOTP (RFC 6238): HMAC-SHA1, 30 s, 6 cyfr, tolerancja jednego kroku w obie strony. */
const STEP = 30;
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpCode(secret: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", base32Decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, "0");
}

export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / STEP);

/** Krok czasowy pasującego kodu albo null. Kroki nie nowsze niż ostatnio przyjęty są odrzucane. */
export function verifyTotp(secret: string, code: string, lastStep: number | null, now = Date.now()): number | null {
  const c = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  const cur = currentStep(now);
  for (const st of [cur - 1, cur, cur + 1]) {
    if (lastStep != null && st <= lastStep) continue;
    const exp = totpCode(secret, st);
    if (timingSafeEqual(Buffer.from(exp), Buffer.from(c))) return st;
  }
  return null;
}

export function otpauthUri(account: string, issuer: string, secret: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP}`;
}

function pepper(): string {
  const p = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!p) throw new Error("Brak AUTH_SECRET");
  return p;
}

/** Skrót kodu odzyskiwania (HMAC z sekretem aplikacji) - w bazie nie ma samych kodów. */
export function recoveryHash(code: string): string {
  return createHmac("sha256", pepper()).update("totp-recovery:" + code.toUpperCase().replace(/[^A-Z0-9]/g, "")).digest("hex");
}

/** 10 jednorazowych kodów odzyskiwania (format XXXXX-XXXXX). */
export function newRecoveryCodes(): string[] {
  return Array.from({ length: 10 }, () => {
    const s = base32Encode(randomBytes(7)).slice(0, 10);
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}
