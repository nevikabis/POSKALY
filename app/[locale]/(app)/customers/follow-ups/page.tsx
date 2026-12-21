import { setRequestLocale } from "next-intl/server";
import { FollowUpsContent } from "@/components/customers/tasks/follow-ups-content";
import { requirePermission } from "@/lib/access/page-guard";
import { scopeOf } from "@/lib/access/scope";
import { canAssignTasks, taskToday } from "@/lib/customers/customer-task-list";
import { listLocations } from "@/lib/locations/locations";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Customers → Follow-ups (docs/CRM_PLAN.md P48): the viewer's own follow-up
 * tasks (`customers.view`), and everyone's at their branches for whoever
 * gives tasks to others (`customers.edit`).
 */
export default async function CustomerFollowUpsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "customers.view");
  const [branches, today] = await Promise.all([listLocations(scopeOf(session.user), { includeInactive: false }), taskToday()]);
  return (
    <FollowUpsContent
      canAssign={canAssignTasks(session.user.permissions)}
      branches={branches.map((branch) => ({ id: branch.id, name: branch.name }))}
      initialToday={today}
    />
  );
}
