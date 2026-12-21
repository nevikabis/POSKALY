import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { ApprovalsContent } from "@/components/hr/approvals/approvals-content";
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
 * HR → Approvals (Q29): the approval steps waiting for the viewer. hr.view opens it, since a team's manager of record decides there (Q5)
 * (docs/HRM2_PLAN.md). Only while its feature is switched on in Settings → HR:
 * off, the page is not there. While HR is switched off it says so (P37). W0
 * made the page; W1-A builds what it shows.
 */
export default async function HrApprovalsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "hr.view");
  const permissions = session.user.permissions;
  if (!(await hrOn())) return <HrOff locale={locale} canSwitchOn={hasPermission(permissions, "settings.hr")} />;
  const settings = await getSettingsLean();
  if (!hrPageOn(settings.hr, "approvals")) notFound();
  return (
    <HrPageShell page="approvals">
      <ApprovalsContent permissions={permissions} features={await hrFeaturesOn(settings)} />
    </HrPageShell>
  );
}
