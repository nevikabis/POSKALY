import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Two-factor sign-in policy, sourced from Settings → Security.
 *
 * The one switch decides whether self-service enrolment is *offered* on the
 * profile page. An account that enrols gets the code step at sign-in;
 * everyone else signs in with their password alone, and turning the switch
 * off hides the card without un-enrolling anyone (the code step still
 * protects an account that already set it up).
 *
 * A role may require it (roles review 13, `Role.requireTwoFactor`): its
 * holders who have not set it up are sent to /setup-two-factor and can do
 * nothing else until it is done (lib/access/page-guard.ts, lib/api/handler.ts),
 * and they cannot turn it off. The Owner is never required.
 */
export interface TwoFactorPolicy {
  /** Master switch. When false, enrolment is offered to nobody. */
  enabled: boolean;
}

export async function getTwoFactorPolicy(): Promise<TwoFactorPolicy> {
  const settings = await getSettingsLean();
  return { enabled: Boolean(settings.security?.twoFactorEnabled) };
}

/** Whether the profile page shows the enrolment card to this account. */
export function isTwoFactorAvailableForUser(
  user: { twoFactorEnabled?: boolean | null; twoFactorRequired?: boolean | null },
  policy: TwoFactorPolicy,
): boolean {
  // Already enrolled: always shown, so it can be managed or turned off.
  if (user.twoFactorEnabled) return true;
  // Roles review 13: a role that requires it opens enrolment whatever the switch says.
  if (user.twoFactorRequired) return true;
  return policy.enabled;
}

/**
 * Roles review 13: a role may require two-step verification. Its holders
 * then cannot turn it off; everyone else (the Owner included) still chooses.
 */
export function mayTurnOffTwoFactor(user: { twoFactorRequired?: boolean | null }): boolean {
  return user.twoFactorRequired !== true;
}
