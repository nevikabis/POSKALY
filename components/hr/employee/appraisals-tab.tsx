"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { AppraisalDialog, AppraisalList, usePerformanceText } from "@/components/hr/performance/appraisal-ui";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast-notification";
import { apiClient } from "@/lib/api/client";
import type { AppraisalView } from "@/lib/hr/appraisals";

/**
 * The Appraisals tab (docs/HRM2_PLAN.md §4.13): the person's appraisals,
 * newest round first, each opened with its scores and the facts of its
 * period. Anyone who sees the file sees where each stands; the scores and
 * comments only with the private tier, or as HR or the reviewer (the
 * server leaves them out otherwise).
 */
export function EmployeeAppraisalsTab({ employeeId }: EmployeeTabProps): ReactNode {
  const text = usePerformanceText();
  const { tSafe } = text;
  const [appraisals, setAppraisals] = useState<AppraisalView[] | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((value) => value + 1), []);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ appraisals: AppraisalView[] }>(`/api/hr/employees/${employeeId}/appraisals`)
      .then((answer) => live && setAppraisals(answer.appraisals))
      .catch((error) => {
        if (!live) return;
        setAppraisals([]);
        toast.error(text.error(error, tSafe("hr.appraisals.loadFailed", "The appraisal could not be loaded")));
      });
    return () => {
      live = false;
    };
  }, [employeeId, reload, tSafe, text]);

  return (
    <Card data-testid="hr-employee-appraisals">
      <CardHeader>
        <CardTitle>{tSafe("hr.common.tabs.appraisals", "Appraisals")}</CardTitle>
        <CardDescription>{tSafe("hr.appraisals.fileDescription", "Every round this person was appraised in. The scores and comments are private details.")}</CardDescription>
      </CardHeader>
      <CardContent>
        <AppraisalList appraisals={appraisals} onOpen={setOpened} show="round" testId="hr-employee-appraisal-list" />
      </CardContent>
      <AppraisalDialog appraisalId={opened} onOpenChange={(open) => (!open ? setOpened(null) : undefined)} onChanged={refresh} />
    </Card>
  );
}
