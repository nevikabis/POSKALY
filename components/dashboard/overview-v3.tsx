import { Banknote } from "@/components/icons/i/banknote";
import { CalendarPlus } from "@/components/icons/i/calendar-plus";
import { KeyRound } from "@/components/icons/i/key-round";
import { MapPin } from "@/components/icons/i/map-pin";
import { MonitorSmartphone } from "@/components/icons/i/monitor-smartphone";
import { Pause } from "@/components/icons/filled/pause";
import { ShoppingCart } from "@/components/icons/filled/shopping-cart";
import { Store } from "@/components/icons/i/store";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Vault } from "@/components/icons/i/vault";
import Link from "@/components/language/link";
import { MixBar } from "@/components/charts/mix-bar";
import { CHART_MUTED, chartColor } from "@/components/charts/scale";
import { DashboardStatTrend } from "@/components/common/dashboard-stat-card";
import { IconTile } from "@/components/common/icon-tile";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  HeroActionTiles,
  HeroChange as HeroChangePill,
  HeroFigureCard,
  HeroFigureGrid,
  HeroMoney as HeroMoneyFigure,
  HeroRow,
  HeroStrip,
  HERO_FIGURE_COLUMNS,
  OverviewHero,
  type HeroStatCell,
} from "@/components/dashboard/overview-hero";
import type { SectionProps } from "@/components/dashboard/dashboard-sections";
import { SalesOverviewCard, type SalesOverviewWords } from "@/components/dashboard/sales-overview-card";
import { StoreStatusDialog } from "@/components/dashboard/store-status-dialog";
import { OwnShiftRow, ownShifts } from "@/components/dashboard/till-sections";
import { PANEL, RowAction, WidgetEmpty, WidgetFrame } from "@/components/dashboard/widget-frame";
import { hasPermission } from "@/lib/access/permissions";
import { comparisonOf, dashboardRegisters, dashboardTotals, periodOf } from "@/lib/dashboard/dashboard-data";
import { dashboardBranchPerformance, dashboardKpiExtras, dashboardPosOperations, dashboardSalesOverview } from "@/lib/dashboard/overview-data";
import { changeOf, percentText, type Change } from "@/lib/dashboard/overview-shape";
import { CHART_SPANS, chartSpanDays, isChartSpan, type ChartSpan } from "@/lib/dates/dashboard-period";
import { currencySymbolOf, formatCurrency } from "@/lib/intl/money";
import type { ReportTranslate } from "@/lib/reports/report-text";
import { cn } from "@/lib/utils";

/**
 * The owner's overview, dashboard v3 (2026-10-20), as the web glow-up draws
 * it (W6-T1, DESIGN §7 A6, the phone's Overview): the hero band in the
 * business's colour with the period's one figure, its change, its stat
 * tiles and the quick actions (the page's only figures for the period, W2A-1);
 * then the sales overview, each branch, the till now, and whether the store is open, each
 * in the kit's card anatomy. Server components: each awaits its own read
 * and streams in behind its own Suspense boundary; only the sales overview's
 * chart runs in the browser.
 */

const money = (amount: number, { scope }: Pick<SectionProps, "scope">) => formatCurrency(amount, scope.clock.currency);
const count = (value: number, locale: string) => new Intl.NumberFormat(`${locale}-u-nu-latn`).format(value);

/** "Sunday", the comparison day's weekday, in the reader's language. */
function weekdayOf(day: string, locale: string) {
  return new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { weekday: "long", timeZone: "UTC" }).format(new Date(`${day}T00:00:00.000Z`));
}

/**
 * What the change is measured against (D2 of admin dashboard v2), the
 * comparison window's name, and a figure then in the design's words ("79
 * last Monday", "vs $14.59 last Monday"), or that nothing was sold then; empty for all time.
 */
