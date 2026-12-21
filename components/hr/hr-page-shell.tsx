"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { PageHeader } from "@/components/common/page-header";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * The frame of every HR page (docs/HRM_PLAN.md §4.0, W0): its title and one
 * line on what it holds, over the page's own content.
 */
export type HrPageKey =
  | "employees"
  | "employee"
  | "attendance"
  | "roster"
  | "leave"
  | "payroll"
  | "myWork"
  // HRM2 (docs/HRM2_PLAN.md §4.0).
  | "approvals"
  | "performance"
  | "recruitment"
  | "claims";

const FALLBACK: Record<HrPageKey, { title: string; description: string }> = {
  employees: { title: "Employees", description: "Everyone who works here, with or without a login: their work details, documents and notes." },
  employee: { title: "Employee", description: "One person's HR file: their work, time, shifts, leave and pay." },
  attendance: { title: "Attendance", description: "Who is in today, and the hours worked, to check and approve." },
  roster: { title: "Roster", description: "The week's shifts at each branch, planned and published." },
  leave: { title: "Leave", description: "Leave requests and balances, the leave calendar, the kinds of leave and the holidays." },
  payroll: { title: "Payroll", description: "Pay runs, advances to employees and commission rules." },
  myWork: { title: "My work", description: "Your shifts, your hours, your leave and your payslips." },
  approvals: { title: "Approvals", description: "What is waiting for your approval: leave, pay runs, pay changes and expense claims." },
  performance: { title: "Performance", description: "Appraisal rounds and forms, and the trainings people need." },
  recruitment: { title: "Recruitment", description: "Job openings and candidates, from the first contact to the hire." },
  claims: { title: "Expense claims", description: "What employees spent for the business and claim back, approved and paid back." },
};

/**
 * Where the page's one Primary goes (B1, S-C-4): the header's end. A tab or a list below draws its own "Add" or "Record"
 * button through `HrHeaderActions`, which puts it in that slot instead of a second title row of its own. Outside a page
 * (a test, a dialog) there is no slot and the button is drawn where it is written.
 */
const HeaderSlot = createContext<HTMLElement | null | undefined>(undefined);

export function HrHeaderActions({ children }: { children: ReactNode }) {
  const slot = useContext(HeaderSlot);
  if (slot === undefined) return <>{children}</>;
  return slot ? createPortal(children, slot) : null;
}

export function HrPageShell({ page, bare = false, children }: { page: HrPageKey; /** The page draws its own header (a record's: the person's name, not "Employee"). */ bare?: boolean; children: ReactNode }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <div className="space-y-6" data-testid={`hr-page-${page}`}>
      {bare ? null : (
        <PageHeader
          title={tSafe(`hr.common.pages.${page}.title`, FALLBACK[page].title)}
          description={tSafe(`hr.common.pages.${page}.description`, FALLBACK[page].description)}
          primary={<span ref={setSlot} data-slot="hr-header-actions" className="contents" />}
        />
      )}
      <HeaderSlot.Provider value={slot}>{children}</HeaderSlot.Provider>
    </div>
  );
}
