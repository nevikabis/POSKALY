"use client";

import { useMemo, useState, type ReactNode } from "react";
import type { LucideIcon } from "@/components/icons/types";
import { SidebarSectionNav, type SectionNavItem } from "@/components/layout/sidebar-section-nav";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { Tabs, TabsContent } from "@/components/ui/tabs";

/**
 * The tab bar of the HR pages (Attendance, Payroll, an employee's file, My
 * work): the underline tabs, the open tab kept in the address as `?tab=` so a
 * link or a reload lands on it. Each tab's content is its own tab's component
 * (docs/HRM_PLAN.md §6.2); only the tabs the viewer may see are passed in.
 */
export interface HrTab {
  key: string;
  label: string;
  icon?: LucideIcon;
  content: ReactNode;
}

export function HrTabs({
  tabs,
  initialTab,
  testId,
  recordPage = false,
  recordTitle,
}: {
  tabs: readonly HrTab[];
  initialTab?: string;
  testId?: string;
  /** A record's page (an employee's file): with many tabs, wide screens show them in the module sidebar. */
  recordPage?: boolean;
  /** The record's name, shown small in the sidebar over its tabs. */
  recordTitle?: string;
}) {
  const first = tabs[0]?.key ?? "";
  const [tab, setTab] = useState(() => (tabs.some((entry) => entry.key === initialTab) ? initialTab! : first));
  const choose = (next: string) => {
    setTab(next);
    const url = new URL(window.location.href);
    if (next === first) url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.replaceState(window.history.state, "", url);
  };
  const items = useMemo<SectionNavItem[]>(
    () => tabs.map((entry) => ({ key: entry.key, label: entry.label, icon: entry.icon, testId: `hr-tab-${entry.key}` })),
    [tabs],
  );
  if (tabs.length === 0) return null;
  return (
    <Tabs value={tab} onValueChange={choose} data-testid={testId}>
      {recordPage ? (
        <SidebarSectionNav items={items} value={tab} onValueChange={choose} title={recordTitle} />
      ) : (
        <UnderlineTabsList>
          {tabs.map((entry) => (
            <UnderlineTabsTrigger key={entry.key} value={entry.key} icon={entry.icon} data-testid={`hr-tab-${entry.key}`}>
              {entry.label}
            </UnderlineTabsTrigger>
          ))}
        </UnderlineTabsList>
      )}
      {tabs.map((entry) => (
        <TabsContent key={entry.key} value={entry.key} className="pt-4">
          {entry.content}
        </TabsContent>
      ))}
    </Tabs>
  );
}
