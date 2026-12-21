import { ShieldCheck } from "@/components/icons/filled/shield-check";
import { Users } from "@/components/icons/i/users";
import { DashboardStatCard } from "@/components/common/dashboard-stat-card";
import type { SectionProps } from "@/components/dashboard/dashboard-sections";
import { Initials, Meter, StatusPill, WidgetEmpty, WidgetFrame } from "@/components/dashboard/widget-frame";
import { businessDay } from "@/lib/dates/business-time";
import { approvalsWaiting, teamToday, type TeamCashier, type TeamDrawer } from "@/lib/dashboard/team-data";
import { targetProgress } from "@/lib/dashboard/till-home";
import { formatCurrency } from "@/lib/intl/money";
import { cn } from "@/lib/utils";

/**
 * The manager's and owner's widgets (role dashboards R5, laid out again by
 * admin dashboard v2): what waits for their yes as one tile of the
 * operations row (D4), and the till today as one table of the staff (D11):
 * each one's drawer, sales and daily target.
 */

const count = (value: number, locale: string) => new Intl.NumberFormat(`${locale}-u-nu-latn`).format(value);
const money = (amount: number, { scope }: Pick<SectionProps, "scope">) => formatCurrency(amount, scope.clock.currency);

function when(iso: string, props: SectionProps) {
  const { clock } = props.scope;
  const at = new Date(iso);
  const sameDay = businessDay(at, clock.timezone) === clock.today;
  return new Intl.DateTimeFormat(`${props.locale}-u-nu-latn`, {
    ...(sameDay ? {} : { day: "numeric", month: "short" }),
    hour: "numeric",
    minute: "2-digit",
    timeZone: clock.timezone,
  }).format(at);
}

/**
 * R5 (G1), D4: everything waiting for the viewer's yes as one figure, its
 * kinds named beneath; the tile opens the largest kind's list. All clear
 * when nothing waits.
 */
export async function Approvals(props: SectionProps) {
  const { t, locale } = props;
  const items = await approvalsWaiting(props.scope);
  const total = items.reduce((sum, item) => sum + item.count, 0);
  const largest = [...items].sort((a, b) => b.count - a.count)[0];
  return (
    <DashboardStatCard
      data-testid="dashboard-approvals"
      href={largest?.href}
      compact
      icon={<ShieldCheck />}
      tone={total > 0 ? "warning" : "success"}
      label={t("dashboard.team.approvals.title")}
      value={count(total, locale)}
      subLabel={total > 0 ? items.map((item) => t(`dashboard.team.approvals.${item.kind}`, { count: count(item.count, locale) })).join(" · ") : t("dashboard.team.approvals.clear")}
    />
  );
}

interface ShiftRow {
  id: string;
  name: string;
  drawers: TeamDrawer[];
  cashier: TeamCashier | null;
}

/** One row per person: whoever has a drawer open, then whoever sold today, best first. */
function shiftRows(drawers: readonly TeamDrawer[], cashiers: readonly TeamCashier[]): ShiftRow[] {
  const rows = new Map<string, ShiftRow>();
  for (const cashier of cashiers) rows.set(cashier.id, { id: cashier.id, name: cashier.name, drawers: [], cashier });
  for (const drawer of drawers) {
    const row = rows.get(drawer.cashierId) ?? { id: drawer.cashierId, name: drawer.cashier, drawers: [], cashier: null };
    row.drawers.push(drawer);
    rows.set(drawer.cashierId, row);
  }
  return [...rows.values()].sort((a, b) => Number(b.drawers.length > 0) - Number(a.drawers.length > 0) || (b.cashier?.net ?? 0) - (a.cashier?.net ?? 0));
}

/** R5 (G5), D11: the till today as one table: who has a drawer open since when, their sales and their target. */
export async function Team(props: SectionProps) {
  const { t, locale } = props;
  const team = await teamToday(props.scope);
  const rows = shiftRows(team.drawers, team.cashiers);
  const seesCash = team.drawerCash !== null;
  return (
    <WidgetFrame
      testId="dashboard-team"
      icon={<Users />}
      title={t("dashboard.team.title")}
      subtitle={seesCash ? t("dashboard.team.drawerCash", { amount: money(team.drawerCash!, props) }) : undefined}
      link={{ href: "/sales/reports", label: t("dashboard.team.reports") }}
    >
      {rows.length === 0 ? (
        <WidgetEmpty icon={<Users />}>{t("dashboard.team.noSales")}</WidgetEmpty>
      ) : (
        <div className="relative -mx-1 overflow-x-auto" tabIndex={0}>
          <table className="w-full min-w-[30rem] text-sm">
            <thead>
              <tr className="text-caption text-ink-3 border-b text-start uppercase tracking-wider">
                <th scope="col" className="px-1 pb-2 text-start font-semibold">{t("dashboard.team.table.staff")}</th>
                <th scope="col" className="px-1 pb-2 text-start font-semibold">{t("dashboard.team.table.drawer")}</th>
                <th scope="col" className="px-1 pb-2 text-end font-semibold">{t("dashboard.team.table.net")}</th>
                <th scope="col" className="px-1 pb-2 text-end font-semibold">{t("dashboard.team.table.sales")}</th>
                <th scope="col" className="px-1 pb-2 text-start font-semibold">{t("dashboard.team.table.target")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {rows.map((row) => {
                const progress = row.cashier?.target ? targetProgress(row.cashier.net, row.cashier.target) : null;
                return (
                  <tr key={row.id} data-testid="dashboard-team-cashier">
                    <td className="px-1 py-2.5">
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span className="relative">
                          <Initials name={row.name} className="size-7" />
                          {row.drawers.length > 0 ? <span className="absolute -bottom-0.5 -end-0.5 size-2.5 rounded-full border-2 border-card bg-status-success" aria-hidden /> : null}
                        </span>
                        <span className="truncate font-medium">{row.name}</span>
                      </span>
                    </td>
                    <td className="px-1 py-2.5">
                      {row.drawers.length === 0 ? (
                        <StatusPill tone="neutral">{t("dashboard.team.table.closed")}</StatusPill>
                      ) : (
                        row.drawers.map((drawer) => (
                          <span key={drawer.id} className="block" data-testid="dashboard-team-drawer">
                            <StatusPill tone="good" dot>
                              {t("dashboard.team.table.open", { register: drawer.register })}
                            </StatusPill>
                            <span className="ms-1.5 text-xs text-muted-foreground">
                              {t("dashboard.team.table.since", { time: when(drawer.openedAt, props) })}
                              {drawer.expectedCash !== null ? ` · ${money(drawer.expectedCash, props)}` : ""}
                            </span>
                          </span>
                        ))
                      )}
                    </td>
                    <td className="px-1 py-2.5 text-end font-semibold tabular-nums">{row.cashier ? money(row.cashier.net, props) : "—"}</td>
                    <td className="px-1 py-2.5 text-end tabular-nums">{count(row.cashier?.sales ?? 0, locale)}</td>
                    <td className="px-1 py-2.5">
                      {progress ? (
                        <span className="block min-w-24">
                          <span className={cn("text-xs tabular-nums", progress.reached ? "text-status-success-ink" : "text-muted-foreground")}>
                            {t("dashboard.team.ofTarget", { percent: Math.floor(Math.max(0, progress.percent)), target: money(row.cashier!.target!, props) })}
                          </span>
                          <Meter percent={progress.percent} tone={progress.reached ? "success" : "primary"} className="mt-1 h-1" />
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </WidgetFrame>
  );
}
