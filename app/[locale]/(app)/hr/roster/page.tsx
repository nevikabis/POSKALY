import { setRequestLocale } from "next-intl/server";
import { RosterContent } from "@/components/hr/roster/roster-content";
import { HrOff } from "@/components/hr/hr-off";
import { HrPageShell } from "@/components/hr/hr-page-shell";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { hrFeaturesOn, hrOn } from "@/lib/hr/hr-switch";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** HR → Roster (§4.5): a branch's week of shifts; changing it needs hr.manage_roster (W1-F). While HR is switched off it says so (P37). */
export default async function HrRosterPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "hr.view");
  const permissions = session.user.permissions;
  if (!(await hrOn())) return <HrOff locale={locale} canSwitchOn={hasPermission(permissions, "settings.hr")} />;
  return (
    <HrPageShell page="roster">
      <RosterContent permissions={permissions} features={await hrFeaturesOn()} />
    </HrPageShell>
  );
}
