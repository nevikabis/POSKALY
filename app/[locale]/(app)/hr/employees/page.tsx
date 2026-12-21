import { setRequestLocale } from "next-intl/server";
import { EmployeesContent } from "@/components/hr/employees/employees-content";
import { HrOff } from "@/components/hr/hr-off";
import { HrPageShell } from "@/components/hr/hr-page-shell";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { hrOn } from "@/lib/hr/hr-switch";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** HR → Employees (docs/HRM_PLAN.md §4.0): everyone who works here, with or without a login (W1-A). While HR is switched off it says so (P37). */
export default async function HrEmployeesPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "hr.view");
  const permissions = session.user.permissions;
  if (!(await hrOn())) return <HrOff locale={locale} canSwitchOn={hasPermission(permissions, "settings.hr")} />;
  return (
    <HrPageShell page="employees">
      <EmployeesContent permissions={permissions} />
    </HrPageShell>
  );
}
