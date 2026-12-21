import { setRequestLocale } from "next-intl/server";
import { PayrollTabs } from "@/components/hr/payroll/payroll-tabs";
import { HrOff } from "@/components/hr/hr-off";
import { HrPageShell } from "@/components/hr/hr-page-shell";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { hrFeaturesOn, hrOn } from "@/lib/hr/hr-switch";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ tab?: string }>;
}

/** HR → Payroll (§4.7–4.9, hr.view_pay): pay runs, advances and commission rules. While HR is switched off it says so (P37). */
export default async function HrPayrollPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "hr.view_pay");
  const permissions = session.user.permissions;
  if (!(await hrOn())) return <HrOff locale={locale} canSwitchOn={hasPermission(permissions, "settings.hr")} />;
  const { tab } = await searchParams;
  return (
    <HrPageShell page="payroll">
      <PayrollTabs permissions={permissions} features={await hrFeaturesOn()} initialTab={tab} />
    </HrPageShell>
  );
}
