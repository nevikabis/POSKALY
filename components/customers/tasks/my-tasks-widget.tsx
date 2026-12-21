import { ListTodo } from "@/components/icons/i/list-todo";
import type { SectionProps } from "@/components/dashboard/dashboard-sections";
import { ROW, RowAction, WidgetFrame, WidgetList } from "@/components/dashboard/widget-frame";
import { myOpenTasks } from "@/lib/customers/customer-task-list";
import { addDays } from "@/lib/dates/business-time";
import { cn } from "@/lib/utils";

/**
 * The dashboard's "My tasks" (docs/CRM_PLAN.md P48, X2-D): the viewer's open
 * follow-ups, the late ones and today's first, each opening the customer.
 * Anyone who sees customers has it; it takes no room while they have none.
 */
export async function MyTasksWidget({ scope, t, locale }: SectionProps) {
  const today = scope.clock.today;
  const { rows, open, overdue, dueToday } = await myOpenTasks(scope.viewer.userId, today);
  if (open === 0) return null;
  const day = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString(locale, { dateStyle: "medium" });
  return (
    <WidgetFrame
      testId="dashboard-my-tasks"
      icon={<ListTodo />}
      title={t("dashboard.myTasks.title")}
      subtitle={
        overdue > 0
          ? t("dashboard.myTasks.subtitleLate", { open, late: overdue, today: dueToday })
          : t("dashboard.myTasks.subtitle", { open, today: dueToday })
      }
      link={{ href: "/customers/follow-ups", label: t("dashboard.myTasks.all") }}
    >
      <WidgetList>
        {rows.map((task) => {
          const late = task.dueOn < today;
          const when = late
            ? t("dashboard.myTasks.late", { date: day(task.dueOn) })
            : task.dueOn === today
              ? t("dashboard.myTasks.today")
              : task.dueOn === addDays(today, 1)
                ? t("dashboard.myTasks.tomorrow")
                : day(task.dueOn);
          return (
            <li key={task.id} className={ROW} data-testid="dashboard-my-task">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{task.title}</p>
                <p className="text-muted-foreground truncate text-xs">
                  {task.customerName}
                  {" · "}
                  <span className={cn(late && "font-medium text-status-danger-ink", task.dueOn === today && "font-medium text-status-warning-ink")}>
                    {when}
                  </span>
                </p>
              </div>
              <RowAction href={`/customers/${task.customerId}`}>{t("dashboard.myTasks.open")}</RowAction>
            </li>
          );
        })}
      </WidgetList>
    </WidgetFrame>
  );
}
