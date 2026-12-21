import { setRequestLocale } from "next-intl/server";
import { PayRunDetail } from "@/components/hr/payroll/pay-run-detail";
import { HrOff } from "@/components/hr/hr-off";
import { HrPageShell } from "@/components/hr/hr-page-shell";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { hrFeaturesOn, hrOn } from "@/lib/hr/hr-switch";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** HR → Payroll → one pay run (§4.7, hr.view_pay): each person's pay, the warnings, the payments, payslips and files. While HR is switched off it says so (P37). */
export default async function HrPayRunPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "hr.view_pay");
  if (!(await hrOn())) return <HrOff locale={locale} canSwitchOn={hasPermission(session.user.permissions, "settings.hr")} />;
  return (
    <HrPageShell page="payroll">
      <PayRunDetail id={id} permissions={session.user.permissions} features={await hrFeaturesOn()} />
    </HrPageShell>
  );
}
