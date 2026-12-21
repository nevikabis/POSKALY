"use client";

import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { Ban } from "@/components/icons/i/ban";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { RosterIssue } from "@/lib/hr/roster-rules";
import { useIssueText } from "./roster-ui";

/**
 * A check's issues as two lists (§4.5): what blocks the publish, in red, and
 * the warnings, in amber. Each issue is worded from its `{ kind, params }`,
 * whatever kinds the service sends.
 */
export function RosterIssues({ blocking, warnings }: { blocking: readonly RosterIssue[]; warnings: readonly RosterIssue[] }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const issueText = useIssueText();
  if (blocking.length === 0 && warnings.length === 0) return null;
  return (
    <div className="space-y-3" data-testid="roster-issues">
      {blocking.length > 0 ? (
        <div className="rounded-md border border-status-danger-line bg-status-danger-soft p-3">
          <p className="flex items-center gap-1.5 text-sm font-medium text-status-danger-ink">
            <Ban className="h-4 w-4" />
            {tSafe("hr.roster.publish.blockingTitle", "Fix these before publishing")}
          </p>
          <ul className="mt-2 list-disc space-y-1 ps-5 text-sm text-status-danger-ink">
            {blocking.map((issue, index) => (
              <li key={`${issue.kind}-${issue.shiftId ?? index}-${index}`}>{issueText(issue)}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {warnings.length > 0 ? (
        <div className="rounded-md border border-status-warning-line bg-status-warning-soft p-3">
          <p className="flex items-center gap-1.5 text-sm font-medium text-status-warning-ink">
            <AlertTriangle className="h-4 w-4" />
            {tSafe("hr.roster.publish.warningsTitle", "Worth a look (publishing still works)")}
          </p>
          <ul className="mt-2 list-disc space-y-1 ps-5 text-sm text-status-warning-ink">
            {warnings.map((issue, index) => (
              <li key={`${issue.kind}-${issue.shiftId ?? index}-${index}`}>{issueText(issue)}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
