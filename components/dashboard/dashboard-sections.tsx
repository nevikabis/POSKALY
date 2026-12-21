import { HandCoins } from "@/components/icons/i/hand-coins";
import { PackageX } from "@/components/icons/i/package-x";
import { ShoppingBag } from "@/components/icons/i/shopping-bag";
import { Star } from "@/components/icons/i/star";
import { Vault } from "@/components/icons/i/vault";
import Link from "@/components/language/link";
import { DashboardStatCard } from "@/components/common/dashboard-stat-card";
import { Skeleton } from "@/components/ui/skeleton";
import { ProductThumb } from "@/components/dashboard/product-thumb";
import { INK, PANEL, PRODUCT_HEAD, PRODUCT_ROW, PRODUCT_TABLE, WidgetEmpty, WidgetFrame } from "@/components/dashboard/widget-frame";
import { formatCurrency } from "@/lib/intl/money";
import { dashboardDues, dashboardLowStock, dashboardRegisters, dashboardTopProducts, periodOf, type DashboardScope } from "@/lib/dashboard/dashboard-data";
import type { ReportTranslate } from "@/lib/reports/report-text";
import { cn } from "@/lib/utils";

/**
 * The dashboard's sections, as server components: each awaits its own
 * query, so each streams in behind its own Suspense boundary, and a card
 * ships no JavaScript. The loading state is the same card with `loading`,
 * so nothing in the grid moves when the figures land. The overview's sales
 * card, charts and feeds live in overview-widgets.tsx.
 */

export interface SectionProps {
  scope: DashboardScope;
  t: ReportTranslate;
  locale: string;
  /** The period's name ("Last 7 days") or its dates, for the sections' subtitles. */
  periodLabel: string;
  /** Posmic D-819: a hotel shop (`hasFeature("hotel.pms")`): its quick actions are the front office's. */
  hotel?: boolean;
}

/** A figure of how things stand now may be drawn as the smaller tile (widget-registry.tsx). */
type CardProps = SectionProps & { compact?: boolean };

const money = (amount: number, { scope }: Pick<SectionProps, "scope">) => formatCurrency(amount, scope.clock.currency);
const count = (value: number, locale: string) => new Intl.NumberFormat(`${locale}-u-nu-latn`).format(value);

const CARD_IDS = {
  registers: "dashboard-registers",
  lowStock: "dashboard-low-stock",
  dues: "dashboard-dues",
} as const;

/** Drawers open now; red, and saying how many, when any was left open from an earlier day by anyone. */
export async function RegistersCard(props: CardProps) {
  const { open, registers, stale } = await dashboardRegisters(props.scope);
  return (
    <DashboardStatCard
      data-testid={CARD_IDS.registers}
      href="/sales/register-sessions?status=open"
      compact={props.compact}
      icon={<Vault />}
      tone={stale > 0 ? "danger" : open > 0 ? "primary" : "neutral"}
      label={props.t("dashboard.cards.openRegisters")}
      value={count(open, props.locale)}
      subLabel={
        stale > 0
          ? props.t("dashboard.cards.openRegistersStale", { count: count(stale, props.locale) })
          : props.t("dashboard.cards.openRegistersSub", { registers: count(registers, props.locale) })
      }
    />
  );
}

export async function LowStockCard(props: CardProps) {
  const items = await dashboardLowStock(props.scope);
  return (
    <DashboardStatCard
      data-testid={CARD_IDS.lowStock}
      href="/inventory/low-stock"
      compact={props.compact}
      icon={<PackageX />}
      tone={items > 0 ? "warning" : "success"}
      label={props.t("dashboard.cards.lowStock")}
      value={count(items, props.locale)}
      subLabel={props.t("dashboard.cards.lowStockSub")}
    />
  );
}

export async function DuesCard(props: CardProps) {
  const dues = await dashboardDues(props.scope);
  return (
    <DashboardStatCard
      data-testid={CARD_IDS.dues}
      compact={props.compact}
      icon={<HandCoins />}
      tone={dues.amount > 0 ? "primary" : "neutral"}
      label={props.t("dashboard.cards.dues")}
      value={money(dues.amount, props)}
      subLabel={props.t("dashboard.cards.duesSub", { sales: count(dues.sales, props.locale), customers: count(dues.customers, props.locale) })}
    />
  );
}

