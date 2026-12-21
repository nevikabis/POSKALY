"use client";

import { CalendarRange } from "@/components/icons/i/calendar-range";
import { Inbox } from "@/components/icons/i/inbox";
import { ListChecks } from "@/components/icons/i/list-checks";
import { PartyPopper } from "@/components/icons/i/party-popper";
import { Scale } from "@/components/icons/i/scale";
import { HrTabs, type HrTab } from "@/components/hr/hr-tabs";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { Skeleton } from "@/components/ui/skeleton";
import { hasPermission } from "@/lib/access/permissions";
import { HolidaysTab } from "./holidays-tab";
import { LeaveBalancesTab } from "./leave-balances-tab";
import { LeaveCalendarTab } from "./leave-calendar-tab";
import { LeaveRequestsTab } from "./leave-requests-tab";
import { LeaveTypesTab } from "./leave-types-tab";
import { useLeaveSetup, useLeaveText } from "./leave-ui";

/**
 * HR → Leave (docs/HRM_PLAN.md §4.6): requests, balances, the month's
 * calendar, the leave types and the holidays. Everyone with `hr.view` reads
 * them; `hr.manage_leave` enters, approves, refuses and cancels leave,
 * changes balances, types and holidays. The server keeps a viewer kept to
 * some branches to their own people.
 */
export function LeaveContent({ permissions }: HrContentProps) {
  const text = useLeaveText();
  const { tSafe } = text;
  const { setup, error, reload } = useLeaveSetup();
  const canManage = hasPermission(permissions, "hr.manage_leave");

  if (!setup) {
    return error ? <p className="text-sm text-rose-600">{text.error(error)}</p> : <Skeleton className="h-64 w-full" />;
  }
  const tabs: HrTab[] = [
    { key: "requests", label: tSafe("hr.leave.tabs.requests", "Requests"), icon: Inbox, content: <LeaveRequestsTab setup={setup} canManage={canManage} /> },
    { key: "balances", label: tSafe("hr.leave.tabs.balances", "Balances"), icon: Scale, content: <LeaveBalancesTab setup={setup} canManage={canManage} /> },
    { key: "calendar", label: tSafe("hr.leave.tabs.calendar", "Calendar"), icon: CalendarRange, content: <LeaveCalendarTab setup={setup} /> },
    { key: "types", label: tSafe("hr.leave.tabs.types", "Types"), icon: ListChecks, content: <LeaveTypesTab setup={setup} canManage={canManage} onChanged={() => void reload()} /> },
    { key: "holidays", label: tSafe("hr.leave.tabs.holidays", "Holidays"), icon: PartyPopper, content: <HolidaysTab setup={setup} canManage={canManage} /> },
  ];
  // Drawn after the setup loads, so on the client: the open tab comes back from the address.
  return <HrTabs testId="hr-leave" tabs={tabs} initialTab={new URLSearchParams(window.location.search).get("tab") ?? undefined} />;
}

