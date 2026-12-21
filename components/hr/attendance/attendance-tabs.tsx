"use client";

import { ClipboardCheck } from "@/components/icons/i/clipboard-check";
import { UserCheck } from "@/components/icons/i/user-check";
import { useTranslations } from "next-intl";
import { HrTabs } from "@/components/hr/hr-tabs";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { AttendanceTodayTab } from "./today-tab";
import { TimesheetsTab } from "./timesheets-tab";

/** HR → Attendance (§4.0): Today and Timesheets, both W2-A's. */
export function AttendanceTabs({ permissions, initialTab }: HrContentProps & { initialTab?: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <HrTabs
      testId="hr-attendance-tabs"
      initialTab={initialTab}
      tabs={[
        { key: "today", label: tSafe("hr.common.tabs.today", "Today"), icon: UserCheck, content: <AttendanceTodayTab permissions={permissions} /> },
        {
          key: "timesheets",
          label: tSafe("hr.common.tabs.timesheets", "Timesheets"),
          icon: ClipboardCheck,
          content: <TimesheetsTab permissions={permissions} />,
        },
      ]}
    />
  );
}
