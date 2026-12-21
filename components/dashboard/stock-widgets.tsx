import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { ClipboardList } from "@/components/icons/i/clipboard-list";
import { PackageCheck } from "@/components/icons/i/package-check";
import { PackageMinus } from "@/components/icons/i/package-minus";
import { PackageX } from "@/components/icons/i/package-x";
import { Truck } from "@/components/icons/filled/truck";
import Link from "@/components/language/link";
import { DashboardStatCard } from "@/components/common/dashboard-stat-card";
import type { SectionProps } from "@/components/dashboard/dashboard-sections";
import { ProductThumb } from "@/components/dashboard/product-thumb";
import { CartAlertGradientIcon } from "@/components/dashboard/overview-icons";
import { INK, PRODUCT_HEAD, PRODUCT_ROW, PRODUCT_TABLE, ROW, StatusPill, WidgetClear, WidgetEmpty, WidgetFrame, WidgetList, WidgetRow } from "@/components/dashboard/widget-frame";
import { hasPermission } from "@/lib/access/permissions";
import { shownBatchNumber } from "@/lib/inventory/batch-number";
import { EXPIRY_HORIZON_DAYS, expiringBatches, lowStockBySales, lowStockRows, stockFigures, stockWork } from "@/lib/dashboard/stock-data";
import type { ReportTranslate } from "@/lib/reports/report-text";
import { cn } from "@/lib/utils";

/**
 * The stock keeper's widgets (role dashboards R2): the shortages, what is on
 * its way and what expires as figures, then the work waiting, the shortest
 * items and the batches to sell or pull first.
 */

const count = (value: number, locale: string) => new Intl.NumberFormat(`${locale}-u-nu-latn`).format(value);
const can = (props: SectionProps, key: string) => hasPermission(props.scope.viewer.permissions, key);

