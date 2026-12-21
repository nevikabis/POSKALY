"use client";

import { ArrowLeftRight } from "@/components/icons/i/arrow-left-right";
import { Award } from "@/components/icons/i/award";
import { CalendarDays } from "@/components/icons/i/calendar-days";
import { CalendarOff } from "@/components/icons/i/calendar-off";
import { CalendarX } from "@/components/icons/i/calendar-x";
import { Clock } from "@/components/icons/i/clock";
import { FileText } from "@/components/icons/i/file-text";
import { Hand } from "@/components/icons/i/hand";
import { ReceiptText } from "@/components/icons/i/receipt-text";
import { Wallet } from "@/components/icons/i/wallet";
import { useTranslations } from "next-intl";
import { HrTabs, type HrTab } from "@/components/hr/hr-tabs";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { HrFeature } from "@/lib/hr/hr-features";
import { MyAppraisalTab } from "./appraisal-tab";
import { MyAvailabilityTab } from "./availability-tab";
import { MyClaimsTab } from "./claims-tab";
import { MyHoursTab } from "./hours-tab";
import { MyLeaveTab } from "./leave-tab";
import { MyLettersTab } from "./letters-tab";
import { MyOpenShiftsTab } from "./open-shifts-tab";
import { MyPayslipsTab } from "./payslips-tab";
import { MyShiftsTab } from "./shifts-tab";
import { MySwapsTab } from "./swaps-tab";

/**
 * My work (docs/HRM_PLAN.md P32): the signed-in person's own shifts, hours,
 * leave (W2-C), payslips and shift swaps (W3-A). No permission: every API
 * behind it finds the person by their session, never by an id sent to it.
 *
 * HRM2 (docs/HRM2_PLAN.md Q30): open shifts, availability, claims, appraisal
 * and letters, each only while its feature is switched on, built by its tab.
 */
export function MyWorkTabs({ initialTab, features = [] }: { initialTab?: string; features?: readonly HrFeature[] }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const on = (feature: HrFeature) => features.includes(feature);
  const tabs: HrTab[] = [
    { key: "shifts", label: tSafe("hr.common.tabs.shifts", "Shifts"), icon: CalendarDays, content: <MyShiftsTab /> },
    ...(on("openShifts") ? [{ key: "open-shifts", label: tSafe("hr.common.tabs.openShifts", "Open shifts"), icon: Hand, content: <MyOpenShiftsTab /> }] : []),
    ...(on("availability")
      ? [{ key: "availability", label: tSafe("hr.common.tabs.availability", "Availability"), icon: CalendarX, content: <MyAvailabilityTab /> }]
      : []),
    { key: "hours", label: tSafe("hr.common.tabs.hours", "Hours"), icon: Clock, content: <MyHoursTab /> },
    { key: "leave", label: tSafe("hr.common.tabs.leave", "Leave"), icon: CalendarOff, content: <MyLeaveTab /> },
    { key: "payslips", label: tSafe("hr.common.tabs.payslips", "Payslips"), icon: ReceiptText, content: <MyPayslipsTab /> },
    ...(on("claims") ? [{ key: "claims", label: tSafe("hr.common.tabs.claims", "Claims"), icon: Wallet, content: <MyClaimsTab /> }] : []),
    ...(on("appraisal") ? [{ key: "appraisal", label: tSafe("hr.common.tabs.appraisal", "Appraisal"), icon: Award, content: <MyAppraisalTab /> }] : []),
    ...(on("letters") ? [{ key: "letters", label: tSafe("hr.common.tabs.letters", "Letters"), icon: FileText, content: <MyLettersTab /> }] : []),
    { key: "swaps", label: tSafe("hr.common.tabs.swaps", "Shift swaps"), icon: ArrowLeftRight, content: <MySwapsTab /> },
  ];
  return <HrTabs testId="my-work-tabs" initialTab={initialTab} tabs={tabs} />;
}
