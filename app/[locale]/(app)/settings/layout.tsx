import { setRequestLocale } from "next-intl/server";
import { requirePermission } from "@/lib/access/page-guard";
import { mayChangeBusinessSettings } from "@/lib/access/scope";
import { SettingsShell } from "@/components/settings/settings-shell";
import { getSanitizedSettings } from "@/lib/settings/sanitize-settings";

interface LayoutProps {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}

/**
 * Settings opens for anyone holding any `settings.*` key, or
 * `marketing.manage` for Settings → Marketing (CRM P21); each page then asks
 * for its own section's key. The sidebar's settings menu shows only the
 * sections the account may open. An account limited to some branches reads
 * the business's settings but does not change them: they apply at every
 * branch (the settings API refuses it too).
 */
export default async function SettingsLayout({ children, params }: LayoutProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, ["settings.*", "marketing.manage"]);

  // Seed the client settings store server-side so every settings page renders
  // its real (dynamic) data on first paint — no client round-trip, no skeleton
  // flash. Falls back to the client fetch when this returns null.
  const initialSettings = await getSanitizedSettings(session.user.permissions);

  return (
    <SettingsShell initialSettings={initialSettings} branchLimited={!mayChangeBusinessSettings(session.user)}>
      {children}
    </SettingsShell>
  );
}