function day(iso: string, locale: string) {
  return new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00.000Z`));
}

/** A short status beside a row: red for gone, amber for soon (the widgets' one status pill). */
function Pill({ tone, children }: { tone: "danger" | "warning" | "neutral"; children: string }) {
  return <StatusPill tone={tone === "danger" ? "bad" : tone}>{children}</StatusPill>;
}

export async function StockCards(props: SectionProps) {
  const { t, locale } = props;
  const figures = await stockFigures(props.scope);
  const batchesHref = can(props, "reports.inventory") ? "/reports/inventory?report=stock-batches&status=expiring30" : undefined;
  return (
    <>
      <DashboardStatCard
        data-testid="dashboard-stock-low"
        href="/inventory/low-stock"
        icon={<PackageMinus />}
        tone={figures.low > 0 ? "warning" : "success"}
        label={t("dashboard.stock.cards.low")}
        value={count(figures.low, locale)}
        subLabel={t("dashboard.stock.cards.lowSub")}
      />
      <DashboardStatCard
        data-testid="dashboard-stock-out"
        href="/inventory/low-stock?status=out"
        icon={<PackageX />}
        tone={figures.out > 0 || figures.negative > 0 ? "danger" : "success"}
        label={t("dashboard.stock.cards.out")}
        value={count(figures.out, locale)}
        subLabel={figures.negative > 0 ? t("dashboard.stock.cards.negativeSub", { count: count(figures.negative, locale) }) : t("dashboard.stock.cards.outSub")}
      />
      <DashboardStatCard
        data-testid="dashboard-stock-transit"
        href="/inventory/transfers?status=in_transit"
        icon={<Truck />}
        label={t("dashboard.stock.cards.transit")}
        value={count(figures.inTransit, locale)}
        subLabel={t("dashboard.stock.cards.transitSub")}
      />
      <DashboardStatCard
        data-testid="dashboard-stock-expiring"
        href={batchesHref}
        icon={<CalendarClock />}
        tone={figures.expired > 0 ? "danger" : figures.expiring > 0 ? "warning" : "success"}
        label={t("dashboard.stock.cards.expiring")}
        value={count(figures.expiring, locale)}
        subLabel={figures.expired > 0 ? t("dashboard.stock.cards.expiredSub", { count: count(figures.expired, locale) }) : t("dashboard.stock.cards.expiringSub", { days: EXPIRY_HORIZON_DAYS })}
      />
    </>
  );
}

export function StockCardsLoading({ t }: { t: ReportTranslate }) {
  return (
    <>
      <DashboardStatCard loading icon={<PackageMinus />} label={t("dashboard.stock.cards.low")} value={null} />
      <DashboardStatCard loading icon={<PackageX />} label={t("dashboard.stock.cards.out")} value={null} />
      <DashboardStatCard loading icon={<Truck />} label={t("dashboard.stock.cards.transit")} value={null} />
      <DashboardStatCard loading icon={<CalendarClock />} label={t("dashboard.stock.cards.expiring")} value={null} />
    </>
  );
}

/** R2: the stock work waiting, each kind only to someone who may do it. */
export async function StockWork(props: SectionProps) {
  const { t, locale } = props;
  const items = await stockWork(props.scope);
  return (
    <WidgetFrame testId="dashboard-stock-work" icon={<ClipboardList />} title={t("dashboard.stock.work.title")}>
      {items.length === 0 ? (
        <WidgetClear>{t("dashboard.stock.work.clear")}</WidgetClear>
      ) : (
        <WidgetList>
          {items.map((item) => (
            <WidgetRow
              key={item.kind}
              testId={`dashboard-stock-work-${item.kind}`}
              tone={item.kind === "ordersLate" || item.kind.endsWith("ToApprove") ? "warning" : undefined}
              text={t(`dashboard.stock.work.${item.kind}`, { count: count(item.count, locale) })}
              href={item.href}
              action={t("dashboard.till.attention.open")}
            />
          ))}
        </WidgetList>
      )}
    </WidgetFrame>
  );
}

/** The running low's columns: picture, then name, stock and the pill in the design's 165 : 64 : 130 (px at its width). */
const LOW_COLUMNS = "grid-cols-[55px_minmax(0,165fr)_minmax(0,64fr)_minmax(69px,130fr)]";

/**
 * R2/R3: the items shortest of their reorder point; a buyer is pointed at
 * drafting the orders. On the overview, the design's table (dashboard v4):
 * the picture and name, what is on hand and a "Low" pill, those selling
 * most in the period first.
 */
export async function LowStockList(props: SectionProps & { limit?: number; look?: "table" }) {
  const { t, locale } = props;
  if (props.look === "table") {
    const { rows, total } = await lowStockBySales(props.scope, props.limit);
    return (
      <WidgetFrame
        testId="dashboard-low-stock-list"
        icon={<CartAlertGradientIcon />}
        accent=""
        className="pe-[30px]"
        title={t("dashboard.stock.low.heading")}
        subtitle={t("dashboard.cards.lowStockSub")}
        link={total > 0 ? { href: "/inventory/low-stock", label: t("dashboard.top.all") } : undefined}
      >
        {rows.length === 0 ? (
          <WidgetClear>{t("dashboard.stock.low.empty")}</WidgetClear>
        ) : (
          <div role="table" aria-label={t("dashboard.stock.low.heading")} className={cn(PRODUCT_TABLE, INK.body)}>
            <div role="rowgroup">
              <div role="row" className={cn(PRODUCT_HEAD, LOW_COLUMNS, INK.head)}>
                <span role="columnheader" className="col-span-2">
                  <span className="sr-only">{t("dashboard.top.product")}</span>
                </span>
                <span role="columnheader" className="ps-1 text-center">
                  {t("dashboard.stock.low.stock")}
                </span>
                {/* About the pill's middle, as the design sets it. */}
                <span role="columnheader" className="justify-self-end pe-[3.5px]">
                  <span className="inline-block w-[69px] text-center">{t("dashboard.stock.low.status")}</span>
                </span>
              </div>
            </div>
            <div role="rowgroup">
              {rows.map((row) => {
                const name = [row.productName, row.variantName].filter(Boolean).join(" · ");
                return (
                  <div role="row" key={`${row.productId}:${row.variantId ?? ""}:${row.locationId}`} className={cn(PRODUCT_ROW, LOW_COLUMNS, INK.rule)}>
                    <span role="cell" className="ps-[11px]">
                      <ProductThumb src={row.image} name={row.productName} look="tile" />
                    </span>
                    <span role="cell" className="min-w-0 ps-[12.5px]">
                      <Link
                        href={`/products/${row.productId}`}
                        className="block truncate hover:underline"
                        title={[name, t("dashboard.stock.low.levels", { onHand: count(row.onHand + 0, locale), point: count(row.reorderPoint, locale) }), row.locationName].filter(Boolean).join(" · ")}
                      >
                        {name}
                      </Link>
                    </span>
                    <span role="cell" className="text-center font-semibold">
                      {count(row.onHand + 0, locale)}
                    </span>
                    <span role="cell" className="justify-self-end">
                      <StatusPill tone="bad">{t("dashboard.stock.low.low")}</StatusPill>
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </WidgetFrame>
    );
  }
  const { rows, total } = await lowStockRows(props.scope, props.limit);
  const link =
    total > 0
      ? { href: "/inventory/low-stock", label: can(props, "purchasing.create") ? t("dashboard.stock.low.order") : t("dashboard.stock.low.all", { count: count(total, locale) }) }
      : undefined;
  return (
    <WidgetFrame
      testId="dashboard-low-stock-list"
      icon={<PackageMinus />}
      tone={rows.some((row) => row.onHand <= 0) ? "warning" : "primary"}
      title={t("dashboard.stock.low.title")}
      subtitle={t("dashboard.stock.low.subtitle")}
      link={link}
    >
      {rows.length === 0 ? (
        <WidgetClear>{t("dashboard.stock.low.empty")}</WidgetClear>
      ) : (
        <WidgetList>
          {rows.map((row) => (
            <li key={`${row.productId}:${row.variantId ?? ""}:${row.locationId}`} className={ROW}>
              <ProductThumb src={row.image} name={row.productName} />
              <div className="min-w-0 flex-1">
                <Link href={`/products/${row.productId}`} className="block truncate text-sm font-medium hover:underline">
                  {[row.productName, row.variantName].filter(Boolean).join(" · ")}
                </Link>
                <p className="truncate text-xs text-muted-foreground">
                  {t("dashboard.stock.low.levels", { onHand: count(row.onHand + 0, locale), point: count(row.reorderPoint, locale) })}
                  {row.locationName ? ` · ${row.locationName}` : ""}
                </p>
                {/* How much of the reorder point is left on the shelf (admin dashboard v2, D8). */}
                <div className="mt-1.5 h-1 rounded-full bg-muted" aria-hidden>
                  <div
                    className={cn("h-full rounded-full", row.onHand <= 0 ? "bg-status-danger" : "bg-status-warning")}
                    style={{ width: `${row.reorderPoint > 0 ? Math.max(4, Math.min(100, (Math.max(0, row.onHand) / row.reorderPoint) * 100)) : 4}%` }}
                  />
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1 text-xs">
                {row.onHand <= 0 ? <Pill tone="danger">{t("dashboard.stock.cards.out")}</Pill> : null}
                {row.incoming > 0 ? (
                  <span className="inline-flex items-center gap-1 text-muted-foreground">
                    <PackageCheck className="size-3.5" aria-hidden />
                    {t("dashboard.stock.low.incoming", { count: count(row.incoming, locale) })}
                  </span>
                ) : row.toOrder > 0 ? (
                  <span className="text-muted-foreground">{t("dashboard.stock.low.toOrder", { count: count(row.toOrder, locale) })}</span>
                ) : null}
              </div>
            </li>
          ))}
        </WidgetList>
      )}
    </WidgetFrame>
  );
}

/** R2: batches to sell first or pull from the shelf. */
export async function ExpiringBatches(props: SectionProps) {
  const { t, locale } = props;
  const { rows, expiring } = await expiringBatches(props.scope);
  return (
    <WidgetFrame
      testId="dashboard-expiring-batches"
      icon={<CalendarClock />}
      tone={rows.some((batch) => batch.expired) ? "danger" : "primary"}
      title={t("dashboard.stock.batches.title")}
      subtitle={t("dashboard.stock.batches.subtitle", { days: EXPIRY_HORIZON_DAYS })}
      link={
        expiring > rows.length && can(props, "reports.inventory")
          ? { href: "/reports/inventory?report=stock-batches&status=expiring30", label: t("dashboard.stock.low.all", { count: count(expiring, locale) }) }
          : undefined
      }
    >
      {rows.length === 0 ? (
        <WidgetEmpty icon={<CalendarClock />}>{t("dashboard.stock.batches.empty")}</WidgetEmpty>
      ) : (
        <WidgetList>
          {rows.map((batch) => (
            <li key={batch.id} className={ROW} data-testid="dashboard-batch">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{batch.product}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {/* A batch known only by its expiry has no number to show; the pill has its day. */}
                  {[shownBatchNumber(batch.number, batch.expiry) ? t("dashboard.stock.batches.batch", { number: batch.number }) : "", batch.branch]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1 text-xs">
                <Pill tone={batch.expired ? "danger" : "warning"}>{batch.expired ? t("dashboard.stock.batches.expired") : day(batch.expiry, locale)}</Pill>
                <span className="text-muted-foreground">{t("dashboard.stock.batches.left", { count: count(batch.onHand, locale) })}</span>
              </div>
            </li>
          ))}
        </WidgetList>
      )}
    </WidgetFrame>
  );
}
