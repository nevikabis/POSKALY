import { setRequestLocale } from "next-intl/server";
import { AttendanceTabs } from "@/components/hr/attendance/attendance-tabs";
import { HrOff } from "@/components/hr/hr-off";
import { HrPageShell } from "@/components/hr/hr-page-shell";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { hrOn } from "@/lib/hr/hr-switch";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ tab?: string }>;
}

/** HR → Attendance (§4.0): who is in today, and the timesheets (W2-A). While HR is switched off it says so (P37). */
export default async function HrAttendancePage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "hr.view");
  const permissions = session.user.permissions;
  if (!(await hrOn())) return <HrOff locale={locale} canSwitchOn={hasPermission(permissions, "settings.hr")} />;
  const { tab } = await searchParams;
  return (
    <HrPageShell page="attendance">
      <AttendanceTabs permissions={permissions} initialTab={tab} />
    </HrPageShell>
  );
}
