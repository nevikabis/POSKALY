import { createHmac } from "crypto";
import type { SettingsData } from "@/lib/settings/settings-types";
import { resolveSmtpConfig, resolveSmtpFromEmail } from "@/lib/settings/credentials";

export function getSmtpConfigurationFingerprint(
  settings: Pick<SettingsData, "email">,
): string | null {
  const config = resolveSmtpConfig(settings);
  if (!config) return null;

  const signingKey =
    process.env.BETTER_AUTH_SECRET ||
    process.env.AUTH_SECRET ||
    process.env.NEXTAUTH_SECRET;
  if (!signingKey) return null;

  const payload = JSON.stringify({
    host: config.host.trim().toLowerCase(),
    port: config.port,
    secure: config.secure,
    user: config.auth.user.trim().toLowerCase(),
    password: config.auth.pass,
    from: resolveSmtpFromEmail(settings)?.trim().toLowerCase() || "",
  });

  return createHmac("sha256", signingKey).update(payload).digest("hex");
}
