import { AlarmClock } from "@/components/icons/filled/alarm-clock";
import { ClipboardList } from "@/components/icons/filled/clipboard-list";
import { Factory } from "@/components/icons/i/factory";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { PackageCheck } from "@/components/icons/i/package-check";
import { Truck } from "@/components/icons/i/truck";
import Link from "@/components/language/link";
import { DashboardStatCard } from "@/components/common/dashboard-stat-card";
import type { SectionProps } from "@/components/dashboard/dashboard-sections";
import { Initials, ROW, WidgetEmpty, WidgetFrame, WidgetList } from "@/components/dashboard/widget-frame";
import { hasPermission } from "@/lib/access/permissions";
import { openOrders, purchaseFigures, topSuppliers } from "@/lib/dashboard/purchase-data";
import { formatCurrency } from "@/lib/intl/money";
import type { ReportTranslate } from "@/lib/reports/report-text";
import { cn } from "@/lib/utils";

/**
 * The buyer's widgets (role dashboards R3): orders out and late, this
 * month's deliveries and what is owed as figures, then the open orders,
 * late first, and who delivered the most.
 */

const count = (value: number, locale: string) => new Intl.NumberFormat(`${locale}-u-nu-latn`).format(value);
const money = (amount: number, { scope }: Pick<SectionProps, "scope">) => formatCurrency(amount, scope.clock.currency);

function day(iso: string, props: SectionProps) {
  return new Intl.DateTimeFormat(`${props.locale}-u-nu-latn`, { day: "numeric", month: "short", timeZone: props.scope.clock.timezone }).format(new Date(iso));
}

export async function PurchaseCards(props: SectionProps) {
  const { t, locale } = props;
  const figures = await purchaseFigures(props.scope);
  return (
    <>
      <DashboardStatCard
        data-testid="dashboard-purchase-open"
        href="/purchases/orders?status=open"
        icon={<ClipboardList />}
        label={t("dashboard.purchase.cards.open")}
        value={count(figures.open, locale)}
        subLabel={figures.drafts > 0 ? t("dashboard.purchase.cards.draftsSub", { count: count(figures.drafts, locale) }) : t("dashboard.purchase.cards.openSub")}
      />
      <DashboardStatCard
        data-testid="dashboard-purchase-late"
        href="/purchases/orders?status=open"
        icon={<AlarmClock />}
        tone={figures.late > 0 ? "warning" : "success"}
        label={t("dashboard.purchase.cards.late")}
        value={count(figures.late, locale)}
        subLabel={t("dashboard.purchase.cards.lateSub")}
      />
      <DashboardStatCard
        data-testid="dashboard-purchase-received"
        href="/purchases/receipts"
        icon={<PackageCheck />}
        label={t("dashboard.purchase.cards.received")}
        value={money(figures.received, props)}
        subLabel={t("dashboard.purchase.cards.receivedSub", { count: count(figures.deliveries, locale) })}
      />
      {figures.owed ? (
        <DashboardStatCard
          data-testid="dashboard-purchase-owed"
          href="/suppliers"
          icon={<HandCoins />}
          tone={figures.owed.overdue > 0 ? "warning" : "primary"}
          label={t("dashboard.purchase.cards.owed")}
          value={money(figures.owed.net, props)}
          subLabel={figures.owed.overdue > 0 ? t("dashboard.purchase.cards.overdueSub", { amount: money(figures.owed.overdue, props) }) : t("dashboard.purchase.cards.noOverdue")}
        />
      ) : null}
    </>
  );
}

export function PurchaseCardsLoading({ t, permissions }: { t: ReportTranslate; permissions: readonly string[] }) {
  return (
    <>
      <DashboardStatCard loading icon={<ClipboardList />} label={t("dashboard.purchase.cards.open")} value={null} />
      <DashboardStatCard loading icon={<AlarmClock />} label={t("dashboard.purchase.cards.late")} value={null} />
      <DashboardStatCard loading icon={<PackageCheck />} label={t("dashboard.purchase.cards.received")} value={null} />
      {hasPermission(permissions, "suppliers.view_balance") ? <DashboardStatCard loading icon={<HandCoins />} label={t("dashboard.purchase.cards.owed")} value={null} /> : null}
    </>
  );
}