async function comparisonLabel(props: SectionProps): Promise<{ vs: string; previous: string; was: (value: string) => string; against: (value: string) => string; none: string }> {
  const { t, locale, scope } = props;
  const compare = await comparisonOf(scope);
  if (!compare) return { vs: "", previous: "", was: () => "", against: () => "", none: "" };
  if (compare.basis === "period") {
    return {
      vs: t("dashboard.cards.vsPrevious"),
      previous: t("dashboard.hero.before"),
      was: (value) => t("dashboard.kpi.wasBefore", { value }),
      against: (value) => t("dashboard.kpi.vsBefore", { value }),
      none: t("dashboard.kpi.noneBefore"),
    };
  }
  const weekday = weekdayOf(compare.from, locale);
  return {
    vs: t(compare.until ? "dashboard.hero.vsSameTime" : "dashboard.hero.vsWeekday", { weekday }),
    previous: t("dashboard.hero.lastWeekday", { weekday }),
    was: (value) => t("dashboard.kpi.wasWeekday", { value, weekday }),
    against: (value) => t("dashboard.kpi.vsWeekday", { value, weekday }),
    none: t("dashboard.kpi.noneWeekday", { weekday }),
  };
}

/** Above this a percentage says nothing ("2107%" against a quiet day): the hero shows the comparison without it. */
const HERO_PERCENT_LIMIT = 999;

/** The size of a change in words: "8.2%", a dash where there was nothing before to measure against (W2A-1: not "New"), nothing above 999%. */
function changeSize(change: Change): string {
  if (change.percent === null) return "—";
  return change.percent > HERO_PERCENT_LIMIT ? "" : percentText(change.percent);
}

/**
 * A change as the kit's change pill (DESIGN 4.2, the phone's DeltaPill): the
 * arrow shows the direction (never the colour alone), green where it is good
 * news; a screen reader hears the sign. A dash where there is nothing to
 * compare with.
 */
function ChangeTrend({ change, t, good = "up", label }: { change: Change | null; t: ReportTranslate; good?: "up" | "down"; label?: string }) {
  if (!change) return <span className="text-ink-3">—</span>;
  // Nothing before to compare with: a neutral dash, no arrow in a colour, and for a screen reader why.
  if (change.percent === null) {
    return (
      <span className="text-ink-3">
        <span aria-hidden>—</span>
        <span className="sr-only">{t("dashboard.hero.noEarlier")}</span>
      </span>
    );
  }
  // A trend pill reads a whole percent ("+6%"), as before the glow-up; the hero and tooltips keep one decimal.
  return <DashboardStatTrend value={`${Math.round(change.percent)}%`} direction={change.direction} good={good} label={label} />;
}

/** A report for the period and branch shown. */
function reportHref(props: SectionProps, group: string, report: string, period: { from: string; to: string }) {
  return `/reports/${group}?report=${report}&from=${period.from}&to=${period.to}${props.scope.locationId ? `&location=${props.scope.locationId}` : ""}`;
}

// ------------------------------------------------------------------ the hero (DESIGN §7 A6, the phone's Hero and Aurora)

/*
 * The hero's presentational parts (the frame, the figure card, the frosted cells, the quick-action tiles, the fills) live
 * in the kit (packages/ui/src/components/dashboard/overview-hero.tsx); this file reads the data and passes the words.
 */
export { HeroRow, OverviewHero };

/** The figure in the hero: the formatted amount split around its currency symbol, wherever the currency writes it. */
function HeroMoney({ amount, currency, inverse = false }: { amount: number; currency: string; inverse?: boolean }) {
  const text = formatCurrency(amount, currency);
  const symbol = currencySymbolOf(currency);
  const at = symbol ? text.indexOf(symbol) : -1;
  const [head, tail] = at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at + symbol.length)];
  return <HeroMoneyFigure text={text} head={head} symbol={at < 0 ? "" : symbol} tail={tail} inverse={inverse} />;
}

/** The change against the comparison window as the kit's soft pill. */
function HeroChange({ change, vs, t }: { change: Change | null; vs: string; t: ReportTranslate }) {
  if (!change) return null;
  // A rise from nothing has no percentage: a neutral dash, and for a screen reader why.
  return <HeroChangePill direction={change.direction} size={changeSize(change)} signed={change.percent !== null} vs={vs} unsigned={t("dashboard.hero.noEarlier")} />;
}

