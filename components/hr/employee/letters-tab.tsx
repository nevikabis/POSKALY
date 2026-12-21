"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { FilePlus2 } from "@/components/icons/i/file-plus-2";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { LetterView } from "@/lib/hr/letters";
import { IssueLetterDialog, LetterList } from "./letter-ui";

/**
 * The Letters tab (docs/HRM2_PLAN.md §4.12, Q22): the letters issued to the
 * person, newest first, each opened as its PDF or printed, and "New letter"
 * from a template. Needs `hr.manage_letters`; a letter that shows pay opens
 * only with `hr.view_pay` too (the server checks).
 */
export function EmployeeLettersTab({ employeeId, permissions }: EmployeeTabProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const canManage = hasPermission(permissions, "hr.manage_letters");
  const [letters, setLetters] = useState<LetterView[] | null>(null);
  const [issuing, setIssuing] = useState(false);
  const base = `/api/hr/employees/${employeeId}/letters`;

  const load = useCallback(async () => {
    try {
      const { letters: list } = await apiClient.get<{ letters: LetterView[] }>(base);
      setLetters(list);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.letters.loadFailed", "The letters could not be loaded")));
      setLetters([]);
    }
  }, [base, tSafe]);

  useEffect(() => {
    if (canManage) void load();
  }, [canManage, load]);

  if (!canManage) {
    return <p className="text-muted-foreground py-8 text-center text-sm">{tSafe("hr.letters.noPermission", "Letters take the permission to manage letters.")}</p>;
  }

  return (
    <Card data-testid="hr-employee-letters">
      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>{tSafe("hr.common.tabs.letters", "Letters")}</CardTitle>
          <CardDescription>{tSafe("hr.letters.tabDescription", "Letters issued from your templates. Each is kept as it was worded, with its PDF in the documents.")}</CardDescription>
        </div>
        <Button type="button" onClick={() => setIssuing(true)} data-testid="hr-new-letter">
          <FilePlus2 className="me-2 h-4 w-4" />
          {tSafe("hr.letters.issueTitle", "New letter")}
        </Button>
      </CardHeader>
      <CardContent>
        <LetterList letters={letters} base={base} testId="hr-letter-list" />
      </CardContent>
      <IssueLetterDialog employeeId={employeeId} open={issuing} onOpenChange={setIssuing} onIssued={() => void load()} />
    </Card>
  );
}
