"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Ban } from "@/components/icons/i/ban";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { ListTodo } from "@/components/icons/i/list-todo";
import { Plus } from "@/components/icons/i/plus";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { CustomerTaskView } from "@/lib/customers/customer-task-list";
import type { CustomerTabContext } from "../customer-tabs";
import { NewTaskDialog } from "./new-task-dialog";
import { TaskDue, TaskStatusBadge, useCloseTask, type TaskText } from "./task-ui";

/**
 * A customer's Follow-ups tab (docs/CRM_PLAN.md P48, X2-D): their follow-up
 * tasks, open ones first, and a new one by hand. Someone who may give tasks
 * to others (`customers.edit`) sees everyone's tasks for the customer at
 * their branches and may give a new one to anyone there; anyone else sees
 * and makes only their own.
 */
export function CustomerTasksTab({ customer, permissions }: CustomerTabContext) {
  const tSafe = useFallbackTranslator(useTranslations()) as TaskText;
  const locale = useLocale();
  const canAssign = hasPermission(permissions, "customers.edit");
  const [tasks, setTasks] = useState<CustomerTaskView[] | null>(null);
  const [today, setToday] = useState("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ who: canAssign ? "everyone" : "mine", status: "all", customerId: customer.id, limit: "100" });
      const result = await apiClient.get<{ items: CustomerTaskView[]; today: string }>(`/api/customer-tasks?${params.toString()}`);
      setTasks(result.items);
      setToday(result.today);
    } catch (error) {
      setTasks([]);
      toast.error(describeApiError(error, tSafe("customers.tasks.loadFailed", "Follow-ups could not be loaded")));
    }
  }, [canAssign, customer.id, tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const closeTask = useCloseTask(tSafe, load);

  return (
    <section className="bg-card rounded-card border" data-testid="customer-tasks-tab">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b p-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{tSafe("customers.tasks.tab.title", "Follow-ups")}</h2>
          <p className="text-muted-foreground text-sm">
            {canAssign
              ? tSafe("customers.tasks.tab.descriptionAll", "Calls and visits to make to this customer, by anyone at your branches.")
              : tSafe("customers.tasks.tab.descriptionMine", "Your calls and visits to make to this customer.")}
          </p>
        </div>
        <Button type="button" size="sm" onClick={() => setCreating(true)} data-testid="customer-task-new">
          <Plus className="h-4 w-4" />
          {tSafe("customers.tasks.new.open", "New follow-up")}
        </Button>
      </header>
      {tasks === null ? (
        <div className="space-y-2 p-4">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : tasks.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
          <ListTodo className="text-muted-foreground h-8 w-8" aria-hidden />
          <p className="text-muted-foreground max-w-sm text-sm">
            {tSafe("customers.tasks.tab.empty", "No follow-ups for this customer yet. Add one to be reminded on the day.")}
          </p>
        </div>
      ) : (
        <ul className="divide-y">
          {tasks.map((task) => (
            <li key={task.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-start sm:justify-between" data-testid="customer-task-row">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{task.title}</span>
                  <TaskStatusBadge status={task.status} t={tSafe} />
                </div>
                {task.note ? <p className="text-muted-foreground text-sm whitespace-pre-line">{task.note}</p> : null}
                <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs">
                  <TaskDue task={task} today={today} locale={locale} t={tSafe} />
                  <span aria-hidden>·</span>
                  <span>{tSafe("customers.tasks.tab.givenTo", "Given to {name}", { name: task.assigneeName })}</span>
                  {task.createdByName && task.createdBy !== task.assignedTo ? (
                    <>
                      <span aria-hidden>·</span>
                      <span>{tSafe("customers.tasks.tab.by", "by {name}", { name: task.createdByName })}</span>
                    </>
                  ) : null}
                </p>
              </div>
              {task.canClose ? (
                <div className="flex shrink-0 gap-2">
                  <Button type="button" variant="secondary" size="sm" onClick={() => void closeTask(task, "done")} data-testid="customer-task-done">
                    <CircleCheck className="h-4 w-4" />
                    {tSafe("customers.tasks.markDone", "Mark done")}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => void closeTask(task, "cancelled")}>
                    <Ban className="h-4 w-4" />
                    {tSafe("customers.tasks.cancel", "Cancel follow-up")}
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <NewTaskDialog open={creating} onOpenChange={setCreating} customer={customer} canAssign={canAssign} onCreated={load} />
    </section>
  );
}
