"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { AppraisalStatusBadge, ScoreFields, usePerformanceText } from "@/components/hr/performance/appraisal-ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient } from "@/lib/api/client";
import { APPRAISAL_COMMENT_MAX } from "@/lib/hr/appraisal-rules";
import type { AppraisalView } from "@/lib/hr/appraisals";
import type { AppraisalScores } from "@/lib/hr/hr-values";

/**
 * My work → Appraisal (docs/HRM2_PLAN.md §4.13, Q30): the person's own
 * appraisals, newest round first. While their own review is due they score
 * themselves here; once HR shares the result they read the scores, the
 * comment and the final score, and say they have read it. Until then the
 * reviewer's scores are not sent to them. Found by their session.
 */
export function MyAppraisalTab(): ReactNode {
  const text = usePerformanceText();
  const { tSafe } = text;
  const [appraisals, setAppraisals] = useState<AppraisalView[] | null>(null);
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((value) => value + 1), []);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ appraisals: AppraisalView[] }>("/api/my-work/appraisals")
      .then((answer) => live && setAppraisals(answer.appraisals))
      .catch((error) => {
        if (!live) return;
        setAppraisals([]);
        toast.error(text.error(error, tSafe("myWork.appraisal.loadFailed", "Your appraisals could not be loaded")));
      });
    return () => {
      live = false;
    };
  }, [reload, tSafe, text]);

  return (
    <div className="space-y-4" data-testid="my-work-appraisal">
      {appraisals === null ? (
        <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" />
      ) : appraisals.length === 0 ? (
        <Card>
          <CardContent className="text-muted-foreground py-8 text-center text-sm">{tSafe("myWork.appraisal.empty", "You have no appraisals yet.")}</CardContent>
        </Card>
      ) : (
        appraisals.map((appraisal) => <MyAppraisalCard key={appraisal.id} appraisal={appraisal} onChanged={refresh} />)
      )}
    </div>
  );
}

function MyAppraisalCard({ appraisal, onChanged }: { appraisal: AppraisalView; onChanged: () => void }) {
  const text = usePerformanceText();
  const { tSafe } = text;
  const [scores, setScores] = useState<AppraisalScores>(appraisal.selfScores ?? {});
  const [comment, setComment] = useState(appraisal.selfComment ?? "");
  const [busy, setBusy] = useState(false);
  const requestKey = useRequestKey("my-appraisal");
  const can = (action: "self" | "acknowledge") => appraisal.actions.includes(action);

  const send = async (action: "self" | "acknowledge") => {
    setBusy(true);
    try {
      const body = action === "self" ? { action, scores, comment, version: appraisal.version } : { action, version: appraisal.version };
      await apiClient.post(`/api/my-work/appraisals/${appraisal.id}`, body, { headers: { "Idempotency-Key": requestKey.current() } });
      requestKey.settle();
      toast.success(action === "self" ? tSafe("myWork.appraisal.sent", "Sent to your reviewer") : tSafe("myWork.appraisal.thanks", "Thank you: marked as read"));
      onChanged();
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error, tSafe("hr.appraisals.stepFailed", "That step could not be taken")));
    } finally {
      setBusy(false);
    }
  };

  const complete = appraisal.form.criteria.every((criterion) => scores[criterion.name] !== undefined);
  const shared = appraisal.status === "shared" || appraisal.status === "acknowledged";

  return (
    <Card data-testid={`my-appraisal-${appraisal.id}`}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {appraisal.cycle.name}
          <AppraisalStatusBadge status={appraisal.status} />
        </CardTitle>
        <CardDescription>
          {text.range(appraisal.cycle.fromDay, appraisal.cycle.toDay)}
          {appraisal.reviewer ? ` · ${tSafe("hr.appraisals.reviewerIs", "Reviewer: {name}", { name: appraisal.reviewer.name })}` : ""}
          {appraisal.cycle.dueDay ? ` · ${tSafe("hr.appraisals.dueOn", "Due {date}", { date: text.day(appraisal.cycle.dueDay) })}` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {can("self") ? (
          <>
            <p className="text-sm">{tSafe("myWork.appraisal.selfIntro", "Score yourself on each point. Your reviewer sees it once you send it.")}</p>
            <ScoreFields criteria={appraisal.form.criteria} scaleMax={appraisal.form.scaleMax} scores={scores} onChange={setScores} disabled={busy} idPrefix="my-appraisal" />
            <div className="space-y-1.5">
              <Label htmlFor={`my-appraisal-comment-${appraisal.id}`}>{tSafe("myWork.appraisal.comment", "Anything to add (optional)")}</Label>
              <Textarea id={`my-appraisal-comment-${appraisal.id}`} rows={3} maxLength={APPRAISAL_COMMENT_MAX} value={comment} onChange={(event) => setComment(event.target.value)} disabled={busy} />
            </div>
            <Button type="button" disabled={busy || !complete} onClick={() => void send("self")} data-testid="my-appraisal-send">
              {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
              {tSafe("myWork.appraisal.send", "Send my review")}
            </Button>
          </>
        ) : shared ? (
          <>
            <StatStrip>
              <StatStripCell label={tSafe("hr.appraisals.final", "Final score")} value={text.score(appraisal.finalScore)} strong />
            </StatStrip>
            <ScoreFields criteria={appraisal.form.criteria} scaleMax={appraisal.form.scaleMax} scores={appraisal.scores ?? {}} idPrefix="my-appraisal-result" />
            {appraisal.comment ? (
              <div className="space-y-1">
                <p className="text-sm font-medium">{tSafe("myWork.appraisal.reviewerComment", "From your reviewer")}</p>
                <p className="text-muted-foreground text-sm whitespace-pre-line">{appraisal.comment}</p>
              </div>
            ) : null}
            {can("acknowledge") ? (
              <Button type="button" disabled={busy} onClick={() => void send("acknowledge")} data-testid="my-appraisal-acknowledge">
                {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                {tSafe("myWork.appraisal.acknowledge", "I have read it")}
              </Button>
            ) : appraisal.acknowledgedAt ? (
              <p className="text-muted-foreground text-xs">{tSafe("myWork.appraisal.readOn", "You read it on {date}", { date: text.day(appraisal.acknowledgedAt.slice(0, 10)) })}</p>
            ) : null}
          </>
        ) : (
          <p className="text-muted-foreground text-sm">{tSafe("myWork.appraisal.waiting", "Your reviewer and HR are working on it. You will hear when it is shared with you.")}</p>
        )}
      </CardContent>
    </Card>
  );
}
