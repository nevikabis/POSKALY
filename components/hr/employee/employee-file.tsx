"use client";

import { Award } from "@/components/icons/i/award";
import { Banknote } from "@/components/icons/i/banknote";
import { CalendarDays } from "@/components/icons/i/calendar-days";
import { CalendarOff } from "@/components/icons/i/calendar-off";
import { Clock } from "@/components/icons/i/clock";
import { FileSignature } from "@/components/icons/i/file-signature";
import { FileText } from "@/components/icons/i/file-text";
import { GraduationCap } from "@/components/icons/i/graduation-cap";
import { History } from "@/components/icons/i/history";
import { IdCard } from "@/components/icons/i/id-card";
import { Lock } from "@/components/icons/i/lock";
import { ReceiptText } from "@/components/icons/i/receipt-text";
import { StickyNote } from "@/components/icons/i/sticky-note";
import { useTranslations } from "next-intl";
import { HrTabs, type HrTab } from "@/components/hr/hr-tabs";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import type { HrFeature } from "@/lib/hr/hr-features";
import { EmployeeFileProvider } from "@/components/hr/employees/employee-ui";
import { EmployeeAppraisalsTab } from "./appraisals-tab";
import { EmployeeClockPinCard } from "./clock-pin-card";
import { EmployeeCommissionCard } from "./commission-card";
import { EmployeeDocumentsTab } from "./documents-tab";
import { EmployeeHeader } from "./employee-header";
import { EmployeeLeaveTab } from "./leave-tab";
import { EmployeeLettersTab } from "./letters-tab";
import { EmployeeLifecycleCard } from "./lifecycle-card";
import { EmployeeNotesTab } from "./notes-tab";
import { EmployeeOverviewTab } from "./overview-tab";
import { EmployeePayTab } from "./pay-tab";
import { EmployeePayslipsTab } from "./payslips-tab";
import { EmployeePersonalTab } from "./personal-tab";
import { EmployeePrivacyCard } from "./privacy-card";
import { EmployeeProbationCard } from "./probation-card";
import { EmployeeShiftsTab } from "./shifts-tab";
import { EmployeeTillRecordCard } from "./till-record-card";
import { EmployeeTimeTab } from "./time-tab";
import { EmployeeTimelineTab } from "./timeline-tab";
import { EmployeeTrainingsTab } from "./trainings-tab";

/**
 * An employee's HR file (/hr/employees/[id], docs/HRM_PLAN.md §6.2): its tabs,
 * each built by its own tab, shown by the viewer's keys (P4). The Overview
 * carries the cards for the employment's start and end (W3-A), the clock PIN
 * (W1-B), commission (W1-E) and the till record (W3-A). The server strips
 * what a viewer may not see, whatever the tabs show.
 */
export function EmployeeFile({ employeeId, permissions, features = [], initialTab }: EmployeeTabProps & { initialTab?: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const props = { employeeId, permissions, features };
  const can = (key: string) => hasPermission(permissions, key);
  // HRM2 (docs/HRM2_PLAN.md §6.2): a feature's tab or card only while it is switched on in Settings → HR.
  const on = (feature: HrFeature) => features.includes(feature);
  const tabs: HrTab[] = [
    {
      key: "overview",
      label: tSafe("hr.common.tabs.overview", "Overview"),
      icon: IdCard,
      content: (
        <div className="space-y-4">
          <EmployeeOverviewTab {...props} />
          <div className="grid gap-4 lg:grid-cols-2">
            <EmployeeLifecycleCard {...props} />
            {on("probation") ? <EmployeeProbationCard {...props} /> : null}
            <EmployeeClockPinCard {...props} />
            <EmployeeCommissionCard {...props} />
            <EmployeeTillRecordCard {...props} />
          </div>
        </div>
      ),
    },
    ...(can("hr.view_private")
      ? [
          {
            key: "personal",
            label: tSafe("hr.common.tabs.personal", "Personal"),
            icon: Lock,
            content: (
              <div className="space-y-4">
                <EmployeePersonalTab {...props} />
                {/* W3-B: the owner's download and "Erase now" (P34). */}
                <EmployeePrivacyCard {...props} />
              </div>
            ),
          },
          { key: "documents", label: tSafe("hr.common.tabs.documents", "Documents"), icon: FileText, content: <EmployeeDocumentsTab {...props} /> },
        ]
      : []),
    { key: "notes", label: tSafe("hr.common.tabs.notes", "Notes"), icon: StickyNote, content: <EmployeeNotesTab {...props} /> },
    { key: "time", label: tSafe("hr.common.tabs.time", "Time"), icon: Clock, content: <EmployeeTimeTab {...props} /> },
    { key: "shifts", label: tSafe("hr.common.tabs.shifts", "Shifts"), icon: CalendarDays, content: <EmployeeShiftsTab {...props} /> },
    { key: "leave", label: tSafe("hr.common.tabs.leave", "Leave"), icon: CalendarOff, content: <EmployeeLeaveTab {...props} /> },
    ...(can("hr.view_pay")
      ? [
          { key: "pay", label: tSafe("hr.common.tabs.pay", "Pay"), icon: Banknote, content: <EmployeePayTab {...props} /> },
          { key: "payslips", label: tSafe("hr.common.tabs.payslips", "Payslips"), icon: ReceiptText, content: <EmployeePayslipsTab {...props} /> },
        ]
      : []),
    ...(on("letters") ? [{ key: "letters", label: tSafe("hr.common.tabs.letters", "Letters"), icon: FileSignature, content: <EmployeeLettersTab {...props} /> }] : []),
    ...(on("appraisal")
      ? [{ key: "appraisals", label: tSafe("hr.common.tabs.appraisals", "Appraisals"), icon: Award, content: <EmployeeAppraisalsTab {...props} /> }]
      : []),
    ...(on("training")
      ? [{ key: "training", label: tSafe("hr.common.tabs.training", "Training"), icon: GraduationCap, content: <EmployeeTrainingsTab {...props} /> }]
      : []),
    { key: "timeline", label: tSafe("hr.common.tabs.timeline", "Timeline"), icon: History, content: <EmployeeTimelineTab {...props} /> },
  ];
  return (
    <EmployeeFileProvider employeeId={employeeId}>
      <div className="space-y-6">
        <EmployeeHeader employeeId={employeeId} />
        <HrTabs testId="hr-employee-file" initialTab={initialTab} tabs={tabs} recordPage />
      </div>
    </EmployeeFileProvider>
  );
}