/** The gross profit tile's line: the margin, and how much of the sales it covers when some had no cost on them. */
export function marginLine(t: ReportTranslate, totals: { marginPercent: number | null; coverage: number | null }): string {
  if (totals.marginPercent === null) return t("dashboard.cards.marginUnknown");
  const percent = totals.marginPercent.toFixed(1);
  return totals.coverage !== null && totals.coverage < 100
    ? t("dashboard.kpi.marginCosted", { percent, coverage: Math.max(0, Math.floor(totals.coverage)) })
    : t("dashboard.kpi.margin", { percent });
}

/**
 * The hero's figures, from reads the page already makes for the widgets it
 * shows (no read of its own): the period's net sales and its change on the
 * figure card, then up to six stat tiles (HERO, the owner, 26 Nov; all six kept at the CTO's word, 28 Nov): the
 * orders and the average sale (the `kpis` read, when the overview shows the
 * figures), the profit for someone who may see cost, what the open drawers
 * should hold (the `posOperations` read, when shown; only once every open
 * drawer is listed with its cash, else it is left out rather than shown
 * short), then the customers and the returns (the `kpis` read; the customers carry the new-customers line) until there
 * are six. These are the page's only period figures (W2A-1: the row of
 * cards below the hero that repeated them is gone). A figure the page does
 * not read is left out and the tiles close up. Nothing to show, nothing drawn.
 */
export async function HeroFigures(props: SectionProps & { sales: boolean; drawers: boolean }) {
  const { t, locale, scope } = props;
  const [totals, labels, ops, period, extras] = await Promise.all([
    props.sales ? dashboardTotals(scope) : null,
    props.sales ? comparisonLabel(props) : null,
    props.drawers ? dashboardPosOperations(scope) : null,
    props.sales ? periodOf(scope) : null,
    props.sales ? dashboardKpiExtras(scope) : null,
  ]);
  const before = totals?.previous ?? null;
  const drawerCash =
    ops && ops.open > 0 && ops.drawers.length === ops.open && ops.drawers.every((drawer) => drawer.expectedCash !== null)
      ? ops.drawers.reduce((sum, drawer) => sum + (drawer.expectedCash ?? 0), 0)
      : null;
  const open = (name: string) => t("dashboard.kpi.open", { name });
  const cells: HeroStatCell[] = [];
  if (totals && labels && period) {
    const orders = t("dashboard.kpi.orders");
    const average = t("reports.columns.average");
    cells.push({
      key: "orders",
      label: orders,
      value: count(totals.sales, locale),
      sub: before ? (before.sales ? labels.was(count(before.sales, locale)) : labels.none) : undefined,
      href: reportHref(props, "sales", "sales-by-hour", period),
      open: open(orders),
    });
    cells.push({
      key: "average",
      label: average,
      value: money(totals.avgBasket, props),
      sub: before ? (before.sales ? labels.against(money(before.avgBasket, props)) : labels.none) : undefined,
      href: reportHref(props, "sales", "sales-by-day", period),
      open: open(average),
    });
  }
  if (totals && labels && period && scope.viewer.canViewCost) {
    // The gross margin on the sales whose cost is known (no expenses come off it), so it is not called Profit: the
    // Financial Summary's Net profit comes from the books (POS-048). Costed part under 100% says how much it covers.
    const profit = t("dashboard.kpi.profit");
    cells.push({
      key: "profit",
      label: profit,
      value: totals.margin === null ? "—" : money(totals.margin, props),
      sub: marginLine(t, totals),
      href: reportHref(props, "profit", "profit-by-period", period),
      open: open(profit),
    });
  }
  if (ops && drawerCash !== null) {
    const drawers = t("dashboard.pos.drawers");
    cells.push({
      key: "drawer",
      label: drawers,
      value: money(drawerCash, props),
      sub: `${t("dashboard.pos.drawersOpen", { open: count(ops.open, locale), registers: count(ops.registers, locale) })} · ${t("dashboard.pos.expected")}`,
      href: "/sales/register-sessions?status=open",
      open: t("dashboard.pos.drawersLink"),
    });
  }
  if (totals && labels && period) {
    const customers = t("dashboard.kpi.customers");
    const returns = t("dashboard.kpi.returns");
    cells.push({
      key: "customers",
      label: customers,
      value: count(totals.customers, locale),
      sub: extras?.newCustomers != null ? t("dashboard.kpi.newCustomers", { count: count(extras.newCustomers, locale) }) : before ? labels.was(count(before.customers, locale)) : undefined,
      href: reportHref(props, "sales", "sales-by-customer", period),
      open: open(customers),
    });
    cells.push({
      key: "returns",
      label: returns,
      value: money(totals.returns, props),
      sub: before ? labels.was(money(before.returns, props)) : undefined,
      href: "/sales/returns",
      open: open(returns),
    });
  }
  if (!totals && cells.length === 0) return null;
  return (
    // The owner, 26 Nov (HERO): the period's figure on a dark grey card, equal stat tiles two a row beside it, the
    // quick actions at the end of the row.
    <HeroFigureGrid split={Boolean(totals && labels && cells.length > 0)}>
      {totals && labels ? (
        <HeroFigureCard
          label={t("dashboard.kpi.net")}
          periodLabel={props.periodLabel}
          report={period ? { href: reportHref(props, "sales", "sales-by-day", period), label: t("dashboard.kpi.net") } : undefined}
          money={<HeroMoney amount={totals.net} currency={scope.clock.currency} inverse />}
          change={<HeroChange change={before ? changeOf(totals.net, before.net) : null} vs={labels.vs} t={t} />}
        />
      ) : null}
      {cells.length > 0 ? <HeroStrip cells={cells} /> : null}
    </HeroFigureGrid>
  );
}

