import { z } from "zod";

/**
 * Login konta: adres e-mail albo nazwa bez „@” (np. jkowalski, radny.07). Przechowywany w polu
 * User.email (unikalny, małymi literami). Wiadomości e-mail trafiają wyłącznie do loginów będących
 * adresami e-mail (sendMail pomija pozostałe).
 */
const NAME_RE = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
const emailCheck = z.string().email();

export function isEmailAddress(v: string | null | undefined): v is string {
  return !!v && v.includes("@") && emailCheck.safeParse(v).success;
}

export function isValidLogin(v: string): boolean {
  return v.includes("@") ? isEmailAddress(v) : NAME_RE.test(v);
}

export const LOGIN_RULE = "Login: adres e-mail albo nazwa z małych liter, cyfr, kropek, podkreśleń i myślników (do 64 znaków).";

export const loginSchema = z.string().trim().toLowerCase().min(1).max(254).refine(isValidLogin, LOGIN_RULE);

/** Adres do wysyłki wiadomości: osobny adres konta albo login, jeśli jest adresem e-mail. */
export function mailAddressOf(u: { email: string; contactEmail?: string | null }): string | null {
  if (isEmailAddress(u.contactEmail)) return u.contactEmail;
  return isEmailAddress(u.email) ? u.email : null;
}

/** Osobny adres do wiadomości (pusty = brak). */
export const contactEmailSchema = z.union([z.literal(""), z.string().trim().toLowerCase().max(254).email("Nieprawidłowy adres e-mail.")]).nullable().optional()
  .transform((v) => (v === undefined ? undefined : v ? v : null));
