import { cache, type ReactNode } from "react";
import { Ban } from "@/components/icons/i/ban";
import { Banknote } from "@/components/icons/i/banknote";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { CalendarDays } from "@/components/icons/i/calendar-days";
import { LayoutGrid } from "@/components/icons/i/layout-grid";
import { PackageX } from "@/components/icons/i/package-x";
import { Receipt } from "@/components/icons/i/receipt";
import { ShoppingCart } from "@/components/icons/i/shopping-cart";
import { Truck } from "@/components/icons/filled/truck";
import { Undo2 } from "@/components/icons/i/undo-2";
import Link from "@/components/language/link";
import { Ranked } from "@/components/charts/ranked";
import { Badge } from "@/components/ui/badge";
import { DashboardStatCard } from "@/components/common/dashboard-stat-card";
import { IconTile, type IconTileTone } from "@/components/common/icon-tile";
import type { SectionProps } from "@/components/dashboard/dashboard-sections";
import { WidgetEmpty, WidgetFrame } from "@/components/dashboard/widget-frame";
import { dashboardActivity, dashboardBusyHours, dashboardCategoryMix, type ActivityItem } from "@/lib/dashboard/overview-data";
import { BUSY_HOURS_DAYS } from "@/lib/dashboard/overview-shape";
import { stockFigures } from "@/lib/dashboard/stock-data";
import { businessDay } from "@/lib/dates/business-time";
import { formatCurrency } from "@/lib/intl/money";
import { STATUS_CLASSES, STATUS_ICON_CLASSES, statusOf, type StatusDomain, type StatusState } from "@/lib/status-registry";
import { cn } from "@/lib/utils";

/**
 * The owner's overview beyond its figures (admin dashboard v2, 2026-10-19;
 * web glow-up W6-T1, DESIGN §7 A6): the tiles of how stock stands (D4), the
 * category mix (D6), the latest transactions (D9) and the busy hours (D10),
 * each in the kit's card anatomy (WidgetFrame: icon tile, Title 3, "See all
 * →"). The period's figures, the sales overview, the branches and the till
 * now are dashboard v3's (overview-v3.tsx). Server components: each awaits
 * its own read and streams in behind its own Suspense boundary.
 */

const money = (amount: number, { scope }: Pick<SectionProps, "scope">) => formatCurrency(amount, scope.clock.currency);
const count = (value: number, locale: string) => new Intl.NumberFormat(`${locale}-u-nu-latn`).format(value);

/** The stock figures once per render, for the tiles that share them. */
const stockNow = cache(stockFigures);

/**
 * A status as the one registry draws it (P3: an icon, a word and a colour),
 * for a server widget: the table's cell look (icon and word, no pill) or the
 * soft pill. The word is the widget's own, read from the server's catalogue.
 */
export function RegistryStatus<D extends StatusDomain>({ domain, state, label, look = "cell" }: { domain: D; state: StatusState<D>; label: string; look?: "cell" | "pill" }) {
  const entry = statusOf(domain, state);
  const classes = STATUS_CLASSES[entry.family];
  const Icon = entry.icon;
  return look === "cell" ? (
    <span className={cn("text-small inline-flex min-w-0 items-center gap-1.5 font-medium", classes.ink)} data-status={String(state)}>
      <Icon aria-hidden className={cn("size-4 shrink-0", STATUS_ICON_CLASSES[entry.family])} />
      <span className="truncate">{label}</span>
    </span>
  ) : (
    <span className={cn("text-caption inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium whitespace-nowrap", classes.soft, classes.ink, classes.line)} data-status={String(state)}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {label}
    </span>
  );
}

// ------------------------------------------------------------------ D4

type TileProps = SectionProps & { compact?: boolean };

export async function StockOutTile(props: TileProps) {
  const { t, locale } = props;
  const figures = await stockNow(props.scope);
  return (
    <DashboardStatCard
      data-testid="dashboard-stock-out"
      href="/inventory/low-stock?status=out"
      compact
      icon={<PackageX />}
      tone={figures.negative > 0 ? "danger" : figures.out > 0 ? "warning" : "success"}
      label={t("dashboard.stock.cards.out")}
      value={count(figures.out, locale)}
      subLabel={figures.negative > 0 ? t("dashboard.stock.cards.negativeSub", { count: count(figures.negative, locale) }) : t("dashboard.stock.cards.outSub")}
    />
  );
}