/** The hero's figures while they are read: the card and four tiles as quiet blocks in their places. */
export function HeroFiguresLoading() {
  const bar = "bg-muted animate-pulse motion-reduce:animate-none";
  return (
    <div className={cn("grid min-w-0 gap-3", HERO_FIGURE_COLUMNS)} aria-busy="true">
      <div className={cn(bar, "rounded-card min-h-44")} />
      <div className="grid grid-cols-2 gap-3">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className={cn(bar, "rounded-card h-24")} />
        ))}
      </div>
    </div>
  );
}

/** D-819: the hotel's front-office keys (the menu's Front desk and Room map entries, navigation/nav.ts). */
const HOTEL_DESK_KEYS = ["hotel.view", "hotel.reserve", "hotel.setup", "hotel.front_desk", "hotel.folio", "hotel.deposits"];

/**
 * The hero's quick actions (the phone's QuickAction tiles): a new sale, the
 * held orders and the open drawers, the addresses and keys the till's own
 * quick actions use, each only to someone who may open it. The first is the
 * shop's accent (the one colour the hero keeps); the others are quiet.
 */
export function HeroActions(props: SectionProps & { hotel?: boolean }) {
  const { t } = props;
  const can = (required: string | readonly string[]) => hasPermission(props.scope.viewer.permissions, required);
  // posify-cloud (HC hotel dashboard, D-819): a hotel shop's quick actions are the front office's, not the till's.
  const actions = props.hotel
    ? [
        { key: "newReservation", href: "/hotel/reservations", icon: CalendarPlus, label: t("dashboard.till.quick.newReservation"), show: can("hotel.reserve") },
        { key: "checkIn", href: "/hotel/front-desk", icon: KeyRound, label: t("dashboard.till.quick.checkIn"), show: can(HOTEL_DESK_KEYS) },
        { key: "roomMap", href: "/hotel/room-map", icon: MapPin, label: t("dashboard.till.quick.roomMap"), show: can(HOTEL_DESK_KEYS) },
      ].filter((action) => action.show)
    : [
        { key: "newSale", href: "/pos", icon: ShoppingCart, label: t("dashboard.till.quick.newSale"), show: can("pos.access") },
        { key: "held", href: "/pos?open=held", icon: Pause, label: t("dashboard.till.quick.held"), show: can("pos.access") },
        { key: "drawers", href: "/sales/register-sessions?status=open", icon: Vault, label: t("dashboard.pos.drawers"), show: can("sales.view") },
      ].filter((action) => action.show);
  if (actions.length === 0) return null;
  return <HeroActionTiles label={t("dashboard.till.quick.title")} actions={actions} />;
}

