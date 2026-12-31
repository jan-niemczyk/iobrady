import { getFeatures, pendingDisables } from "@/lib/features";
import { prisma } from "@/lib/db";
import { SettingsForm } from "@/components/operator/SettingsForm";
import { ChangePasswordForm } from "@/components/ChangePasswordForm";
import { MaintenanceStatus } from "@/components/operator/MaintenanceStatus";
import { PageContainer, PageHeader } from "@/components/operator/ui";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const s = await prisma.settings.upsert({
    where: { id: "singleton" },
    create: { id: "singleton" },
    update: {},
  });

  return (
    <PageContainer size="md">
      <PageHeader
        kicker="Konfiguracja"
        title="Ustawienia globalne"
      />
      <SettingsForm features={{ features: await getFeatures(), pending: await pendingDisables() }} initial={{
        organizationName: s.organizationName,
        groupsEnabled: s.groupsEnabled,
        defaultQuorumRule: s.defaultQuorumRule,
        defaultQuorumValue: s.defaultQuorumValue,
        defaultMajorityKind: s.defaultMajorityKind,
        defaultMajorityBase: s.defaultMajorityBase,
        defaultAttendanceMode: s.defaultAttendanceMode,
        defaultVoteVisibility: s.defaultVoteVisibility,
        sessionIdleMinutes: s.sessionIdleMinutes,
        totpRequiredOperators: s.totpRequiredOperators,
        logoutParticipantsOnMeetingClose: s.logoutParticipantsOnMeetingClose,
        retentionAuditDays: s.retentionAuditDays,
        attendanceLateToleranceMin: s.attendanceLateToleranceMin,
        attendanceEarlyToleranceMin: s.attendanceEarlyToleranceMin,
        currentTermLabel: s.currentTermLabel,
        inquiriesPublicArchive: s.inquiriesPublicArchive,
        inquiryNumberScope: s.inquiryNumberScope,
        inquiryDueRules: (s.inquiryDueRules ?? null) as never,
        draftNumberPattern: s.draftNumberPattern,
        draftNumberScope: s.draftNumberScope,
        resolutionNumberPattern: s.resolutionNumberPattern,
        resolutionNumberScope: s.resolutionNumberScope,
        retentionLoginDays: s.retentionLoginDays,
        retentionEmailLogDays: s.retentionEmailLogDays,
        presentationFont: s.presentationFont,
        printFont: s.printFont,
        presentationHeaderColor: s.presentationHeaderColor,
        presentationLogoUrl: s.presentationLogoUrl,
        presentationLogoLightUrl: s.presentationLogoLightUrl,
        boardBackgroundUrl: s.boardBackgroundUrl,
        boardLogoMode: s.boardLogoMode,
        boardLogoUrl: s.boardLogoUrl,
        boardText: s.boardText,
        boardOverlayOpacity: s.boardOverlayOpacity,
        boardColor: s.boardColor,
        boardFont: s.boardFont,
        firstVoteFinalOpen: s.firstVoteFinalOpen,
        voteConfirmAll: s.voteConfirmAll,
        deputyAutoMinutes: s.deputyAutoMinutes,
        firstVoteFinalSecret: s.firstVoteFinalSecret,
        autoCloseDelaySec: s.autoCloseDelaySec,
        openVoteWithoutQuorum: s.openVoteWithoutQuorum,
        defaultSpeechLimitSec: s.defaultSpeechLimitSec,
        defaultAdVocemLimitSec: s.defaultAdVocemLimitSec,
        defaultFormalMotionLimitSec: s.defaultFormalMotionLimitSec,
        autoAdHocOnFormalMotion: s.autoAdHocOnFormalMotion,
        speechOvertimeSound: s.speechOvertimeSound,
        overlayFont: s.overlayFont,
        overlayResultsMode: s.overlayResultsMode,
        overlayBoardTiming: s.overlayBoardTiming,
        overlayShowSpeechClock: s.overlayShowSpeechClock,
        defaultShowCastCount: s.defaultShowCastCount,
        roomPlanEnabled: s.roomPlanEnabled,
        defaultShowByName: s.defaultShowByName,
        defaultShowIndividualVotes: s.defaultShowIndividualVotes,
        colorItemBar: s.colorItemBar,
        colorSpeakerBar: s.colorSpeakerBar,
        colorVoteBar: s.colorVoteBar,
        colorSessionBar: s.colorSessionBar,
        defaultMaterialsVisibleToParticipants: s.defaultMaterialsVisibleToParticipants,
        defaultMaterialsPublic: s.defaultMaterialsPublic,
        smtpHost: s.smtpHost,
        smtpPort: s.smtpPort,
        smtpSecure: s.smtpSecure,
        smtpUser: s.smtpUser,
        smtpPasswordSet: !!s.smtpPassword,
        smtpFrom: s.smtpFrom,
      }} securityExtra={<>
        <MaintenanceStatus />
        <section className="card mt-4">
          <div className="card-header"><h2 className="card-title-text">Zmiana hasła</h2></div>
          <div className="card-body">
            <ChangePasswordForm />
          </div>
        </section>
      </>} />
    </PageContainer>
  );
}
