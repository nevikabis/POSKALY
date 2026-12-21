"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ArrowDown } from "@/components/icons/i/arrow-down";
import { ArrowUp } from "@/components/icons/i/arrow-up";
import { ListPlus } from "@/components/icons/i/list-plus";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HR_BOUNDS, normalizeHrSettings } from "@/lib/settings/sections/hr";

/**
 * Settings → HR → Checklists (docs/HRM_PLAN.md §4.15, P33): the steps of
 * someone joining and of someone leaving. Each HR file gets its own copy (a
 * new file the joining list, an ended employment the leaving list), so a
 * change here leaves the copies already made alone. Empty until the owner
 * writes them, or takes the suggested steps and edits them.
 */

type ListKey = "onboardingChecklist" | "offboardingChecklist";

// i18n-prefix: hr.checklists.suggested.
const SUGGESTED: Record<ListKey, Array<[string, string]>> = {
  onboardingChecklist: [
    ["contract", "Contract signed"],
    ["id", "Copy of ID on file"],
    ["bank", "Bank details for pay"],
    ["pin", "Clock PIN set"],
    ["uniform", "Uniform and name badge given"],
    ["till", "Shown the till and the opening and closing routine"],
    ["safety", "Shown the fire exits and first aid"],
  ],
  offboardingChecklist: [
    ["keys", "Keys and uniform returned"],
    ["login", "Login stopped and PIN removed"],
    ["advances", "Advances settled"],
    ["finalPay", "Final pay checked"],
    ["leave", "Leave left paid out or taken"],
    ["documents", "Certificate of employment given"],
  ],
};

function StepList({ listKey, title, hint, steps, updateField }: { listKey: ListKey; title: string; hint: string; steps: string[]; updateField: HrSettingsCardProps["updateField"] }): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const set = (next: string[]) => updateField(`hr.${listKey}`, next);
  const move = (index: number, by: number) => {
    const next = [...steps];
    const [step] = next.splice(index, 1);
    next.splice(index + by, 0, step!);
    set(next);
  };
  const full = steps.length >= HR_BOUNDS.checklistItems;
  const prefix = listKey === "onboardingChecklist" ? "onboarding" : "offboarding";
  return (
    <div className="space-y-2" data-testid={`hr-checklist-setting-${prefix}`}>
      <div>
        <p className="text-sm font-medium">{title}</p>
        <p className="text-muted-foreground text-xs">{hint}</p>
      </div>
      {steps.length === 0 ? <p className="text-muted-foreground text-sm">{tSafe("hr.checklists.settings.empty", "No steps yet.")}</p> : null}
      <ol className="space-y-2">
        {steps.map((step, index) => (
          <li key={index} className="flex items-center gap-2">
            <span className="text-muted-foreground w-5 text-end text-xs tabular-nums">{index + 1}.</span>
            <Input
              value={step}
              maxLength={HR_BOUNDS.checklistLabel}
              aria-label={tSafe("hr.checklists.settings.step", "Step {number}", { number: index + 1 })}
              onChange={(event) => set(steps.map((entry, at) => (at === index ? event.target.value : entry)))}
            />
            <Button type="button" variant="ghost" size="icon" disabled={index === 0} onClick={() => move(index, -1)} aria-label={tSafe("hr.checklists.settings.up", "Move up")}>
              <ArrowUp className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={index === steps.length - 1}
              onClick={() => move(index, 1)}
              aria-label={tSafe("hr.checklists.settings.down", "Move down")}
            >
              <ArrowDown className="h-4 w-4" />
            </Button>
            <Button type="button" variant="ghost" size="icon" onClick={() => set(steps.filter((_, at) => at !== index))} aria-label={tSafe("hr.checklists.settings.remove", "Remove")}>
              <Trash2 className="h-4 w-4" />
            </Button>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={full} onClick={() => set([...steps, ""])}>
          <Plus className="me-2 h-4 w-4" />
          {tSafe("hr.checklists.settings.addStep", "Add a step")}
        </Button>
        {steps.length === 0 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => set(SUGGESTED[listKey].map(([key, fallback]) => tSafe(`hr.checklists.suggested.${prefix}.${key}`, fallback)))}
            data-testid={`hr-checklist-suggest-${prefix}`}
          >
            <ListPlus className="me-2 h-4 w-4" />
            {tSafe("hr.checklists.settings.suggest", "Add the suggested steps")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function HrChecklistsCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  // The form's own lists, blanks and all, so a step being typed is not dropped; the save trims them.
  const stored = (settings.hr ?? {}) as Record<string, unknown>;
  const hr = normalizeHrSettings(settings.hr);
  const listOf = (key: ListKey) => (Array.isArray(stored[key]) ? (stored[key] as unknown[]).map((step) => String(step ?? "")) : hr[key]);

  return (
    <Card data-testid="hr-checklists-card">
      <CardHeader>
        <CardTitle>{tSafe("hr.checklists.settings.title", "Checklists")}</CardTitle>
        <CardDescription>
          {tSafe(
            "hr.checklists.settings.description",
            "The steps of someone joining and of someone leaving. Each HR file gets its own copy to tick, so changing a list here does not change the copies already made.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 lg:grid-cols-2">
        <StepList
          listKey="onboardingChecklist"
          title={tSafe("hr.checklists.onboarding", "Joining checklist")}
          hint={tSafe("hr.checklists.settings.onboardingHint", "Copied onto a new HR file, and onto someone hired again.")}
          steps={listOf("onboardingChecklist")}
          updateField={updateField}
        />
        <StepList
          listKey="offboardingChecklist"
          title={tSafe("hr.checklists.offboarding", "Leaving checklist")}
          hint={tSafe("hr.checklists.settings.offboardingHint", "Copied onto an HR file when their employment is ended.")}
          steps={listOf("offboardingChecklist")}
          updateField={updateField}
        />
      </CardContent>
    </Card>
  );
}
