"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useLocale } from "next-intl";
import { History } from "@/components/icons/i/history";
import { Loader2 } from "@/components/icons/i/loader-2";
import { useActivityLabels } from "@/components/activity-log/activity-labels";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { usePayLabels } from "@/components/hr/payroll/pay-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiClient, describeApiError } from "@/lib/api/client";
import { formatExactTime } from "@/lib/activity-log/time";
import type { Timeline, TimelineEntry } from "@/lib/hr/employee-timeline";

/**
 * An employee's timeline (docs/HRM_PLAN.md §4.13, HRM-011): the activity
 * log's entries about them, newest first, a page at a time, each in the
 * reader's language. The server leaves out what the reader may not see
 * (documents, warnings and reviews; pay lines and advances).
 */
export function EmployeeTimelineTab({ employeeId }: EmployeeTabProps): ReactNode {
  const { tSafe } = usePayLabels();
  const labels = useActivityLabels();
  const locale = useLocale();
  const [entries, setEntries] = useState<TimelineEntry[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (before: string | null) => {
      setLoading(true);
      try {
        const page = await apiClient.get<Timeline>(`/api/hr/employees/${employeeId}/timeline`, { query: before ? { before } : undefined });
        setEntries((current) => (before ? [...(current ?? []), ...page.entries] : page.entries));
        setNext(page.next);
        setError(null);
      } catch (failure) {
        setError(describeApiError(failure, tSafe("hr.timeline.loadFailed", "The timeline could not be loaded")));
      } finally {
        setLoading(false);
      }
    },
    [employeeId, tSafe],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  if (error && !entries) return <p className="text-muted-foreground rounded-md border p-6 text-sm">{error}</p>;
  if (!entries) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }
  if (entries.length === 0) {
    return <p className="text-muted-foreground rounded-md border p-6 text-sm">{tSafe("hr.timeline.empty", "Nothing about them in the activity log yet.")}</p>;
  }

  return (
    <div className="space-y-4" data-testid="hr-employee-timeline">
      <ol className="relative space-y-4 border-s ps-5">
        {entries.map((entry) => {
          const line = labels.summary({
            action: entry.action,
            resource: entry.resource,
            resourceName: entry.resourceName ?? undefined,
            summary: entry.summary ?? undefined,
            summaryKey: entry.summaryKey ?? undefined,
            summaryValues: entry.summaryValues ?? undefined,
            fields: entry.fields ?? undefined,
          });
          return (
            <li key={entry.id} className="relative">
              <span className="bg-background absolute -start-[1.6rem] top-1 flex h-3 w-3 items-center justify-center rounded-full border" aria-hidden />
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <time dateTime={entry.createdAt} className="text-muted-foreground">
                  {formatExactTime(entry.createdAt, locale)}
                </time>
                <Badge variant="outline">{labels.resource(entry.resource)}</Badge>
                {!entry.success ? <Badge variant="destructive">{tSafe("hr.timeline.failed", "Failed")}</Badge> : null}
              </div>
              <p className="mt-1 text-sm">{line.text}</p>
              {line.recorded && line.recorded !== line.text ? <p className="text-muted-foreground text-xs">{line.recorded}</p> : null}
              {entry.byName ? <p className="text-muted-foreground text-xs">{tSafe("hr.timeline.by", "By {name}", { name: entry.byName })}</p> : null}
            </li>
          );
        })}
      </ol>
      {next ? (
        <Button type="button" variant="outline" disabled={loading} onClick={() => void load(next)}>
          {loading ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <History className="me-2 h-4 w-4" />}
          {tSafe("hr.timeline.more", "Show older")}
        </Button>
      ) : null}
    </div>
  );
}
