"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ArrowDown } from "@/components/icons/i/arrow-down";
import { ArrowUp } from "@/components/icons/i/arrow-up";
import { Plus } from "@/components/icons/i/plus";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { Trash2 } from "@/components/icons/i/trash-2";
import { stageLabel } from "@/components/hr/recruitment/recruitment-ui";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError, apiClient } from "@/lib/api/client";
import { isDefaultStage, stageRole } from "@/lib/hr/recruitment-rules";
import { DEFAULT_RECRUITMENT_STAGES, HR_BOUNDS, normalizeHrSettings } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

/**
 * The stages of the pipeline, in order: added, renamed (a stage of their own;
 * posify's six are kept by key and shown in each reader's language), moved
 * and removed. A stage that still holds candidates says so before it goes:
 * they are not lost, they wait in a last column of the board.
 */
function StagesEditor({ stages, onChange }: { stages: readonly string[]; onChange: (stages: string[]) => void }): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const [adding, setAdding] = useState("");
  const [byStage, setByStage] = useState<Record<string, number>>({});

  useEffect(() => {
    // Only once recruitment is saved on; before that the count is nobody.
    apiClient
      .get<{ byStage: Record<string, number> }>("/api/hr/recruitment/meta")
      .then((answer) => setByStage(answer.byStage))
      .catch((error: unknown) => {
        if (!(error instanceof ApiClientError)) console.error(error);
      });
  }, []);

  const name = adding.trim().slice(0, HR_BOUNDS.recruitmentStageLabel);
  const taken = stages.some((stage) => stage.toLowerCase() === name.toLowerCase());
  const full = stages.length >= HR_BOUNDS.recruitmentStages;
  const moveBy = (index: number, by: number) => {
    const next = [...stages];
    const [stage] = next.splice(index, 1);
    next.splice(index + by, 0, stage!);
    onChange(next);
  };

  return (
    <div className="space-y-3" data-testid="hr-recruitment-stages">
      <div>
        <p className="text-sm font-medium">{tSafe("hr.recruitment.settings.stages", "Pipeline stages")}</p>
        <p className="text-muted-foreground text-xs">
          {tSafe(
            "hr.recruitment.settings.stagesHint",
            "The board's columns, in order. Keep \"Hired\" and \"Rejected\": Hire and Reject put candidates there. A removed stage's candidates wait in a column of their own.",
          )}
        </p>
      </div>
      <ul className="divide-y rounded-lg border">
        {stages.map((stage, index) => (
          <li key={stage} className="flex items-center gap-2 p-2">
            <span className="min-w-0 flex-1 truncate text-sm">{stageLabel(tSafe, stage)}</span>
            {stageRole(stage) ? <Badge variant="outline">{tSafe("hr.recruitment.settings.special", "Used by Hire and Reject")}</Badge> : null}
            {byStage[stage] ? (
              <Badge variant="secondary">{tSafe("hr.recruitment.settings.holds", "{count, plural, one {# candidate} other {# candidates}}", { count: byStage[stage] })}</Badge>
            ) : null}
            <Button type="button" variant="ghost" size="icon" aria-label={tSafe("hr.recruitment.settings.up", "Move up")} disabled={index === 0} onClick={() => moveBy(index, -1)}>
              <ArrowUp className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={tSafe("hr.recruitment.settings.down", "Move down")}
              disabled={index === stages.length - 1}
              onClick={() => moveBy(index, 1)}
            >
              <ArrowDown className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={tSafe("hr.recruitment.settings.remove", "Remove the stage")}
              disabled={stages.length === 1}
              onClick={() => onChange(stages.filter((entry) => entry !== stage))}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label={tSafe("hr.recruitment.settings.newStage", "New stage")}
          placeholder={tSafe("hr.recruitment.settings.newStage", "New stage")}
          className="w-56 max-w-full"
          value={adding}
          maxLength={HR_BOUNDS.recruitmentStageLabel}
          disabled={full}
          onChange={(event) => setAdding(event.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!name || taken || full}
          onClick={() => {
            // A stage typed in before "Hired" and "Rejected", so they stay last.
            const at = stages.findIndex((stage) => stageRole(stage) !== null);
            const next = [...stages];
            next.splice(at === -1 ? next.length : at, 0, name);
            onChange(next);
            setAdding("");
          }}
        >
          <Plus className="me-2 h-4 w-4" />
          {tSafe("hr.recruitment.settings.add", "Add the stage")}
        </Button>
        {stages.join("|") !== DEFAULT_RECRUITMENT_STAGES.join("|") ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange([...DEFAULT_RECRUITMENT_STAGES])}>
            <RotateCcw className="me-2 h-4 w-4" />
            {tSafe("hr.recruitment.settings.reset", "Back to posify's stages")}
          </Button>
        ) : null}
      </div>
      {stages.some((stage) => !isDefaultStage(stage)) ? (
        <p className="text-muted-foreground text-xs">{tSafe("hr.recruitment.settings.ownNote", "Stages you type in show as you wrote them, in every language.")}</p>
      ) : null}
    </div>
  );
}

/**
 * Settings → HR → Recruitment (docs/HRM2_PLAN.md §4.15, E4, Q23): the switch,
 * the pipeline's stages, and how many months after a rejection a candidate's
 * details are erased (empty: never; 12 suggested).
 */
export function HrRecruitmentCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  const { min, max } = HR_BOUNDS.recruitmentEraseAfterMonths;
  return (
    <HrFeatureSwitchCard
      testId="hr-recruitment-card"
      title={tSafe("hr.features.recruitment.title", "Recruitment")}
      description={tSafe("hr.features.recruitment.description", "Keep job openings and candidates, move them through your stages, and hire into a new HR file. There is no public application page.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.recruitment.enabled",
          title: tSafe("hr.features.recruitment.switch", "Run recruitment"),
          description: tSafe("hr.features.offNote", "Off: hidden everywhere. Anything already kept stays, and comes back when you switch it on."),
          checked: hr.recruitment.enabled,
        },
      ]}
    >
      <div className="space-y-6">
        <StagesEditor stages={hr.recruitment.stages} onChange={(stages) => updateField("hr.recruitment.stages", stages)} />
        <div className="space-y-1.5">
          <Label htmlFor="hr-recruitment-erase">{tSafe("hr.recruitment.settings.erase", "Erase rejected candidates after (months)")}</Label>
          <Input
            id="hr-recruitment-erase"
            type="number"
            min={min}
            max={max}
            className="w-32"
            placeholder={tSafe("hr.recruitment.settings.never", "Never")}
            value={hr.recruitment.eraseAfterMonths ?? ""}
            onChange={(event) => {
              const value = event.target.value.trim();
              updateField("hr.recruitment.eraseAfterMonths", value === "" ? null : Math.min(max, Math.max(min, Math.round(Number(value)) || min)));
            }}
          />
          <p className="text-muted-foreground text-xs">
            {tSafe(
              "hr.recruitment.settings.eraseHint",
              "Empty keeps them. Set it, and a rejected candidate's phone, email, CV, notes and scores are erased that many months after the rejection; only the name stays. 12 months is a common choice.",
            )}
          </p>
        </div>
      </div>
    </HrFeatureSwitchCard>
  );
}
