import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { ClaimsContent } from "@/components/hr/claims/claims-content";
import { HrOff } from "@/components/hr/hr-off";
import { HrPageShell } from "@/components/hr/hr-page-shell";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { hrPageOn } from "@/lib/hr/hr-features";
import { hrFeaturesOn, hrOn } from "@/lib/hr/hr-switch";
import { getSettingsLean } from "@/lib/settings/settings-store";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * HR → Claims (§4.18): expense claims, and claims made for someone without a login
 * (docs/HRM2_PLAN.md). Only while its feature is switched on in Settings → HR:
 * off, the page is not there. While HR is switched off it says so (P37). W0
 * made the page; W2-B builds what it shows.
 */
export default async function HrClaimsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "hr.view");
  const permissions = session.user.permissions;
  if (!(await hrOn())) return <HrOff locale={locale} canSwitchOn={hasPermission(permissions, "settings.hr")} />;
  const settings = await getSettingsLean();
  if (!hrPageOn(settings.hr, "claims")) notFound();
  return (
    <HrPageShell page="claims">
      <ClaimsContent permissions={permissions} features={await hrFeaturesOn(settings)} />
    </HrPageShell>
  );
}
