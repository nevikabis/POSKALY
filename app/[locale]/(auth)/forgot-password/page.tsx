import {
  redirectSignedInVisitor,
  type GuestPageProps,
} from "@/lib/auth/post-login-destination";
import { passwordRecoveryOptions } from "@/lib/auth/access-channels";
import { ForgotPasswordPageClient } from "./forgot-password-content";

export default async function ForgotPasswordPage(props: GuestPageProps) {
  await redirectSignedInVisitor(props);

  // Yes/no per way back in and nothing else of the settings: with neither set
  // up the page explains who can help instead of offering a link that never comes.
  // G8: a code by text to a verified number, when switched on and SMS is proved.
  const { byEmail, bySms, defaultCountry } = await passwordRecoveryOptions();

  return (
    <ForgotPasswordPageClient
      passwordResetByEmail={byEmail}
      passwordResetBySms={bySms}
      defaultCountry={defaultCountry}
    />
  );
}
