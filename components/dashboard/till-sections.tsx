import { ArrowRight } from "@/components/icons/i/arrow-right";
import { Banknote } from "@/components/icons/i/banknote";
import { CalendarPlus } from "@/components/icons/i/calendar-plus";
import { CircleDollarSign } from "@/components/icons/i/circle-dollar-sign";
import { ClipboardList } from "@/components/icons/i/clipboard-list";
import { Contact } from "@/components/icons/i/contact";
import { Hash } from "@/components/icons/i/hash";
import { KeyRound } from "@/components/icons/i/key-round";
import { MapPin } from "@/components/icons/i/map-pin";
import { PackageSearch } from "@/components/icons/i/package-search";
import { PauseCircle } from "@/components/icons/i/pause-circle";
import { Receipt } from "@/components/icons/i/receipt";
import { ReceiptText } from "@/components/icons/i/receipt-text";
import { ShoppingBag } from "@/components/icons/i/shopping-bag";
import { ShoppingCart } from "@/components/icons/i/shopping-cart";
import { Target } from "@/components/icons/i/target";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Undo2 } from "@/components/icons/i/undo-2";
import { UserPlus } from "@/components/icons/i/user-plus";
import { Vault } from "@/components/icons/i/vault";
import { Zap } from "@/components/icons/i/zap";
import Link from "@/components/language/link";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DashboardIconChip, DashboardStatCard, type DashboardStatTrendConfig } from "@/components/common/dashboard-stat-card";
import { FindSaleForm, TillAttentionList } from "@/components/dashboard/till-client";
import type { SectionProps } from "@/components/dashboard/dashboard-sections";
import { Meter, PANEL, ROW, WidgetEmpty, WidgetFrame, WidgetList, WidgetSkeleton } from "@/components/dashboard/widget-frame";
import { hasPermission } from "@/lib/access/permissions";
import { periodElapsed, targetProgress } from "@/lib/dashboard/till-home";
import { tillAttention, tillHidesMoney, tillOwnTotals, tillRecentSales, tillShifts, tillTargets, type TillShift } from "@/lib/dashboard/till-data";
import { businessDay } from "@/lib/dates/business-time";
import { formatCurrency } from "@/lib/intl/money";
import { cn } from "@/lib/utils";

/**
 * The till view's sections (cashier dashboard audit, R1–R5), as server
 * components streaming in behind their own Suspense boundaries like the rest
 * of the dashboard. Shift first, the way a till's home reads: am I on a
 * shift, what waits on me, how am I doing. Money that would let a cashier
 * work out their drawer before a blind count stays hidden (G9).
 */

const money = (amount: number, { scope }: Pick<SectionProps, "scope">) => formatCurrency(amount, scope.clock.currency);
const count = (value: number, locale: string) => new Intl.NumberFormat(`${locale}-u-nu-latn`).format(value);
const can = (props: SectionProps, required: string | readonly string[]) => hasPermission(props.scope.viewer.permissions, required);