export async function InTransitTile(props: TileProps) {
  const { t, locale } = props;
  const figures = await stockNow(props.scope);
  return (
    <DashboardStatCard
      data-testid="dashboard-stock-transit"
      href="/inventory/transfers?status=in_transit"
      compact
      icon={<Truck />}
      tone={figures.inTransit > 0 ? "primary" : "neutral"}
      label={t("dashboard.stock.cards.transit")}
      value={count(figures.inTransit, locale)}
      subLabel={t("dashboard.stock.cards.transitSub")}
    />
  );
}

// ------------------------------------------------------------------ D6

/**
 * D6: the period's net sales by category as ranked bars (up to five
 * categories and the rest as "other": more parts than a donut reads well,
 * DESIGN 4.11), largest first and "other" last as the read gives them, the
 * total above them in whole units (the exact one in its tooltip).
 */
export async function CategoryMix(props: SectionProps) {
  const { t, locale, scope } = props;
  const { slices, total } = await dashboardCategoryMix(scope);
  // Whole units only ("$1,280"), a million and more as "$1.2M"; the exact total in its tooltip.
  const whole = formatCurrency(total, scope.clock.currency, undefined, { maximumFractionDigits: 0, notation: total >= 1_000_000 ? "compact" : "standard" });
  const nameOf = (slice: (typeof slices)[number]) =>
    slice.key === "other" ? t("dashboard.category.other", { count: count(slice.rows ?? 0, locale) }) : slice.key === null ? t("reports.values.noCategory") : slice.name;
  return (
    <WidgetFrame
      testId="dashboard-category-mix"
      icon={<LayoutGrid />}
      title={t("dashboard.category.title")}
      subtitle={t("dashboard.category.subtitle", { period: props.periodLabel })}
    >
      {slices.length === 0 ? (
        <WidgetEmpty icon={<LayoutGrid />}>{t("dashboard.top.emptyFor")}</WidgetEmpty>
      ) : (
        <>
          <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="text-figure-l text-ink truncate tabular-nums" title={money(total, props)}>
              {whole}
            </span>
            <span className="text-small text-ink-3">{t("dashboard.category.total")}</span>
          </p>
          <Ranked
            className="mt-4"
            sorted={false}
            data={slices.map((slice) => ({ label: nameOf(slice), value: Math.max(0, slice.amount) }))}
            format={(value) => money(value, props)}
            label={t("dashboard.category.title")}
          />
        </>
      )}
    </WidgetFrame>
  );
}

// ------------------------------------------------------------------ D9

/** Each kind's icon tile: a sale grey, a return and a void in their status's family (the registry's sale states). */
const KIND_LOOK: Record<ActivityItem["kind"], { icon: ReactNode; tone: IconTileTone }> = {
  sale: { icon: <ShoppingCart />, tone: "neutral" },
  return: { icon: <Undo2 />, tone: "warning" },
  void: { icon: <Ban />, tone: "danger" },
};

/** The card table's head and cells (DESIGN 4.6): the head on Subtle in Caption Ink 3, rows 44px under a hairline. */
const ACTIVITY_COLUMNS = ["9.5rem", "12%", "12%", "16%", "13%", "13%", "15%"] as const;
const ACTIVITY_HEAD = "bg-subtle text-caption text-ink-3 h-9 px-3 text-start align-middle font-medium first:ps-5 last:pe-5";
const ACTIVITY_CELL = "h-11 px-3 align-middle first:ps-5 last:pe-5";

/**
 * D9: the latest sales, returns and voids as a card table: when, what kind,
 * its number (opening the sale), the customer, how it was paid, the money (a
 * return's negative, a void's struck through) and where it stands, as the
 * registry words and colours it. Who did it is in the kind's tooltip.
 */
