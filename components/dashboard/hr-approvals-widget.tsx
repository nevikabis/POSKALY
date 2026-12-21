import type { ReactNode } from "react";
import { ClipboardCheck } from "@/components/icons/i/clipboard-check";
import type { SectionProps } from "@/components/dashboard/dashboard-sections";
import { Initials, ROW, RowAction, WidgetEmpty, WidgetFrame, WidgetList } from "@/components/dashboard/widget-frame";
import { myPendingSteps } from "@/lib/hr/approvals";
import type { DashboardFocus } from "@/lib/dashboard/widgets";

/**
 * The dashboard's "My approvals" (docs/HRM2_PLAN.md Q29): the approval steps
 * waiting for the viewer, read by the same function as HR → Approvals, the
 * oldest first. Shown while approvals are on (lib/dashboard/widgets.ts,
 * feature `hrApprovals`); on the till's home only when something waits. Names
 * and dates only: never an amount.
 */

const SHOWN = 5;

const count = (value: number, locale: string) => new Intl.NumberFormat(`${locale}-u-nu-latn`).format(value);

function dayLabel(day: string, locale: string) {
  return new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T00:00:00.000Z`));
}

export async function HrApprovalsWidget(props: SectionProps & { focus?: DashboardFocus }): Promise<ReactNode> {
  const { t, locale, scope } = props;
  const items = await myPendingSteps(scope.viewer);
  if (items.length === 0 && props.focus === "till") return null;
  return (
    <WidgetFrame
      testId="dashboard-hr-approvals"
      icon={<ClipboardCheck />}
      {...(props.focus === "overview" ? { accent: "" } : {})}
      title={t("hr.approvals.widget.title")}
      link={items.length > 0 ? { href: "/hr/approvals", label: t("hr.approvals.widget.all", { count: count(items.length, locale) }) } : undefined}
    >
      {items.length === 0 ? (
        <WidgetEmpty icon={<ClipboardCheck />}>{t("hr.approvals.widget.empty")}</WidgetEmpty>
      ) : (
        <WidgetList>
          {items.slice(0, SHOWN).map((item) => {
            const name = item.leave?.employeeName ?? item.payRun?.number ?? item.payChange?.employeeName ?? item.claim?.employeeName ?? "";
            const line = item.leave
              ? t("hr.approvals.widget.leave", { type: item.leave.leaveTypeName, from: dayLabel(item.leave.fromDay, locale), to: dayLabel(item.leave.toDay, locale) })
              : item.payRun
                ? t("hr.approvals.widget.payRun", { from: dayLabel(item.payRun.periodStart, locale), to: dayLabel(item.payRun.periodEnd, locale) })
                : item.payChange
                  ? t("hr.payChanges.approvals.widget", { day: dayLabel(item.payChange.effectiveFrom, locale) })
                  : item.claim
                    ? t("hr.claims.approvals.widget", { number: item.claim.number, category: item.claim.categoryName })
                    : "";
            return (
              <li key={item.id} className={ROW} data-testid="dashboard-hr-approval">
                <Initials name={name} className="size-7" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {line} · {t("hr.approvals.widget.step", { step: item.step, steps: item.steps })}
                  </span>
                </span>
                <RowAction href="/hr/approvals">{t("hr.approvals.widget.open")}</RowAction>
              </li>
            );
          })}
        </WidgetList>
      )}
    </WidgetFrame>
  );
}
