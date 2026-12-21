"use client";

import { useEffect, useState } from "react";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Send } from "@/components/icons/i/send";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import type { RosterCheck } from "@/lib/hr/roster-rules";
import { RosterIssues } from "./roster-issues";
import { issuesOf, useDayFormat } from "./roster-ui";

/**
 * "Publish" (§4.5): the check first (`GET /api/hr/roster/check`), its issues
 * listed as they come; an overlap keeps the button off, warnings never do.
 * Publishing tells everyone on the published shifts.
 */
export function PublishDialog({
  open,
  locationId,
  branchName,
  week,
  days,
  onOpenChange,
  onPublished,
}: {
  open: boolean;
  locationId: string;
  branchName: string;
  week: string;
  days: readonly string[];
  onOpenChange: (open: boolean) => void;
  onPublished: () => void;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const { range } = useDayFormat();
  const requestKey = useRequestKey("hr-roster-publish");
  const [check, setCheck] = useState<(RosterCheck & { drafts: number }) | null>(null);
  const [loading, setLoading] = useState(false);
  const [publishing, setPublishing] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setCheck(null);
    setLoading(true);
    requestKey.reset();
    apiClient
      .get<RosterCheck & { drafts: number }>("/api/hr/roster/check", { query: { locationId, week } })
      .then((result) => alive && setCheck(result))
      .catch((error) => {
        if (!alive) return;
        toast.error(describeApiError(error, tSafe("hr.roster.publish.checkFailed", "The roster could not be checked")));
        onOpenChange(false);
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [open, locationId, week, requestKey, tSafe, onOpenChange]);

  const publish = async () => {
    setPublishing(true);
    try {
      const result = await apiClient.post<{ published: number }>(
        "/api/hr/roster/publish",
        { locationId, week },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(tSafe("hr.roster.publish.done", "{count, plural, one {# shift published} other {# shifts published}}", { count: result.published }));
      onOpenChange(false);
      onPublished();
    } catch (error) {
      requestKey.settle(error);
      const issues = error instanceof ApiClientError ? issuesOf(error.details) : null;
      if (issues && check) setCheck({ ...check, ...issues });
      else toast.error(describeApiError(error, tSafe("hr.roster.publish.failed", "The roster was not published")));
    } finally {
      setPublishing(false);
    }
  };

  const blocked = (check?.blocking.length ?? 0) > 0;
  const nothing = check !== null && check.drafts === 0;

  return (
    <Dialog open={open} onOpenChange={(next) => (publishing ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-xl" data-testid="roster-publish-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.roster.publish.title", "Publish the week")}</DialogTitle>
          <DialogDescription>
            {days.length === 7 ? `${branchName} · ${range(days[0]!, days[6]!)}` : branchName}
          </DialogDescription>
        </DialogHeader>
        {loading || !check ? (
          <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" />
            {tSafe("hr.roster.publish.checking", "Checking the shifts…")}
          </div>
        ) : nothing ? (
          <p className="text-muted-foreground py-4 text-sm">{tSafe("hr.roster.publish.nothing", "Every shift of this week is already published.")}</p>
        ) : (
          <div className="space-y-3">
            <p className="text-sm">
              {tSafe(
                "hr.roster.publish.summary",
                "{count, plural, one {# draft shift will be published} other {# draft shifts will be published}}, and everyone on them will be told.",
                { count: check.drafts },
              )}
            </p>
            {check.blocking.length === 0 && check.warnings.length === 0 ? (
              <p className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-4 w-4" />
                {tSafe("hr.roster.publish.clean", "No overlaps or warnings.")}
              </p>
            ) : (
              <RosterIssues blocking={check.blocking} warnings={check.warnings} />
            )}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={publishing} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={publishing || loading || !check || blocked || nothing} onClick={() => void publish()} data-testid="roster-publish-confirm">
            {publishing ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Send className="me-1.5 h-4 w-4" />}
            {tSafe("hr.roster.publish.confirm", "Publish")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