/** "9:02 AM" today, "17 Oct, 9:02 AM" on another business day, in the business timezone. */
function whenOf(iso: string, props: SectionProps): string {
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

function dayOf(iso: string, props: SectionProps): string {
  return new Intl.DateTimeFormat(`${props.locale}-u-nu-latn`, { weekday: "short", day: "numeric", month: "short", timeZone: props.scope.clock.timezone }).format(
    new Date(iso),
  );
}

const primaryButton = cn(buttonVariants({ size: "sm" }), "h-9 px-3.5");
const outlineButton = cn(buttonVariants({ variant: "outline", size: "sm" }), "h-9 px-3.5");
const ghostButton = cn(buttonVariants({ variant: "ghost", size: "sm" }), "h-9 text-muted-foreground");

// ---------------------------------------------------------------- R1: the shift

function ShiftFacts({ shift, props }: { shift: TillShift; props: SectionProps }) {
  const { t, locale } = props;
  const facts: Array<[string, string]> = [
    [t("dashboard.till.shift.opened"), whenOf(shift.openedAt, props)],
    [t("dashboard.till.shift.float"), money(shift.openingFloat, props)],
    [
      t("dashboard.till.shift.sales"),
      shift.mySales !== shift.sales
        ? `${count(shift.sales, locale)} · ${t("dashboard.till.shift.salesYours", { count: count(shift.mySales, locale) })}`
        : count(shift.sales, locale),
    ],
  ];
  return (
    <dl className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
      {facts.map(([label, value]) => (
        <div key={label} className="min-w-0 rounded-md bg-muted/60 px-3 py-2.5">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="mt-0.5 truncate text-sm font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A live dot: the drawer is open now. Still for anyone who asked for less motion. */
function LiveDot() {
  return (
    <span className="relative flex size-2" aria-hidden>
      <span className="absolute inline-flex size-full rounded-full bg-emerald-400 opacity-60 motion-safe:animate-ping" />
      <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
    </span>
  );
}

function OpenShift({ shift, props, first }: { shift: TillShift; props: SectionProps; first: boolean }) {
  const { t } = props;
  const closeHref = `/pos?open=close&register=${shift.registerId}`;
  return (
    <div className={cn(!first && "border-t pt-5")} data-testid="dashboard-shift-open">
      <p className="inline-flex items-center gap-2 rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
        <LiveDot />
        {t("dashboard.till.shift.open")}
      </p>
      <p className="mt-2.5 text-xl font-semibold tracking-tight">
        {shift.registerName}
        {shift.branchName ? <span className="font-normal text-muted-foreground"> · {shift.branchName}</span> : null}
      </p>
      <ShiftFacts shift={shift} props={props} />
      {shift.staleness === "earlierDay" ? (
        <p
          className="mt-4 flex items-start gap-2.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200"
          data-testid="dashboard-shift-stale"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {t("dashboard.till.shift.earlierDay", { day: dayOf(shift.openedAt, props) })}
        </p>
      ) : shift.staleness === "otherCashier" ? (
        <p className="mt-4 text-sm text-muted-foreground">{t("dashboard.till.shift.otherCashier", { name: shift.openedByName })}</p>
      ) : null}
      <div className="mt-5 flex flex-wrap gap-2">
        {shift.staleness === "earlierDay" && can(props, "pos.close_register") ? (
          <>
            <Link href={closeHref} className={primaryButton}>
              {t("dashboard.till.shift.close")}
            </Link>
            <Link href="/pos" className={outlineButton}>
              {t("dashboard.till.shift.resume")}
            </Link>
          </>
        ) : (
          <>
            <Link href="/pos" className={primaryButton}>
              {t("dashboard.till.shift.resume")}
              <ArrowRight className="size-4 rtl:-scale-x-100" />
            </Link>
            {can(props, "pos.close_register") ? (
              <Link href={closeHref} className={outlineButton}>
                {t("dashboard.till.shift.close")}
              </Link>
            ) : null}
          </>
        )}
        {can(props, "sales.view") ? (
          <Link href={`/sales/register-sessions/${shift.id}`} className={ghostButton}>
            {t("dashboard.till.shift.details")}
          </Link>
        ) : null}
      </div>
    </div>
  );
}

/**
 * R1 (G1, G3): the viewer's drawer, or the way to open one, with the other
 * drawers open nearby. Someone with the business's figures sees it only
 * while they work a drawer themselves (`onlyWhenWorking`).
 */
export async function ShiftCard({ onlyWhenWorking = false, ...props }: SectionProps & { onlyWhenWorking?: boolean }) {
  const { t, locale } = props;
  const shifts = await tillShifts(props.scope);
  if (onlyWhenWorking && shifts.mine.length === 0) return null;
  return (
    <section className={cn(PANEL, "p-5")} data-testid="dashboard-shift">
      {shifts.mine.length > 0 ? (
        <div className="space-y-5">
          {shifts.mine.map((shift, index) => (
            <OpenShift key={shift.id} shift={shift} props={props} first={index === 0} />
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start" data-testid="dashboard-shift-none">
          <DashboardIconChip className="size-12 rounded-lg [&_svg]:size-6">
            <Vault />
          </DashboardIconChip>
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <span className="size-2 rounded-full bg-muted-foreground/40" aria-hidden />
              {t("dashboard.till.shift.none")}
            </p>
            <p className="mt-1 text-lg font-semibold tracking-tight">{t("dashboard.till.shift.noneHint")}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link href="/pos" className={primaryButton}>
                {can(props, "pos.open_register") ? t("dashboard.till.shift.start") : t("dashboard.till.shift.goToPos")}
                <ArrowRight className="size-4 rtl:-scale-x-100" />
              </Link>
            </div>
          </div>
        </div>
      )}
      {shifts.others.length > 0 ? (
        <div className="mt-5 border-t pt-4 text-sm" data-testid="dashboard-shift-others">
          <p className="text-xs font-medium text-muted-foreground">{t("dashboard.till.shift.alsoOpen")}</p>
          <ul className="mt-2 space-y-1.5">
            {shifts.others.map((drawer, index) => (
              <li key={index} className="flex min-w-0 items-center gap-2.5">
                <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden />
                <span className="truncate">{t("dashboard.till.shift.otherDrawer", { register: drawer.registerName, name: drawer.openedByName, time: whenOf(drawer.openedAt, props) })}</span>
              </li>
            ))}
          </ul>
          {shifts.othersTotal > shifts.others.length ? (
            <p className="mt-1.5 ps-4 text-xs text-muted-foreground">{t("dashboard.till.shift.more", { count: count(shifts.othersTotal - shifts.others.length, locale) })}</p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** The drawers the viewer opened themselves, not one they only rang a sale into (closing a cashier's drawer is the cashier's job). */
export async function ownShifts(props: SectionProps): Promise<TillShift[]> {
  const shifts = await tillShifts(props.scope);
  return shifts.mine.filter((shift) => shift.openedById === props.scope.viewer.userId);
}

/**
 * One drawer the viewer opened, as a slim line: its register and branch,
 * since when and how many sales, its way back to the till and, once it is
 * left from an earlier day, the warning to count and close it first. The
 * overview's store dialog lists these (dashboard v3); a job's own section
 * shows them as a banner.
 */
export function OwnShiftRow({ shift, props, stacked = false }: { shift: TillShift; props: SectionProps; /** Its buttons under the words, for a narrow place (the store dialog). */ stacked?: boolean }) {
  const { t, locale } = props;
  const stale = shift.staleness === "earlierDay";
  const closeHref = `/pos?open=close&register=${shift.registerId}`;
  return (
    <section
      className={cn(
        "flex flex-col gap-3 rounded-lg border px-4 py-3 shadow-xs",
        !stacked && "sm:flex-row sm:items-center",
        stale ? "border-amber-300 bg-amber-50 dark:border-amber-700/60 dark:bg-amber-950/30" : "bg-card",
      )}
      data-testid={stale ? "dashboard-own-drawer-stale" : "dashboard-own-drawer-open"}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {stale ? <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden /> : <span className="mt-1.5"><LiveDot /></span>}
        <div className="min-w-0">
          <p className={cn("text-sm", !stacked && "truncate")}>
            <span className="font-medium text-muted-foreground">{t("dashboard.till.shift.open")}</span>
            <span className="font-semibold"> · {shift.registerName}</span>
            {shift.branchName ? <span className="text-muted-foreground"> · {shift.branchName}</span> : null}
          </p>
          <p className={cn("text-xs", stale ? "text-amber-900 dark:text-amber-200" : "text-muted-foreground")}>
            {stale
              ? t("dashboard.till.shift.earlierDay", { day: dayOf(shift.openedAt, props) })
              : `${t("dashboard.team.table.since", { time: whenOf(shift.openedAt, props) })} · ${t("dashboard.till.shift.sales")}: ${count(shift.sales, locale)}`}
          </p>
        </div>
      </div>
      <div className={cn("flex shrink-0 flex-wrap gap-2", stacked && "ps-7")}>
        {stale && can(props, "pos.close_register") ? (
          <>
            <Link href={closeHref} className={primaryButton}>
              {t("dashboard.till.shift.close")}
            </Link>
            <Link href="/pos" className={outlineButton}>
              {t("dashboard.till.shift.resume")}
            </Link>
          </>
        ) : (
          <>
            <Link href="/pos" className={outlineButton}>
              {t("dashboard.till.shift.resume")}
            </Link>
            {can(props, "pos.close_register") ? (
              <Link href={closeHref} className={ghostButton}>
                {t("dashboard.till.shift.close")}
              </Link>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * The viewer's own drawers as a banner, for a job's section that borrows the
 * till's widgets (role dashboards). Nothing when they opened none. The
 * owner's overview shows them in the store dialog instead (dashboard v3).
 */
export async function OwnDrawerBanner(props: SectionProps) {
  const mine = await ownShifts(props);
  if (mine.length === 0) return null;
  return (
    <div className="space-y-2 lg:col-span-2 xl:col-span-3" data-testid="dashboard-own-drawer">
      {mine.map((shift) => (
        <OwnShiftRow key={shift.id} shift={shift} props={props} />
      ))}
    </div>
  );
}

export function ShiftCardLoading() {
  return (
    <section className={cn(PANEL, "p-5")} aria-busy="true">
      <Skeleton className="h-6 w-36 rounded-full" />
      <Skeleton className="mt-3 h-6 w-52" />
      <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Skeleton className="h-14" />
        <Skeleton className="h-14" />
        <Skeleton className="h-14" />
      </div>
      <div className="mt-5 flex gap-2">
        <Skeleton className="h-9 w-36" />
        <Skeleton className="h-9 w-24" />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- R2: own figures

const HIDDEN = "••••";

function trendOf(now: number, before: number | undefined, label: string): DashboardStatTrendConfig | undefined {
  if (!before) return undefined;
  const change = ((now - before) / Math.abs(before)) * 100;
  const size = Math.abs(change);
  return { value: `${size >= 10 ? size.toFixed(0) : size.toFixed(1)}%`, direction: change > 0.05 ? "up" : change < -0.05 ? "down" : "neutral", label };
}

/** R2 (G4, G9): the viewer's own sales over the period, money hidden while they work a drawer under a blind close. */
export async function OwnCards(props: SectionProps) {
  const { t, locale } = props;
  const [own, hidden] = await Promise.all([tillOwnTotals(props.scope), tillHidesMoney(props.scope)]);
  const hiddenSub = t("dashboard.till.own.hiddenSub");
  const vs = t((props.scope.period?.key ?? "today") === "today" ? "dashboard.cards.vsYesterday" : "dashboard.cards.vsPrevious");
  return (
    <>
      <DashboardStatCard
        data-testid="dashboard-own-net"
        icon={<CircleDollarSign />}
        label={t("dashboard.till.own.net")}
        value={hidden ? HIDDEN : money(own.net, props)}
        subLabel={hidden ? hiddenSub : own.returns > 0 ? t("dashboard.till.own.returnsSub", { amount: money(own.returns, props) }) : t("dashboard.till.own.netSub")}
        trend={hidden ? undefined : trendOf(own.net, own.previous?.net, vs)}
      />
      <DashboardStatCard
        data-testid="dashboard-own-sales"
        icon={<ShoppingBag />}
        label={t("dashboard.till.own.sales")}
        value={count(own.sales, locale)}
        trend={trendOf(own.sales, own.previous?.sales, vs)}
      />
      <DashboardStatCard
        data-testid="dashboard-own-average"
        icon={<Receipt />}
        label={t("dashboard.till.own.average")}
        value={hidden ? HIDDEN : money(own.averageSale, props)}
        subLabel={hidden ? hiddenSub : undefined}
      />
      <DashboardStatCard
        data-testid="dashboard-own-items"
        icon={<ShoppingCart />}
        label={t("dashboard.till.own.items")}
        value={count(own.qty, locale)}
        subLabel={t("dashboard.till.own.customersSub", { count: count(own.customers, locale) })}
        trend={trendOf(own.qty, own.previous?.qty, vs)}
      />
    </>
  );
}

export function OwnCardsLoading({ t }: Pick<SectionProps, "t">) {
  return (
    <>
      <DashboardStatCard loading icon={<CircleDollarSign />} label={t("dashboard.till.own.net")} value={null} />
      <DashboardStatCard loading icon={<ShoppingBag />} label={t("dashboard.till.own.sales")} value={null} />
      <DashboardStatCard loading icon={<Receipt />} label={t("dashboard.till.own.average")} value={null} />
      <DashboardStatCard loading icon={<ShoppingCart />} label={t("dashboard.till.own.items")} value={null} />
    </>
  );
}

// ---------------------------------------------------------------- R5: targets

/** R5 (G8): the viewer's sales targets; nothing at all when none is set. */
export async function TargetCard(props: SectionProps) {
  const { t } = props;
  const [rows, hidden] = await Promise.all([tillTargets(props.scope), tillHidesMoney(props.scope)]);
  if (rows.length === 0) return null;
  return (
    <WidgetFrame testId="dashboard-targets" icon={<Target />} title={t("dashboard.till.target.title")} subtitle={t("dashboard.till.target.note")}>
      {hidden ? (
        <p className="rounded-md bg-muted/60 px-3 py-3 text-sm text-muted-foreground" data-testid="dashboard-targets-hidden">
          {t("dashboard.till.target.hidden")}
        </p>
      ) : (
        <ul className="space-y-5">
          {rows.map((row) => {
            const progress = targetProgress(row.achieved, row.target);
            const pace = periodElapsed(row.period, props.scope.clock.today);
            return (
              <li key={row.period} data-testid={`dashboard-target-${row.period}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm">
                  <span className="font-medium">{t(`dashboard.till.target.${row.period}`)}</span>
                  <span className="tabular-nums text-muted-foreground">
                    {t("dashboard.till.target.of", { achieved: money(row.achieved, props), target: money(row.target, props) })}
                  </span>
                </div>
                <Meter
                  percent={progress.percent}
                  tone={progress.reached ? "success" : "primary"}
                  marker={pace}
                  markerTitle={t("dashboard.till.target.pace")}
                  className="mt-2 h-2"
                />
                <p className={cn("mt-1.5 text-xs", progress.reached ? "font-medium text-emerald-700 dark:text-emerald-400" : "text-muted-foreground")}>
                  {progress.reached
                    ? t("dashboard.till.target.reached")
                    : t("dashboard.till.target.left", { amount: money(progress.remaining, props), percent: Math.floor(Math.max(0, progress.percent)) })}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </WidgetFrame>
  );
}

// ---------------------------------------------------------------- R3: recent sales and what waits

const STATUS_KEYS: Record<string, string> = {
  voided: "dashboard.till.recent.voided",
  returned: "dashboard.till.recent.returned",
  partially_returned: "dashboard.till.recent.partiallyReturned",
};

/** R3 (G6): the viewer's latest sales, each opening the sale (print and its history live there; returns at the till). */
export async function RecentSalesSection(props: SectionProps) {
  const { t } = props;
  const sales = await tillRecentSales(props.scope);
  return (
    <WidgetFrame
      testId="dashboard-recent-sales"
      icon={<ReceiptText />}
      title={t("dashboard.till.recent.title")}
      link={{ href: `/sales?cashier=${props.scope.viewer.userId}`, label: t("dashboard.till.recent.all") }}
    >
      {sales.length === 0 ? (
        <WidgetEmpty icon={<ReceiptText />}>{t("dashboard.till.recent.empty")}</WidgetEmpty>
      ) : (
        <WidgetList>
          {sales.map((sale) => (
            <li key={sale.id} className={ROW}>
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-hidden>
                <Receipt className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <Link href={`/sales/${sale.id}`} className="block truncate text-sm font-medium hover:underline">
                  {sale.number}
                </Link>
                <p className="truncate text-xs text-muted-foreground">
                  {whenOf(sale.soldAt, props)} · {sale.customerName || t("dashboard.till.recent.walkIn")}
                </p>
              </div>
              <div className="shrink-0 text-end">
                <p className={cn("text-sm font-semibold tabular-nums", sale.status === "voided" && "text-muted-foreground line-through")}>{money(sale.total, props)}</p>
                {STATUS_KEYS[sale.status] ? (
                  <p className="mt-0.5 inline-flex rounded-full bg-muted px-2 py-px text-[11px] font-medium text-muted-foreground">{t(STATUS_KEYS[sale.status]!)}</p>
                ) : sale.due > 0 ? (
                  <p className="text-xs font-medium text-amber-700 dark:text-amber-400">{t("dashboard.till.recent.due", { amount: money(sale.due, props) })}</p>
                ) : null}
              </div>
            </li>
          ))}
        </WidgetList>
      )}
    </WidgetFrame>
  );
}

export function ListSectionLoading({ rows = 5 }: { rows?: number }) {
  return <WidgetSkeleton rows={rows} />;
}

/**
 * R3 (G5): what waits on the viewer. The server's part (closes waiting for
 * approval, stock requests) is read here; the device's part (held orders,
 * sales not yet sent) only the browser can read, so the list is a client
 * component that adds it.
 */
export async function AttentionSection(props: SectionProps & { alwaysShow: boolean }) {
  const { t, locale } = props;
  const attention = await tillAttention(props.scope);
  const items: Array<{ id: string; text: string; href?: string; action?: string; tone?: "warning" }> = [];
  for (const drawer of attention.waitingApproval) {
    items.push({
      id: `approval-${drawer.id}`,
      text: t("dashboard.till.attention.waitingApproval", { register: drawer.registerName, number: drawer.number }),
      ...(can(props, "sales.view") ? { href: `/sales/register-sessions/${drawer.id}`, action: t("dashboard.till.shift.details") } : {}),
      tone: "warning",
    });
  }
  if (attention.approvals > 0) {
    items.push({
      id: "approvals",
      text: t("dashboard.till.attention.approvals", { count: count(attention.approvals, locale) }),
      ...(can(props, "sales.view") ? { href: "/sales/register-sessions?status=closed", action: t("dashboard.till.attention.review") } : {}),
      tone: "warning",
    });
  }
  const requestsHref = can(props, "inventory.view") ? { href: "/inventory/transfers", action: t("dashboard.till.attention.open") } : {};
  const { waiting, approved, declined } = attention.requests;
  if (declined > 0) items.push({ id: "requests-declined", text: t("dashboard.till.attention.requestsDeclined", { count: count(declined, locale) }), ...requestsHref, tone: "warning" });
  if (approved > 0) items.push({ id: "requests-approved", text: t("dashboard.till.attention.requestsApproved", { count: count(approved, locale) }), ...requestsHref });
  if (waiting > 0) items.push({ id: "requests-waiting", text: t("dashboard.till.attention.requestsWaiting", { count: count(waiting, locale) }), ...requestsHref });
  if (attention.kioskWaiting > 0 && can(props, "pos.kiosk_orders")) {
    items.push({ id: "kiosk-waiting", text: t("dashboard.till.attention.kioskWaiting", { count: count(attention.kioskWaiting, locale) }), href: "/pos?open=kiosk", action: t("dashboard.till.attention.open"), tone: "warning" });
  }
  return (
    <TillAttentionList
      items={items}
      alwaysShow={props.alwaysShow}
      canUsePos={can(props, "pos.access")}
      words={{
        title: t("dashboard.till.attention.title"),
        clear: t("dashboard.till.attention.clear"),
        held: t("dashboard.till.attention.held", { count: "{count}" }),
        unsynced: t("dashboard.till.attention.unsynced", { count: "{count}" }),
        unsyncedHint: t("dashboard.till.attention.unsyncedHint"),
        review: t("dashboard.till.attention.needsReview", { count: "{count}" }),
        resume: t("dashboard.till.attention.resume"),
        open: t("dashboard.till.attention.open"),
      }}
    />
  );
}

// ---------------------------------------------------------------- R4: quick actions

/**
 * R4 (G7): the jobs a till does besides selling, each shown only to someone who may do it. W4-T5 (owner, 27 Nov: the icons and
 * labels read too small; docs/port-v1.1/ui-spec.md §9): a tile is a flat row, a 24 px icon then a Title 3 label that wraps to two
 * lines before it is cut (a long German or Yoruba label), at least 64 px high; "New sale" is the one tile in the accent, the rest
 * the quiet fill, so the eye finds the one job a till is for. A job the person may not do is not drawn. One column on a phone, two
 * from 480 px, four from 768 px (at 640 px a four-column tile left a label 60 px: "Customers" was cut), two again in the
 * narrow column from 1280 px.
 */
/** Posmic D-819: the hotel's front-office keys (the menu's Front desk entry, lib/navigation/nav.ts). */
const HOTEL_DESK_KEYS = ["hotel.view", "hotel.reserve", "hotel.setup", "hotel.front_desk", "hotel.folio", "hotel.deposits"];

export function QuickActions(props: SectionProps) {
  const { t } = props;
  // Posmic D-819: a hotel shop's quick actions are the front office's: a new reservation, check in (the front desk) and the
  // room map (Posify has no room map page: the calendar, every room night by night, stands in for it).
  const actions = props.hotel
    ? [
        { key: "newReservation", href: "/hotel/reservations", icon: CalendarPlus, show: can(props, "hotel.reserve") },
        { key: "checkIn", href: "/hotel/front-desk", icon: KeyRound, show: can(props, HOTEL_DESK_KEYS) },
        { key: "roomMap", href: "/hotel/calendar", icon: MapPin, show: can(props, ["hotel.view", "hotel.reserve", "hotel.setup"]) },
      ].filter((action) => action.show)
    : [
        { key: "newSale", href: "/pos", icon: ShoppingCart, show: can(props, "pos.access") },
        { key: "return", href: "/pos?open=sales", icon: Undo2, show: can(props, "pos.access") },
        { key: "held", href: "/pos?open=held", icon: PauseCircle, show: can(props, "pos.access") },
        { key: "takePayment", href: "/accounting/receipts/new", icon: Banknote, show: can(props, "sales.receipt") },
        { key: "customers", href: "/customers", icon: Contact, show: can(props, "customers.view") },
        { key: "newCustomer", href: "/customers/new", icon: UserPlus, show: can(props, "customers.create") },
        { key: "products", href: "/products", icon: PackageSearch, show: can(props, "products.view") },
        { key: "shifts", href: "/sales/register-sessions", icon: ClipboardList, show: can(props, "sales.view") },
      ].filter((action) => action.show);
  return (
    <WidgetFrame testId="dashboard-quick-actions" icon={<Zap />} title={t("dashboard.till.quick.title")}>
      <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2 md:grid-cols-4 xl:grid-cols-2">
        {actions.map(({ key, href, icon: Icon }) => (
          <Link
            key={key}
            href={href}
            data-testid={`dashboard-quick-${key}`}
            className={cn(
              "flex min-h-16 min-w-0 items-center gap-4 rounded-control px-4 py-3 transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring",
              key === "newSale" || key === "newReservation"
                ? "bg-action text-action-foreground hover:bg-action-hover active:bg-action-pressed"
                : "bg-muted text-ink hover:bg-border active:bg-border-strong",
            )}
          >
            <Icon className="size-6 shrink-0" aria-hidden />
            <span className="line-clamp-2 min-w-0 text-title-3">{t(`dashboard.till.quick.${key}`)}</span>
          </Link>
        ))}
      </div>
      {can(props, "sales.view") ? (
        <FindSaleForm
          words={{ label: t("dashboard.till.quick.findSale"), placeholder: t("dashboard.till.quick.findPlaceholder"), find: t("dashboard.till.quick.find") }}
          icon={<Hash className="size-4 text-muted-foreground" />}
        />
      ) : null}
    </WidgetFrame>
  );
}
