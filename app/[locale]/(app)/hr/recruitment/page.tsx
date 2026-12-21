import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { RecruitmentContent } from "@/components/hr/recruitment/recruitment-content";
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
 * HR → Recruitment (§4.15, E4): openings, candidates and the pipeline, from inside only
 * (docs/HRM2_PLAN.md). Only while its feature is switched on in Settings → HR:
 * off, the page is not there. While HR is switched off it says so (P37). W0
 * made the page; W2-E builds what it shows.
 */
export default async function HrRecruitmentPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "hr.manage_recruitment");
  const permissions = session.user.permissions;
  if (!(await hrOn())) return <HrOff locale={locale} canSwitchOn={hasPermission(permissions, "settings.hr")} />;
  const settings = await getSettingsLean();
  if (!hrPageOn(settings.hr, "recruitment")) notFound();
  return (
    <HrPageShell page="recruitment">
      <RecruitmentContent permissions={permissions} features={await hrFeaturesOn(settings)} />
    </HrPageShell>
  );
}
