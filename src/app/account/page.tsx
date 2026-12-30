import { auth } from "@/lib/auth";
import { getFeatures } from "@/lib/features";
import { redirect } from "next/navigation";
import { ChangePasswordForm } from "@/components/ChangePasswordForm";
import { IconArrowLeft } from "@/components/ui/Icon";
import { VoteConfirmToggle } from "@/components/VoteConfirmToggle";
import { CalendarFeeds } from "@/components/CalendarFeeds";
import { NotificationPrefs } from "@/components/NotificationPrefs";
import { TwoFactorSettings } from "@/components/TwoFactorSettings";
import { NOTIFY_KINDS } from "@/lib/notificationMail";
import { canSeeInquiries } from "@/lib/inquiryAccess";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ "2fa"?: string }> }) {
  const sp = await searchParams;
  const session = await auth();
  if (!session?.user?.id) redirect("/");
  const forced = session.user.mustChangePassword;
  // Wymagane 2FA bez konfiguracji: tylko hasło i weryfikacja dwuetapowa (reszta zablokowana).
  const totpSetup = !!session.user.mustSetupTotp;
  const voter = session.user.role === "PARTICIPANT";
  const staff = voter || session.user.role === "OPERATOR";
  const [me, settings] = staff
    ? await Promise.all([
        prisma.user.findUnique({ where: { id: session.user.id }, select: { voteConfirm: true, email: true, notifyEmail: true, notifyDigest: true } }),
        prisma.settings.findUnique({ where: { id: "singleton" } }),
      ])
    : [null, null];
  // Rodzaje powiadomień dostępne danej osobie (interpelacje tylko przy dostępie do modułu).
  const features = await getFeatures();
  const inquiries = staff ? (session.user.role === "OPERATOR" ? features.inquiries : await canSeeInquiries(session.user.id)) : false;
  // Powiadomienia e-mail - moduł „Wysyłka”; rodzaje według włączonych modułów.
  const kinds = NOTIFY_KINDS.filter((k) => (k.key === "INQUIRY" ? inquiries : k.key === "INFO" ? voter && features.info : features.notices)).map((k) => ({ key: k.key, label: k.label }));

  return (
    <div className="container-fluid px-3 py-4 py-sm-5" style={{ maxWidth: 480 }}>
      <div className="card">
        <div className="card-body p-4">
          <h1 className="h4 mb-1">Konto</h1>
          <p className="small text-body-secondary mb-4" style={{ overflowWrap: "anywhere" }}>
            Zalogowano jako {session.user.email}
          </p>
          <h2 className="h6 mb-3">Zmiana hasła</h2>
          {forced && (
            <div className="alert alert-warning small py-2" role="alert">
              Hasło startowe trzeba zmienić przed dalszą pracą: wpisz je jako obecne hasło i ustaw własne. Do czasu zmiany pozostałe funkcje są niedostępne.
            </div>
          )}
          <ChangePasswordForm redirectAfter={forced ? "/" : undefined} />
        </div>
        {!forced && (
          <div className="card-body p-4 border-top" id="2fa">
            <h2 className="h6 mb-3">Weryfikacja dwuetapowa</h2>
            <TwoFactorSettings prompt={totpSetup || sp["2fa"] === "1"} />
          </div>
        )}
        {!forced && !totpSetup && staff && features.calendar && (
          <div className="card-body p-4 border-top" id="kalendarz">
            <h2 className="h6 mb-3">Kalendarz posiedzeń</h2>
            <CalendarFeeds participant={voter} />
          </div>
        )}
        {staff && !forced && !totpSetup && features.dispatch && kinds.length > 0 && (
          <div className="card-body p-4 border-top">
            <h2 className="h6 mb-3">Powiadomienia</h2>
            <NotificationPrefs kinds={kinds} initial={me?.notifyEmail ?? []} initialDigest={!!me?.notifyDigest} hasEmail={!!me?.email} />
          </div>
        )}
        {voter && !forced && !totpSetup && (
          <div className="card-body p-4 border-top">
            <h2 className="h6 mb-3">Głosowanie</h2>
            <VoteConfirmToggle initial={!!me?.voteConfirm} forced={!!settings?.voteConfirmAll} />
          </div>
        )}
        {!forced && (
          <div className="card-footer">
            <a href="/" className="btn btn-sm d-inline-flex align-items-center gap-1"><IconArrowLeft size={14} /> Powrót</a>
          </div>
        )}
      </div>
    </div>
  );
}
