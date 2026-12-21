"use client";

import { useEffect, useState, type ReactNode } from "react";
import { CornerUpRight } from "@/components/icons/i/corner-up-right";
import { apiClient } from "@/lib/api/client";
import type { ApprovalTrail as Trail, ApprovalTrailStep } from "@/lib/hr/approvals";
import type { ApprovalSubjectKind } from "@/lib/hr/hr-values";
import { ApprovalStatusBadge, useApprovalText } from "./approval-ui";

/**
 * The steps of one approval and who decided each, on a leave request and a
 * pay run (docs/HRM2_PLAN.md §4.3): who decides each step, where it stands,
 * the note, a step passed over and why, a step sent on; then the decisions of
 * an earlier round (a pay run sent back and sent again). Nothing when the
 * subject took no chain. `refreshKey` reads it again after a decision.
 */
export function ApprovalTrail({ subjectKind, subjectId, refreshKey }: { subjectKind: ApprovalSubjectKind; subjectId: string; refreshKey?: string | number }): ReactNode {
  const text = useApprovalText();
  const { tSafe } = text;
  const [trail, setTrail] = useState<Trail | null>(null);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ trail: Trail }>("/api/hr/approvals/trail", { query: { kind: subjectKind, id: subjectId } })
      .then((answer) => {
        if (live) setTrail(answer.trail);
      })
      .catch(() => {
        if (live) setTrail(null);
      });
    return () => {
      live = false;
    };
  }, [subjectKind, subjectId, refreshKey]);

  if (!trail || (trail.steps.length === 0 && trail.earlier.length === 0)) return null;

  const row = (step: ApprovalTrailStep, total: number) => (
    <li key={step.id} className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0" data-testid={`approval-step-${step.step}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground text-xs tabular-nums">{text.stepOf(step.step, total)}</span>
        <span className="text-sm font-medium">{text.who(step.rule, step.permission, step.assigneeName)}</span>
        <ApprovalStatusBadge status={step.status} />
        {step.escalated && step.status === "pending" ? (
          <span className="inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300">
            <CornerUpRight className="h-3 w-3" aria-hidden />
            {tSafe("hr.approvals.trail.escalated", "Sent on")}
          </span>
        ) : null}
      </div>
      {step.decidedBy && step.decidedAt && step.status !== "skipped" ? (
        <p className="text-muted-foreground text-xs">{tSafe("hr.approvals.trail.decided", "{name}, {when}", { name: step.decidedBy, when: text.dateTime(step.decidedAt) })}</p>
      ) : null}
      {step.status === "skipped" ? <p className="text-muted-foreground text-xs">{text.skip(step.skipReason)}</p> : null}
      {step.note ? <p className="text-xs whitespace-pre-wrap">{step.note}</p> : null}
    </li>
  );

  return (
    <section className="space-y-2" data-testid="approval-trail">
      <p className="text-muted-foreground text-xs font-medium uppercase">{tSafe("hr.approvals.trail.title", "Approval")}</p>
      {trail.steps.length ? <ol className="divide-y rounded-md border px-3 py-2">{trail.steps.map((step) => row(step, trail.steps.length))}</ol> : null}
      {trail.earlier.length ? (
        <details className="text-sm">
          <summary className="text-muted-foreground cursor-pointer text-xs">{tSafe("hr.approvals.trail.earlier", "Earlier rounds ({count})", { count: trail.earlier.length })}</summary>
          <ol className="mt-1 divide-y rounded-md border px-3 py-2">{trail.earlier.map((step) => row(step, Math.max(...trail.earlier.map((entry) => entry.step))))}</ol>
        </details>
      ) : null}
    </section>
  );
}