export async function ActivityFeed(props: SectionProps) {
  const { t, scope, locale } = props;
  const items = await dashboardActivity(scope);
  const time = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { hour: "2-digit", minute: "2-digit", timeZone: scope.clock.timezone });
  const dayAndTime = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: scope.clock.timezone });
  const when = (iso: string) => (businessDay(new Date(iso), scope.clock.timezone) === scope.clock.today ? time : dayAndTime).format(new Date(iso));
  // i18n-keys: sales.paymentStatus.paid, sales.paymentStatus.partially_paid, sales.paymentStatus.unpaid
  const status = (item: ActivityItem) =>
    item.kind === "void" ? (
      <RegistryStatus domain="sale" state="voided" label={t("sales.status.voided")} />
    ) : item.kind === "return" ? (
      <RegistryStatus domain="sale" state="completed" label={t("sales.status.completed")} />
    ) : (
      <RegistryStatus domain="payment" state={item.paid ?? "paid"} label={t(`sales.paymentStatus.${item.paid ?? "paid"}`)} />
    );
  // A tender's name as the till gives it; a return's refund may also have been an exchange.
  const methods = (item: ActivityItem) => item.methods.map((method) => (method === "exchange" ? t("sales.returns.exchange") : t(`pos.tenders.${method}`))).join(", ");
  return (
    <WidgetFrame
      testId="dashboard-activity"
      icon={<Receipt />}
      title={t("dashboard.activity.recent")}
      link={items.length > 0 ? { href: "/sales", label: t("dashboard.activity.viewAll") } : undefined}
    >
      {items.length === 0 ? (
        <WidgetEmpty icon={<Banknote />}>{t("dashboard.activity.empty")}</WidgetEmpty>
      ) : (
        // Edge to edge in the card, so the head's Subtle runs across it; relative, so what is there for screen readers scrolls with the table.
        <div className="relative -mx-5 overflow-x-auto" tabIndex={0}>
          <table className="text-small text-ink w-full min-w-[50rem] table-fixed">
            <colgroup>
              {ACTIVITY_COLUMNS.map((width, index) => (
                <col key={index} style={{ width }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className={ACTIVITY_HEAD}>{t("dashboard.activity.columns.time")}</th>
                <th scope="col" className={ACTIVITY_HEAD}>{t("dashboard.activity.columns.type")}</th>
                <th scope="col" className={ACTIVITY_HEAD}>{t("dashboard.activity.columns.reference")}</th>
                <th scope="col" className={ACTIVITY_HEAD}>{t("dashboard.activity.columns.customer")}</th>
                <th scope="col" className={ACTIVITY_HEAD}>{t("dashboard.activity.columns.method")}</th>
                <th scope="col" className={cn(ACTIVITY_HEAD, "text-end")}>{t("dashboard.activity.columns.amount")}</th>
                <th scope="col" className={ACTIVITY_HEAD}>{t("dashboard.activity.columns.status")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const look = KIND_LOOK[item.kind];
                const who = t(`dashboard.activity.${item.kind}`, { staff: item.staff || t("dashboard.activity.someone"), amount: money(item.amount, props), number: item.number });
                const paidBy = methods(item);
                return (
                  <tr key={item.id} className="border-border hover:bg-subtle border-t" data-testid={`dashboard-activity-${item.kind}`}>
                    <td className={cn(ACTIVITY_CELL, "text-ink-2 whitespace-nowrap tabular-nums")}>{when(item.at)}</td>
                    <td className={ACTIVITY_CELL}>
                      <span className="inline-flex max-w-full items-center gap-2.5" title={who}>
                        <IconTile icon={look.icon} tone={look.tone} size="sm" />
                        <span className="truncate">{t(`dashboard.activity.kind.${item.kind}`)}</span>
                        <span className="sr-only">{who}</span>
                      </span>
                    </td>
                    <td className={cn(ACTIVITY_CELL, "truncate")}>
                      <Link href={`/sales/${item.saleId}`} className="text-ink-3 font-mono whitespace-nowrap hover:underline">
                        #{item.number}
                      </Link>
                    </td>
                    <td className={cn(ACTIVITY_CELL, "truncate")}>{item.customer || t("pos.customer.walkIn")}</td>
                    <td className={cn(ACTIVITY_CELL, "truncate", !paidBy && "text-ink-3")} title={paidBy || undefined}>
                      {paidBy || "—"}
                    </td>
                    <td
                      className={cn(
                        ACTIVITY_CELL,
                        "text-end font-medium whitespace-nowrap tabular-nums",
                        item.kind === "return" && "text-status-danger-ink",
                        item.kind === "void" && "text-ink-3 font-normal line-through",
                      )}
                    >
                      {money(item.kind === "return" ? -item.amount : item.amount, props)}
                    </td>
                    <td className={ACTIVITY_CELL}>{status(item)}</td>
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

// ------------------------------------------------------------------ D10

/** The heat in the accent's own steps, none to busiest (levels 0–4): one hue, darker where busier, in both themes. */
const HEAT = ["bg-subtle", "bg-action-soft", "bg-action/40", "bg-action/70", "bg-action"] as const;

/** D10: sales by weekday and hour over four weeks, today's among them, darker where busier. */
export async function BusyHours(props: SectionProps) {
  const { t, locale } = props;
  const busy = await dashboardBusyHours(props.scope);
  const weekday = (iso: number) =>
    new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { weekday: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, iso))); // 1 Jan 2024 was a Monday.
  const hourText = (hour: number) => new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { hour: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(2000, 0, 1, hour)));
  const peak = busy.peak > 0 ? busy.days.flatMap((day) => day.cells.map((cell) => ({ ...cell, weekday: day.weekday }))).find((cell) => cell.sales === busy.peak) : undefined;
  // A long working day names every third hour, so "10 AM" and "1 PM" never run into each other on a narrow card.
  const labelEvery = busy.hours.length > 10 ? 3 : 2;
  return (
    <WidgetFrame
      testId="dashboard-busy-hours"
      icon={<CalendarClock />}
      title={t("dashboard.busy.title")}
      // The short line; when it was busiest is in its tooltip.
      subtitle={
        <span title={peak ? t("dashboard.busy.peak", { day: weekday(peak.weekday), hour: hourText(peak.hour), days: BUSY_HOURS_DAYS }) : undefined}>
          {t("dashboard.busy.subtitle", { days: BUSY_HOURS_DAYS })}
        </span>
      }
      aside={
        // The page reads its figures again every minute: today's sales land here as they ring up.
        <Badge variant="chip" dot="success">
          {t("dashboard.live.label")}
        </Badge>
      }
    >
      {busy.peak === 0 ? (
        <WidgetEmpty icon={<CalendarDays />}>{t("dashboard.busy.empty", { days: BUSY_HOURS_DAYS })}</WidgetEmpty>
      ) : (
        <div className="relative overflow-x-auto" tabIndex={0}>
          {/* Fixed columns: every hour as wide as the next, whether its name shows or not. */}
          <table className="text-caption text-ink-3 w-full min-w-[22rem] table-fixed border-separate border-spacing-1">
            <caption className="sr-only">{t("dashboard.busy.subtitle", { days: BUSY_HOURS_DAYS })}</caption>
            <thead>
              <tr>
                <th scope="col" className="w-10" />
                {busy.hours.map((hour, index) => (
                  <th key={hour} scope="col" className="overflow-visible px-0 pb-1 text-center font-normal whitespace-nowrap">
                    {/* Every second or third hour named, never the last column (its name would run past the card); the rest for screen readers. */}
                    {index % labelEvery === 0 && index < busy.hours.length - 1 ? hourText(hour) : <span className="sr-only">{hourText(hour)}</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {busy.days.map((day) => (
                <tr key={day.weekday}>
                  <th scope="row" className="pe-1 text-start font-normal">
                    {weekday(day.weekday)}
                  </th>
                  {day.cells.map((cell) => (
                    <td key={cell.hour} className="p-0">
                      <span
                        className={cn("block h-6 rounded-sm", HEAT[cell.level])}
                        title={t("dashboard.busy.cell", { day: weekday(day.weekday), hour: hourText(cell.hour), count: count(cell.sales, locale) })}
                      >
                        <span className="sr-only">{count(cell.sales, locale)}</span>
                      </span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </WidgetFrame>
  );
}
