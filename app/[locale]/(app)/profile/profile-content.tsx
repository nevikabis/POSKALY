"use client";

import { useTranslations } from "next-intl";
import { ChangePasswordCard } from "@/components/account/change-password-card";
import { ProfileNameCard } from "@/components/account/profile-name-card";
import { ProfilePhoneCard } from "@/components/account/profile-phone-card";
import { RegisterPinCard } from "@/components/account/register-pin-card";
import { RevokeSessionsCard } from "@/components/account/revoke-sessions-card";
import { TwoFactorManagementCard } from "@/components/account/two-factor-management-card";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { DemoModeState } from "@/lib/demo-mode-shared";
import type { PasswordPolicy } from "@/lib/auth/password-rules";

export function ProfileContent({
  user,
  register,
  twoFactorAvailable,
  passwordPolicy,
  demoMode,
  smsRecovery = false,
}: {
  user: { name: string; email: string; roleName: string; isOwner: boolean; twoFactorEnabled: boolean; twoFactorRequired?: boolean; image?: string | null; canUploadMedia?: boolean; phone?: string | null; phoneVerified?: boolean };
  /** G8: "Forgot password?" offers a code by text, so the number can be proved for it. */
  smsRecovery?: boolean;
  /**
   * Null for someone who does not work the till: no PIN to set. While HR is on
   * (docs/HRM_PLAN.md P9) the PIN is also the time clock's (`timeClock`), and
   * someone with an HR file but no till gets it for the clock alone (`clockOnly`).
   */
  register: { hasPin: boolean; timeClock?: boolean; clockOnly?: boolean } | null;
  twoFactorAvailable: boolean;
  /** The store's password rules (G5); the defaults when left out. */
  passwordPolicy?: PasswordPolicy;
  demoMode: DemoModeState;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <PageShell width="form">
      <PageHeader
        title={tSafe("profile.title", "Your profile")}
        description={tSafe("profile.subtitle", "Your account, your password and the devices signed in as you.")}
      />

      <ProfileNameCard
        user={user}
        disabled={demoMode.enabled}
        disabledMessage={demoMode.enabled ? demoMode.message : undefined}
      />
      {/* N1: where the person's text notifications go. */}
      <ProfilePhoneCard
        phone={user.phone ?? null}
        verified={Boolean(user.phoneVerified)}
        recovery={smsRecovery ? { ownerNeedsTwoFactor: user.isOwner && !user.twoFactorEnabled } : null}
        disabled={demoMode.enabled}
        disabledMessage={demoMode.enabled ? demoMode.message : undefined}
      />
      <ChangePasswordCard
        demoMode={demoMode}
        passwordPolicy={passwordPolicy}
        user={{ email: user.email, name: user.name }}
      />
      <TwoFactorManagementCard
        twoFactorEnabled={user.twoFactorEnabled}
        available={twoFactorAvailable}
        requiredByRole={user.twoFactorRequired}
        disabled={demoMode.enabled}
        disabledMessage={demoMode.enabled ? demoMode.message : undefined}
      />
      {register ? (
        <RegisterPinCard
          hasPin={register.hasPin}
          timeClock={register.timeClock}
          clockOnly={register.clockOnly}
          disabled={demoMode.enabled}
          disabledMessage={demoMode.enabled ? demoMode.message : undefined}
        />
      ) : null}
      <RevokeSessionsCard />
    </PageShell>
  );
}
