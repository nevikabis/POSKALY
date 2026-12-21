import { setRequestLocale } from "next-intl/server";
import { LeaveContent } from "@/components/hr/leave/leave-content";
import { HrOff } from "@/components/hr/hr-off";
import { HrPageShell } from "@/components/hr/hr-page-shell";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { hrOn } from "@/lib/hr/hr-switch";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** HR → Leave (§4.6): requests, balances, the calendar, leave types and holidays (W1-C). While HR is switched off it says so (P37). */
export default async function HrLeavePage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "hr.view");
  const permissions = session.user.permissions;
  if (!(await hrOn())) return <HrOff locale={locale} canSwitchOn={hasPermission(permissions, "settings.hr")} />;
  return (
    <HrPageShell page="leave">
      <LeaveContent permissions={permissions} />
    </HrPageShell>
  );
}
