"use client";

import { useCallback } from "react";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { addDays } from "@/lib/dates/business-time";
import type { CustomerTaskView } from "@/lib/customers/customer-task-list";
import type { CustomerTaskStatus } from "@/lib/marketing/marketing-values";
import { cn } from "@/lib/utils";

/**
 * What the Follow-ups page, the customer's Follow-ups tab and their dialogs
 * share (docs/CRM_PLAN.md P48, X2-D): a task's status, when it is due, and
 * finishing or cancelling one.
 */

export type TaskText = (key: string, fallback: string, values?: Record<string, string | number>) => string;

const STATUS_STYLE: Record<CustomerTaskStatus, string> = {
  open: "border-status-info-line bg-status-info-soft text-status-info-ink",
  done: "border-status-success-line bg-status-success-soft text-status-success-ink",
  cancelled: "border-status-neutral-line bg-status-neutral-soft text-status-neutral-ink",
};

export function taskStatusLabel(status: CustomerTaskStatus, t: TaskText): string {
  return {
    open: t("customers.tasks.status.open", "Open"),
    done: t("customers.tasks.status.done", "Done"),
    cancelled: t("customers.tasks.status.cancelled", "Cancelled"),
  }[status];
}

export function TaskStatusBadge({ status, t }: { status: CustomerTaskStatus; t: TaskText }) {
  return (
    <Badge variant="outline" className={cn("font-medium", STATUS_STYLE[status])}>
      {taskStatusLabel(status, t)}
    </Badge>
  );
}

/** "YYYY-MM-DD" as the viewer reads a date. */
export function formatTaskDay(day: string, locale: string): string {
  return new Date(`${day}T00:00:00`).toLocaleDateString(locale, { dateStyle: "medium" });
}

/** When an open task is due, against the business's today: late in red, today in amber. */
export function TaskDue({ task, today, locale, t }: { task: Pick<CustomerTaskView, "dueOn" | "status">; today: string; locale: string; t: TaskText }) {
  const date = formatTaskDay(task.dueOn, locale);
  if (task.status !== "open") return <span className="text-muted-foreground text-sm">{date}</span>;
  if (task.dueOn < today) {
    return (
      <span className="text-sm font-medium text-status-danger-ink" data-testid="task-late">
        {t("customers.tasks.due.late", "Late · {date}", { date })}
      </span>
    );
  }
  if (task.dueOn === today) {
    return <span className="text-sm font-medium text-status-warning-ink">{t("customers.tasks.due.today", "Today")}</span>;
  }
  if (task.dueOn === addDays(today, 1)) return <span className="text-sm">{t("customers.tasks.due.tomorrow", "Tomorrow")}</span>;
  return <span className="text-sm">{date}</span>;
}

/** Marks a task done or cancels it, then calls `onClosed`. */
export function useCloseTask(t: TaskText, onClosed: (task: CustomerTaskView) => void | Promise<void>) {
  return useCallback(
    async (task: CustomerTaskView, status: "done" | "cancelled") => {
      try {
        const { task: updated } = await apiClient.patch<{ task: CustomerTaskView }>(
          `/api/customer-tasks/${task.id}`,
          { status },
          { headers: { "Idempotency-Key": `customer-task-${crypto.randomUUID()}` } },
        );
        toast.success(status === "done" ? t("customers.tasks.markedDone", "Marked done") : t("customers.tasks.cancelled", "Follow-up cancelled"));
        await onClosed(updated);
      } catch (error) {
        toast.error(describeApiError(error, t("customers.tasks.saveFailed", "The follow-up was not saved")));
      }
    },
    [onClosed, t],
  );
}