// ------------------------------------------------------------------ sales overview

/**
 * The sales overview's card: the chart's own section (sales-overview-card.tsx)
 * on the kit's card surface, its padding the card's 20px.
 */
const SALES_CARD = cn(PANEL, "px-5 [&>section]:pt-5 [&>section]:pb-5");

/**
 * The period's net sales as bars over the comparison window's grey ones;
 * the chart is the browser's (sales-overview-card.tsx). It reads its own
 * span when one is picked (`?chart=`), else the page's period.
 */
export async function SalesOverviewSection(props: SectionProps & { chartSpan?: ChartSpan | null }) {
  const { t, locale } = props;
  const span = props.chartSpan ?? null;
  // i18n-prefix: dashboard.salesOverview.span.
  const spanName = (option: ChartSpan) => t(`dashboard.salesOverview.span.${option}`);
  const scope = span ? { ...props.scope, period: chartSpanDays(span, props.scope.clock.today) } : props.scope;
  const periodLabel = span ? spanName(span) : props.periodLabel;
  const [overview, labels] = await Promise.all([dashboardSalesOverview(scope), comparisonLabel({ ...props, scope })]);
  const pageKey = props.scope.period?.key ?? "today";
  const picked = span ?? (isChartSpan(pageKey) ? pageKey : "page");
  const each =
    overview.bucket === "slot"
      ? t("dashboard.salesOverview.bySlot", { period: periodLabel })
      : overview.bucket === "day"
        ? t("dashboard.salesOverview.byDay", { period: periodLabel })
        : t("dashboard.salesOverview.byMonth", { period: periodLabel });
  const words: SalesOverviewWords = {
    title: t("dashboard.salesOverview.title"),
    // What the grey bars are, said once beside what the coloured ones are; nothing when the comparison sold nothing.
    subtitle: labels.previous && overview.points.some((point) => (point.previous ?? 0) !== 0) ? `${each} · ${t("dashboard.salesOverview.greyIs", { previous: labels.previous })}` : each,
    sales: t("dashboard.salesOverview.sales"),
    channel: { all: t("dashboard.salesOverview.all"), till: t("dashboard.salesOverview.till"), office: t("dashboard.salesOverview.office") },
    channelLabel: t("dashboard.salesOverview.channel"),
    previous: labels.previous,
    now: t("dashboard.salesOverview.now"),
    notYet: t("dashboard.salesOverview.notYet"),
    column:
      overview.bucket === "slot"
        ? t("dashboard.salesOverview.time")
        : overview.bucket === "day"
          ? t("dashboard.salesOverview.day")
          : t("dashboard.salesOverview.month"),
    empty: t("dashboard.salesOverview.empty"),
  };
  const options = CHART_SPANS.map((option) => ({ value: option, label: spanName(option) }));
  return (
    <div className={SALES_CARD}>
      <SalesOverviewCard
        data={overview}
        words={words}
        currency={scope.clock.currency}
        locale={locale}
        span={{
          value: picked,
          // A page period the chart has no span for (all time, picked days) is its first choice.
          options: picked === "page" ? [{ value: "page", label: props.periodLabel }, ...options] : options,
          label: t("dashboard.salesOverview.spanLabel"),
        }}
      />
    </div>
  );
}

