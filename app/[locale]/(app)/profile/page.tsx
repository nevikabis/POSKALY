import { getTranslations } from "next-intl/server";
import { requireOwnAccount } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { MEDIA_UPLOAD_PERMISSIONS } from "@/lib/storage/media-access";
import { roleDisplayName } from "@/lib/access/role-presets";
import { getActivePasswordPolicy } from "@/lib/auth/auth";
import { getTwoFactorPolicy, isTwoFactorAvailableForUser } from "@/lib/auth/two-factor-policy";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { PROFILE_DEMO_MODE_MESSAGE } from "@/lib/demo-mode-shared";
import { hasPosPin } from "@/lib/pos/operator";
import { employeeOfUser } from "@/lib/hr/employee-core";
import { hrOn } from "@/lib/hr/hr-switch";
import { ownPhoneContact } from "@/lib/access/own-phone";
import { smsRecoveryReady } from "@/lib/auth/access-channels";
import { ProfileContent } from "./profile-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * The signed-in person's own page: their name, password, authenticator,
 * register PIN (when they work the till) and other sessions. Every account
 * may open it — the header's menu links here — whatever its role holds.
 */
export default async function ProfilePage({ params }: PageProps) {
  const { locale } = await params;
  const session = await requireOwnAccount(locale);
  const user = session.user;
  const worksTill = user.isOwner || hasPermission(user.permissions, "pos.access");
  // HRM P9: while HR is on, the PIN is also the time clock's, for everyone with an HR file.
  const timeClock = await hrOn();
  const clockOnly = !worksTill && timeClock && Boolean(await employeeOfUser(user.id));
  const [policy, t, hasPin, contact, passwordPolicy] = await Promise.all([
    getTwoFactorPolicy(),
    getTranslations(),
    worksTill || clockOnly ? hasPosPin(user.id) : Promise.resolve(false),
    // N1: the number text notifications go to.
    // G8: and whether it is the proved recovery number.
    ownPhoneContact(user.id),
    // G5: the rules a new password must meet, for the checklist under it.
    getActivePasswordPolicy(),
  ]);

  return (
    <ProfileContent
      user={{
        name: user.name,
        email: user.email,
        image: user.image ?? null,
        // Whether the photo picker's library may upload new files into it.
        canUploadMedia: user.isOwner || MEDIA_UPLOAD_PERMISSIONS.some((permission) => hasPermission(user.permissions, permission)),
        // Roles review 2: a preset never renamed reads in the viewer's language.
        // Roles review 20: the extra roles after the main one ("Cashier + Stock Keeper").
        roleName: user.roleName
          ? [{ name: user.roleName, slug: user.roleSlug }, ...(user.extraRoles ?? [])]
              .map((role) => roleDisplayName(role, (key, fallback) => (t.has(key) ? t(key as never) : fallback)))
              .join(" + ")
          : user.isOwner
            ? t("team.owner")
            : "",
        isOwner: user.isOwner,
        twoFactorEnabled: Boolean(user.twoFactorEnabled),
        // Roles review 13: a role that requires it keeps it on.
        twoFactorRequired: Boolean(user.twoFactorRequired),
        phone: contact?.phone ?? null,
        phoneVerified: Boolean(contact?.phone && contact.phoneVerified === contact.phone),
      }}
      smsRecovery={await smsRecoveryReady()}
      register={worksTill || clockOnly ? { hasPin, timeClock, clockOnly } : null}
      twoFactorAvailable={isTwoFactorAvailableForUser(user, policy)}
      passwordPolicy={passwordPolicy}
      demoMode={{ enabled: isDemoModeEnabled(), message: PROFILE_DEMO_MODE_MESSAGE }}
    />
  );
}
