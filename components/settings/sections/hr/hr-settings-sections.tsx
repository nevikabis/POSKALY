"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { cn } from "@/lib/utils";

/** The parts Settings → HR is split into (docs/HRM2_PLAN.md Q28), top to bottom. */
export const HR_SETTINGS_SECTIONS = ["general", "leave", "pay", "statutory", "approvals", "roster", "lifecycle", "claims", "rules"] as const;
export type HrSettingsSection = (typeof HR_SETTINGS_SECTIONS)[number];

const SECTION_FALLBACK: Record<HrSettingsSection, string> = {
  general: "General and attendance",
  leave: "Leave",
  pay: "Pay",
  statutory: "Tax, provident fund and gratuity",
  approvals: "Approvals",
  roster: "Roster",
  lifecycle: "Employee lifecycle",
  claims: "Expense claims",
  rules: "Rules and privacy",
};

/**
 * Settings → HR while HR is on (Q28): its cards grouped into sections, picked
 * on the left (above, on a phone). Every section stays in the one form, so
 * moving between them keeps what was typed, and one save sends it all.
 */
export function HrSettingsSections({ sections }: { sections: Record<HrSettingsSection, ReactNode> }): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const [current, setCurrent] = useState<HrSettingsSection>("general");
  return (
    <div className="flex flex-col gap-4 md:flex-row md:items-start" data-testid="hr-settings-sections">
      <nav
        aria-label={tSafe("admin.settings.hr.sections.label", "HR settings sections")}
        className="flex flex-wrap gap-1 md:sticky md:top-4 md:w-56 md:shrink-0 md:flex-col"
      >
        {HR_SETTINGS_SECTIONS.map((section) => (
          <button
            key={section}
            type="button"
            data-testid={`hr-settings-section-${section}`}
            aria-current={current === section ? "page" : undefined}
            onClick={() => setCurrent(section)}
            className={cn(
              "rounded-md px-3 py-2 text-left text-sm transition-colors",
              current === section ? "bg-muted text-foreground font-medium" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            )}
          >
            {tSafe(`admin.settings.hr.sections.${section}`, SECTION_FALLBACK[section])}
          </button>
        ))}
      </nav>
      {HR_SETTINGS_SECTIONS.map((section) => (
        <div key={section} hidden={current !== section} className="min-w-0 flex-1 space-y-4" data-testid={`hr-settings-panel-${section}`}>
          {sections[section]}
        </div>
      ))}
    </div>
  );
}