export function SalesOverviewLoading() {
  return (
    <div className={cn(PANEL, "p-5")} aria-busy="true">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Skeleton className="rounded-tile size-8 shrink-0" />
          <div className="space-y-2">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-48" />
          </div>
        </div>
        <Skeleton className="h-9 w-40 rounded-full" />
        <Skeleton className="h-9 w-56 rounded-full" />
      </div>
      <Skeleton className="mt-6 h-72 w-full sm:h-80" />
    </div>
  );
}

// ------------------------------------------------------------------ branches

/** The card table's head and cells (DESIGN 4.6): the head on Subtle in Caption Ink 3, rows 44px+ under a hairline. */
const BRANCH_HEAD = "bg-subtle text-caption text-ink-3 h-9 px-3 text-start align-middle font-medium first:ps-5 last:pe-5";
const BRANCH_CELL = "h-14 px-3 align-middle first:ps-5 last:pe-5";

/**
 * Each branch's period: net sales, orders, profit (with the cost key) and
 * the change against the comparison window. The branch the page is
 * filtered to is marked (the leader when it shows every branch).
 */
export async function BranchPerformanceSection(props: SectionProps) {
  const { t, locale, scope } = props;
  const showProfit = scope.viewer.canViewCost;
  const [{ rows }, period] = await Promise.all([dashboardBranchPerformance(scope), periodOf({ ...scope, locationId: null })]);
  const picked = scope.locationId;
  const marked = picked ?? rows[0]?.id ?? null;
  return (
    <WidgetFrame
      testId="dashboard-branch-performance"
      icon={<Store />}
      title={t("dashboard.branches.title")}
      link={{ href: `/reports/sales?report=sales-by-branch&from=${period.from}&to=${period.to}`, label: t("dashboard.branches.viewAll") }}
    >
      {rows.length === 0 ? (
        <WidgetEmpty icon={<Store />}>{t("dashboard.branches.empty")}</WidgetEmpty>
      ) : (
        // Edge to edge in the card; relative, so the change's words for screen readers scroll with the table rather than widening the page.
        <div className="relative -mx-5 overflow-x-auto" tabIndex={0}>
          <table className="text-small text-ink w-full min-w-[36rem] table-fixed">
            <colgroup>
              <col className={showProfit ? "w-[30%]" : "w-[38%]"} />
              <col className={showProfit ? "w-[20%]" : "w-[24%]"} />
              <col className={showProfit ? "w-[15%]" : "w-[18%]"} />
              {showProfit ? <col className="w-[18%]" /> : null}
              <col />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className={BRANCH_HEAD}>{t("dashboard.branches.branch")}</th>
                <th scope="col" className={cn(BRANCH_HEAD, "text-end")}>{t("dashboard.kpi.net")}</th>
                <th scope="col" className={cn(BRANCH_HEAD, "text-end")}>{t("dashboard.kpi.orders")}</th>
                {showProfit ? <th scope="col" className={cn(BRANCH_HEAD, "text-end")}>{t("dashboard.kpi.profit")}</th> : null}
                <th scope="col" className={BRANCH_HEAD}>{t("dashboard.branches.change")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const mark = row.id === marked;
                const figure = cn(BRANCH_CELL, "text-end tabular-nums", mark && "font-semibold");
                return (
                  <tr
                    key={row.id}
                    className={cn("border-border border-t", mark ? "bg-action-soft" : "hover:bg-subtle")}
                    aria-current={row.id === picked ? "true" : undefined}
                    data-testid="dashboard-branch-row"
                    data-marked={mark || undefined}
                  >
                    <th scope="row" className={cn(BRANCH_CELL, "text-start font-normal")}>
                      <span className="flex min-w-0 items-center gap-3">
                        <IconTile icon={<Store />} size="sm" />
                        <span className={cn("truncate", mark && "text-action-ink font-semibold")}>{row.name}</span>
                      </span>
                    </th>
                    <td className={figure}>{money(row.net, props)}</td>
                    <td className={figure}>{count(row.sales, locale)}</td>
                    {showProfit ? (
                      <td className={figure} title={row.marginPercent !== null ? t("dashboard.kpi.margin", { percent: row.marginPercent.toFixed(1) }) : undefined}>
                        {row.margin === null ? "—" : money(row.margin, props)}
                      </td>
                    ) : null}
                    <td className={BRANCH_CELL}>
                      <ChangeTrend change={row.change} t={t} />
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

// ------------------------------------------------------------------ the till now

// i18n-prefix: pos.tenders.
/** A way of paying in the reader's words; one the code does not know reads as the refund kind the reports name. */
function methodName(method: string, t: ReportTranslate) {
  const known = ["cash", "card", "bank", "manual", "store_credit", "loyalty", "gift_card", "credit"];
  return known.includes(method) ? t(`pos.tenders.${method}`) : t(`reports.values.refund_${method}`);
}

/**
 * The till now, whatever the period: today's money by way of paying as the
 * kit's mix bar (the series colours in order, "other" in the comparison
 * grey), the drawers open with what each should hold, a drawer left open
 * from an earlier day first and red, and today's voids, returns and counts
 * waiting for a yes.
 */
export async function PosOperationsSection(props: SectionProps) {
  const { t, locale, scope } = props;
  const ops = await dashboardPosOperations(scope);
  const positive = ops.payments.filter((entry) => entry.amount > 0);
  const slices = positive.length > 6 ? [...positive.slice(0, 6), { method: "other", amount: positive.slice(6).reduce((sum, entry) => sum + entry.amount, 0) }] : positive;
  const taken = slices.reduce((sum, entry) => sum + entry.amount, 0);
  const time = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { hour: "numeric", minute: "2-digit", timeZone: scope.clock.timezone });
  const dayAndTime = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: scope.clock.timezone });
  const sliceName = (method: string) => (method === "other" ? t("dashboard.pos.otherMethods") : methodName(method, t));
  const tile = "rounded-control bg-subtle min-w-0 px-3 py-2";
  return (
    <WidgetFrame
      testId="dashboard-pos-operations"
      icon={<MonitorSmartphone />}
      title={t("dashboard.pos.title")}
      aside={
        <Badge variant="chip" dot="success">
          {t("dashboard.live.label")}
        </Badge>
      }
      link={{ href: "/sales/register-sessions?status=open", label: t("dashboard.pos.drawersLink") }}
    >
      {slices.length === 0 ? (
        <WidgetEmpty icon={<Banknote />}>{t("dashboard.pos.noPayments")}</WidgetEmpty>
      ) : (
        <div className="min-w-0">
          <p className="text-caption text-ink-3 font-medium">{t("dashboard.pos.payments")}</p>
          <p className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="text-figure-m text-ink truncate tabular-nums">{money(taken, props)}</span>
            <span className="text-small text-ink-3">{t("dashboard.pos.taken")}</span>
          </p>
          <MixBar
            className="mt-3"
            parts={slices.map((slice, index) => ({ label: sliceName(slice.method), value: slice.amount, color: slice.method === "other" ? CHART_MUTED : chartColor(index) }))}
            format={(value) => money(value, props)}
            label={t("dashboard.pos.payments")}
          />
        </div>
      )}

      <div className="mt-5">
        <p className="text-caption text-ink-3 flex items-baseline justify-between gap-2 font-medium">
          <span>{t("dashboard.pos.drawers")}</span>
          <span className="tabular-nums">{t("dashboard.pos.drawersOpen", { open: count(ops.open, locale), registers: count(ops.registers, locale) })}</span>
        </p>
        {ops.drawers.length === 0 ? (
          <p className="text-small text-ink-3 border-border mt-2 border-t pt-3">{t("dashboard.pos.noDrawers")}</p>
        ) : (
          <ul className="divide-border border-border mt-2 divide-y border-t">
            {ops.drawers.map((drawer) => (
              <li key={drawer.id} className="flex items-center gap-3 py-2.5" data-testid={drawer.stale ? "dashboard-pos-drawer-stale" : "dashboard-pos-drawer"}>
                <IconTile icon={drawer.stale ? <TriangleAlert /> : <MonitorSmartphone />} tone={drawer.stale ? "danger" : "neutral"} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="text-small text-ink truncate">{[drawer.branch, drawer.register].filter(Boolean).join(" · ")}</p>
                  <p className={cn("text-caption truncate", drawer.stale ? "text-status-danger-ink" : "text-ink-3")}>
                    {drawer.stale
                      ? t("dashboard.pos.leftOpen", { cashier: drawer.cashier || t("dashboard.activity.someone"), since: dayAndTime.format(new Date(drawer.openedAt)) })
                      : t("dashboard.pos.openSince", { cashier: drawer.cashier || t("dashboard.activity.someone"), time: time.format(new Date(drawer.openedAt)) })}
                  </p>
                </div>
                {drawer.stale ? (
                  <RowAction href={`/sales/register-sessions/${drawer.id}`}>{t("dashboard.pos.close")}</RowAction>
                ) : drawer.expectedCash !== null ? (
                  <p className="text-small text-ink shrink-0 text-end font-medium tabular-nums">
                    {money(drawer.expectedCash, props)}
                    <span className="text-caption text-ink-3 block font-normal">{t("dashboard.pos.expected")}</span>
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {ops.open > ops.drawers.length ? (
          <Link href="/sales/register-sessions?status=open" className="text-caption text-action-ink mt-1 inline-block font-medium hover:underline">
            {t("dashboard.pos.more", { count: count(ops.open - ops.drawers.length, locale) })}
          </Link>
        ) : null}
      </div>

      <dl className={cn("mt-4 grid gap-2", ops.varianceToApprove === null ? "grid-cols-2" : "grid-cols-3")}>
        <div className={tile}>
          <dt className="text-caption text-ink-3 truncate">{t("dashboard.pos.voids")}</dt>
          <dd className="text-body text-ink font-semibold tabular-nums">{count(ops.voids, locale)}</dd>
        </div>
        <div className={tile}>
          <dt className="text-caption text-ink-3 truncate">{t("dashboard.kpi.returns")}</dt>
          <dd className="text-body text-ink font-semibold tabular-nums">{count(ops.returns, locale)}</dd>
        </div>
        {ops.varianceToApprove !== null ? (
          <div className={tile}>
            <dt className="text-caption text-ink-3 truncate">{t("dashboard.pos.variance")}</dt>
            <dd className={cn("text-body font-semibold tabular-nums", ops.varianceToApprove > 0 ? "text-status-warning-ink" : "text-ink")}>{count(ops.varianceToApprove, locale)}</dd>
          </div>
        ) : null}
      </dl>
    </WidgetFrame>
  );
}

// ------------------------------------------------------------------ the header

/**
 * "Store is open" while any drawer is open at the branches shown, grey when
 * none is. It opens the store dialog with the viewer's own shift (their way
 * back to the till, and closing it), the overview's one place for it; a
 * drawer of theirs left from an earlier day marks the chip amber.
 */
export async function StoreStatus(props: SectionProps) {
  const { t, locale } = props;
  const [{ open, registers }, mine] = await Promise.all([dashboardRegisters(props.scope), ownShifts(props)]);
  if (registers === 0 && mine.length === 0) return null;
  const stale = mine.some((shift) => shift.staleness === "earlierDay");
  return (
    <StoreStatusDialog
      open={open > 0}
      label={t(open > 0 ? "dashboard.store.open" : "dashboard.store.closed")}
      detail={t("dashboard.store.drawers", { open: count(open, locale), registers: count(registers, locale) })}
      attention={stale ? t("dashboard.store.attention") : ""}
      shiftTitle={t("dashboard.store.yourShift")}
      drawersLink={t("dashboard.store.allDrawers")}
    >
      {mine.length === 0 ? (
        <p className="rounded-control border-border-strong text-small text-ink-3 border border-dashed px-4 py-3" data-testid="dashboard-store-no-shift">
          {t("dashboard.store.noShift")}
        </p>
      ) : (
        mine.map((shift) => <OwnShiftRow key={shift.id} shift={shift} props={props} stacked />)
      )}
    </StoreStatusDialog>
  );
}