export function CardLoading({ label, icon, compact }: { label: string; icon: React.ReactNode; compact?: boolean }) {
  return <DashboardStatCard loading compact={compact} icon={icon} label={label} value={null} />;
}

/** The best sellers' columns: rank, picture, then name, units and money (the name takes what is left, two lines before it is cut). */
const TOP_COLUMNS = "grid-cols-[2rem_2.75rem_minmax(0,1fr)_2.5rem_6rem] gap-x-2";

/** The period's best sellers (D7), as the design's table: rank, picture and name, units and money, most units first. */
export async function TopProductsSection(props: SectionProps) {
  const { t, locale, scope } = props;
  const [products, period] = await Promise.all([dashboardTopProducts(scope), periodOf(scope)]);
  return (
    <WidgetFrame
      testId="dashboard-top-products"
      icon={<Star />}
      title={t("dashboard.top.title")}
      subtitle={t("dashboard.top.subtitleFor", { period: props.periodLabel })}
      link={{
        href: `/reports/sales?report=sales-by-product&from=${period.from}&to=${period.to}${scope.locationId ? `&location=${scope.locationId}` : ""}`,
        label: t("dashboard.top.all"),
      }}
    >
      {products.length === 0 ? (
        <WidgetEmpty icon={<ShoppingBag />}>{t("dashboard.top.emptyFor")}</WidgetEmpty>
      ) : (
        <div role="table" aria-label={t("dashboard.top.title")} className={cn(PRODUCT_TABLE, INK.body)}>
          <div role="rowgroup">
            <div role="row" className={cn(PRODUCT_HEAD, TOP_COLUMNS, INK.head)}>
              <span role="columnheader" className="col-span-3">
                <span className="sr-only">{t("dashboard.top.product")}</span>
              </span>
              <span role="columnheader" className="text-center">
                {t("dashboard.top.qty")}
              </span>
              <span role="columnheader" className="text-end">
                {t("dashboard.top.revenue")}
              </span>
            </div>
          </div>
          <div role="rowgroup">
            {products.map((product, index) => (
              // A product's variants each have a row (Hoodie / S, Hoodie / M): the product alone is not a key.
              <div role="row" key={`${product.productId}:${index}`} className={cn(PRODUCT_ROW, TOP_COLUMNS, INK.rule)}>
                <span role="cell" className="ps-2">
                  <span className={cn("text-caption text-ink-2 flex size-6 items-center justify-center rounded-full font-semibold tabular-nums", INK.tile)}>{index + 1}</span>
                </span>
                <span role="cell">
                  <ProductThumb src={product.image} name={product.name} look="tile" />
                </span>
                <span role="cell" className="min-w-0">
                  <Link href={`/products/${product.productId}`} className="line-clamp-2 break-words hover:underline" title={product.category ? `${product.name} · ${product.category}` : product.name}>
                    {product.name}
                  </Link>
                </span>
                <span role="cell" className="text-center tabular-nums">
                  {count(product.qty, locale)}
                </span>
                <span role="cell" className="truncate text-end font-medium tabular-nums">
                  {money(product.collected, props)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </WidgetFrame>
  );
}

export function TopProductsLoading() {
  return (
    <section className={cn(PANEL, "p-5")} aria-busy="true">
      <div className="flex min-h-11 items-center gap-3">
        <Skeleton className="rounded-tile size-8 shrink-0" />
        <div className="flex-1 space-y-1.5">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-3 w-36" />
        </div>
      </div>
      <div className="mt-4 space-y-4">
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className="flex items-center gap-3">
            <Skeleton className="size-6 shrink-0 rounded-full" />
            <Skeleton className="rounded-control size-11 shrink-0" />
            <Skeleton className="h-3.5 flex-1" style={{ maxWidth: `${45 + ((index * 17) % 30)}%` }} />
            <Skeleton className="h-3.5 w-8" />
            <Skeleton className="h-3.5 w-16" />
          </div>
        ))}
      </div>
    </section>
  );
}
