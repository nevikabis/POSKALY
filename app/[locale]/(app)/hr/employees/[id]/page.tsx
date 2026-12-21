import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { EmployeeFile } from "@/components/hr/employee/employee-file";
import { HrOff } from "@/components/hr/hr-off";
import { HrPageShell } from "@/components/hr/hr-page-shell";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { hrFeaturesOn, hrOn } from "@/lib/hr/hr-switch";
import { isValidId } from "@/lib/ids";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ tab?: string }>;
}

/**
 * One employee's HR file (§4.2, P4): its tabs read the file through their own
 * APIs, which keep a branch-bound viewer to their branches and strip what the
 * viewer may not see. While HR is switched off it says so (P37).
 */
export default async function HrEmployeePage({ params, searchParams }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "hr.view");
  const permissions = session.user.permissions;
  if (!(await hrOn())) return <HrOff locale={locale} canSwitchOn={hasPermission(permissions, "settings.hr")} />;
  if (!isValidId(id)) notFound();
  const { tab } = await searchParams;
  return (
    <HrPageShell page="employee" bare>
      <EmployeeFile employeeId={id} permissions={permissions} features={await hrFeaturesOn()} initialTab={tab} />
    </HrPageShell>
  );
}