const STATUS_KEYS: Record<string, string> = {
  draft: "dashboard.purchase.orders.draft",
  sent: "dashboard.purchase.orders.sent",
  partially_received: "dashboard.purchase.orders.partiallyReceived",
};

/** R3: the orders out, late ones first. */
export async function OpenOrders(props: SectionProps) {
  const { t, locale } = props;
  const { rows, total } = await openOrders(props.scope);
  return (
    <WidgetFrame
      testId="dashboard-open-orders"
      icon={<Truck />}
      title={t("dashboard.purchase.orders.title")}
      subtitle={t("dashboard.purchase.orders.subtitle")}
      link={total > 0 ? { href: "/purchases/orders?status=open", label: t("dashboard.stock.low.all", { count: count(total, locale) }) } : undefined}
    >
      {rows.length === 0 ? (
        <WidgetEmpty icon={<Truck />}>{t("dashboard.purchase.orders.empty")}</WidgetEmpty>
      ) : (
        <WidgetList>
          {rows.map((order) => (
            <li key={order.id} className={ROW} data-testid="dashboard-open-order">
              <span
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-full",
                  order.late ? "bg-status-danger/10 text-status-danger-ink" : "bg-muted text-muted-foreground",
                )}
                aria-hidden
              >
                {order.late ? <AlarmClock className="size-4" /> : <ClipboardList className="size-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <Link href={`/purchases/orders/${order.id}`} className="block truncate text-sm font-medium hover:underline">
                  {order.number}
                  <span className="font-normal text-muted-foreground"> · {order.supplier}</span>
                </Link>
                <p className={cn("truncate text-xs", order.late ? "font-medium text-status-danger-ink" : "text-muted-foreground")}>
                  {t(STATUS_KEYS[order.status] ?? "dashboard.purchase.orders.sent")}
                  {order.expectedDate
                    ? ` · ${order.late ? t("dashboard.purchase.orders.lateSince", { day: day(order.expectedDate, props) }) : t("dashboard.purchase.orders.expected", { day: day(order.expectedDate, props) })}`
                    : ""}
                </p>
              </div>
              <span className="shrink-0 text-sm font-semibold tabular-nums">{money(order.total, props)}</span>
            </li>
          ))}
        </WidgetList>
      )}
    </WidgetFrame>
  );
}

/** R3: who delivered the most this month. */
export async function TopSuppliers(props: SectionProps) {
  const { t, locale } = props;
  const rows = await topSuppliers(props.scope);
  const canOpen = hasPermission(props.scope.viewer.permissions, "suppliers.view");
  return (
    <WidgetFrame testId="dashboard-top-suppliers" icon={<Factory />} title={t("dashboard.purchase.suppliers.title")} subtitle={t("dashboard.purchase.suppliers.subtitle")}>
      {rows.length === 0 ? (
        <WidgetEmpty icon={<Factory />}>{t("dashboard.purchase.suppliers.empty")}</WidgetEmpty>
      ) : (
        <WidgetList>
          {rows.map((supplier) => (
            <li key={supplier.id} className={ROW}>
              <Initials name={supplier.name} />
              <div className="min-w-0 flex-1">
                {canOpen ? (
                  <Link href={`/suppliers/${supplier.id}`} className="block truncate text-sm font-medium hover:underline">
                    {supplier.name}
                  </Link>
                ) : (
                  <p className="truncate text-sm font-medium">{supplier.name}</p>
                )}
                <p className="text-xs text-muted-foreground">{t("dashboard.purchase.cards.receivedSub", { count: count(supplier.deliveries, locale) })}</p>
              </div>
              <span className="shrink-0 text-sm font-semibold tabular-nums">{money(supplier.amount, props)}</span>
            </li>
          ))}
        </WidgetList>
      )}
    </WidgetFrame>
  );
}
