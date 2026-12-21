import type { ReactNode } from "react";
import { BookCheck } from "@/components/icons/i/book-check";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Landmark } from "@/components/icons/i/landmark";
import { Receipt } from "@/components/icons/filled/receipt";
import { Scale } from "@/components/icons/i/scale";
import { TrendingDown } from "@/components/icons/i/trending-down";
import { TrendingUp } from "@/components/icons/i/trending-up";
import { Wallet } from "@/components/icons/i/wallet";
import Link from "@/components/language/link";
import { DashboardStatCard } from "@/components/common/dashboard-stat-card";
import { IconTile } from "@/components/common/icon-tile";
import type { SectionProps } from "@/components/dashboard/dashboard-sections";
import { BillsCardIcon, CashBalanceIcon, MonthToDateIcon } from "@/components/dashboard/overview-icons";
import { Initials, INK, ROW, ViewLink, WidgetClear, WidgetFigure, WidgetFrame, WidgetList, WidgetRow } from "@/components/dashboard/widget-frame";
import { Skeleton } from "@/components/ui/skeleton";
import { hasPermission } from "@/lib/access/permissions";
import { BILLS_DUE_DAYS, billsDue, financeChecks, financeFigures, moneyAccounts, profitSummary, receivablesSummary, type StatementMonth } from "@/lib/dashboard/finance-data";
import { financeCardKeys } from "@/lib/dashboard/widgets";
import { formatCurrency } from "@/lib/intl/money";
import type { ReportTranslate } from "@/lib/reports/report-text";
import { cn } from "@/lib/utils";

/**
 * The accountant's widgets (role dashboards R4): cash and bank, what is owed
 * both ways and this month's profit as figures, then the month's statement,
 * customers by how late they pay, the money accounts, the bills to pay and
 * what the books need.
 */

const count = (value: number, locale: string) => new Intl.NumberFormat(`${locale}-u-nu-latn`).format(value);
const money = (amount: number, { scope }: Pick<SectionProps, "scope">) => formatCurrency(amount, scope.clock.currency);
const can = (props: SectionProps, required: string | readonly string[]) => hasPermission(props.scope.viewer.permissions, required);

function day(iso: string, props: SectionProps) {
  return new Intl.DateTimeFormat(`${props.locale}-u-nu-latn`, { day: "numeric", month: "short", timeZone: props.scope.clock.timezone }).format(new Date(iso));
}

function month(label: string, locale: string) {
  return new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${label}-01T00:00:00.000Z`));
}

export async function FinanceCards(props: SectionProps) {
  const { t, locale } = props;
  const figures = await financeFigures(props.scope);
  return (
    <>
      {figures.cash ? (
        <DashboardStatCard
          data-testid="dashboard-finance-cash"
          href="/accounting/cash-bank"
          icon={<Landmark />}
          tone={figures.cash.total < 0 ? "danger" : "primary"}
          label={t("dashboard.finance.cards.cash")}
          value={money(figures.cash.total, props)}
          subLabel={t("dashboard.finance.cards.cashSub", { count: count(figures.cash.accounts, locale) })}
        />
      ) : null}
      {figures.receivable ? (
        <DashboardStatCard
          data-testid="dashboard-finance-receivable"
          href="/accounting/receivables"
          icon={<HandCoins />}
          tone={figures.receivable.overdue > 0 ? "warning" : "primary"}
          label={t("dashboard.finance.cards.receivable")}
          value={money(figures.receivable.total, props)}
          subLabel={
            figures.receivable.overdue > 0
              ? t("dashboard.purchase.cards.overdueSub", { amount: money(figures.receivable.overdue, props) })
              : t("dashboard.purchase.cards.noOverdue")
          }
        />
      ) : null}
      {figures.payable ? (
        <DashboardStatCard
          data-testid="dashboard-finance-payable"
          href={can(props, ["accounting.view", "purchasing.pay"]) ? "/accounting/payables" : "/purchases/bills"}
          icon={<Receipt />}
          tone={figures.payable.overdue > 0 ? "warning" : "primary"}
          label={t("dashboard.finance.cards.payable")}
          value={money(figures.payable.total, props)}
          subLabel={figures.payable.overdue > 0 ? t("dashboard.purchase.cards.overdueSub", { amount: money(figures.payable.overdue, props) }) : t("dashboard.purchase.cards.noOverdue")}
        />
      ) : null}
      {figures.profit ? (
        <DashboardStatCard
          data-testid="dashboard-finance-profit"
          href="/accounting/statements/profit-and-loss"
          icon={figures.profit.net < 0 ? <TrendingDown /> : <TrendingUp />}
          tone={figures.profit.net < 0 ? "danger" : "success"}
          label={t("dashboard.finance.cards.profit")}
          value={money(figures.profit.net, props)}
          subLabel={
            figures.profit.grossMargin === null
              ? t("dashboard.finance.cards.profitSubNone")
              : t("dashboard.finance.cards.profitSub", { margin: figures.profit.grossMargin.toFixed(1) })
          }
        />
      ) : null}
    </>
  );
}

const CARD_ICONS = { cash: Landmark, receivable: HandCoins, payable: Receipt, profit: TrendingUp } as const;

export function FinanceCardsLoading({ t, permissions }: { t: ReportTranslate; permissions: readonly string[] }) {
  return (
    <>
      {financeCardKeys(permissions).map((key) => {
        const Icon = CARD_ICONS[key];
        return <DashboardStatCard key={key} loading icon={<Icon />} label={t(`dashboard.finance.cards.${key}`)} value={null} />;
      })}
    </>
  );
}

/** R4/R5: this month's statement so far, and the tax charged on it. */
export async function ProfitMonth(props: SectionProps) {
  const { t } = props;
  const summary = await profitSummary(props.scope);
  const loss = summary.netProfit < 0;
  return (
    <WidgetFrame
      testId="dashboard-profit-month"
      icon={<Scale />}
      title={t("dashboard.finance.profit.title")}
      subtitle={summary.partial ? t("dashboard.finance.profit.partial") : t("dashboard.finance.profit.subtitle")}
      link={{ href: "/accounting/statements/profit-and-loss", label: t("dashboard.finance.profit.statement") }}
    >
      <WidgetFigure label={t("dashboard.finance.profit.netSales")} value={money(summary.netSales, props)} />
      <WidgetFigure label={t("dashboard.finance.profit.costOfSales")} value={money(-summary.costOfSales, props)} />
      <WidgetFigure
        label={summary.grossMargin === null ? t("dashboard.finance.profit.grossProfit") : t("dashboard.finance.profit.grossProfitMargin", { margin: summary.grossMargin.toFixed(1) })}
        value={money(summary.grossProfit, props)}
        strong
      />
      <WidgetFigure label={t("dashboard.finance.profit.expenses")} value={money(-summary.operatingExpenses, props)} />
      {summary.otherNet !== 0 ? <WidgetFigure label={t("dashboard.finance.profit.other")} value={money(summary.otherNet, props)} /> : null}
      <div
        className={cn(
          "rounded-control mt-3 flex items-center justify-between gap-3 px-3.5 py-3",
          loss ? "bg-status-danger-soft text-status-danger-ink" : "bg-status-success-soft text-status-success-ink",
        )}
        data-testid="dashboard-profit-net"
      >
        <span className="text-body flex items-center gap-2 font-semibold">
          {loss ? <TrendingDown className="size-4" aria-hidden /> : <TrendingUp className="size-4" aria-hidden />}
          {t("dashboard.finance.profit.net")}
        </span>
        <span className="text-figure-m tabular-nums">{money(summary.netProfit, props)}</span>
      </div>
      {summary.tax !== null ? (
        <p className="text-caption text-ink-3 mt-3" data-testid="dashboard-profit-tax">
          {t("dashboard.finance.profit.tax", { amount: money(summary.tax, props) })}
        </p>
      ) : null}
    </WidgetFrame>
  );
}

const BUCKETS = ["current", "d1_30", "d31_60", "d61_90", "over_90"] as const;

/**
 * The age bands as one ordered ramp in the business's action colour, newest
 * lightest (web glow-up W6-T1: tokens, so it follows the shop's colour in both
 * themes; one hue, monotone strength).
 */
const BUCKET_FILL: Record<(typeof BUCKETS)[number], string> = {
  current: "bg-action/25",
  d1_30: "bg-action/45",
  d31_60: "bg-action/65",
  d61_90: "bg-action/85",
  over_90: "bg-action",
};

/** R4: what customers owe by how late, and who owes the most. */
export async function Receivables(props: SectionProps) {
  const { t } = props;
  const summary = await receivablesSummary(props.scope);
  const canOpenCustomer = can(props, "customers.view");
  const total = BUCKETS.reduce((sum, bucket) => sum + Math.max(0, summary.aging[bucket]), 0);
  return (
    <WidgetFrame
      testId="dashboard-receivables"
      icon={<HandCoins />}
      title={t("dashboard.finance.receivables.title")}
      subtitle={t("dashboard.finance.receivables.subtitle")}
      link={{ href: "/accounting/receivables", label: t("dashboard.finance.receivables.open") }}
      aside={
        <div className="shrink-0 text-end">
          <p className="text-caption text-ink-3">{t("dashboard.finance.receivables.total")}</p>
          <p className="text-title-2 tabular-nums">{money(summary.aging.total, props)}</p>
        </div>
      }
    >
      <div className={cn("flex h-2.5 gap-0.5 overflow-hidden rounded-full", total > 0 ? null : "bg-muted")} aria-hidden data-testid="dashboard-receivables-bar">
        {total > 0
          ? BUCKETS.filter((bucket) => summary.aging[bucket] > 0).map((bucket) => (
              <div key={bucket} className={cn("h-full", BUCKET_FILL[bucket])} style={{ width: `${(summary.aging[bucket] / total) * 100}%` }} />
            ))
          : null}
      </div>
      <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {BUCKETS.map((bucket) => (
          <div key={bucket} className="flex min-w-0 items-center gap-2.5">
            <span className={cn("size-2.5 shrink-0 rounded-full", BUCKET_FILL[bucket])} aria-hidden />
            <dt className="text-caption text-ink-3 min-w-0 flex-1 truncate">{t(`dashboard.finance.receivables.${bucket}`)}</dt>
            <dd className={cn("shrink-0 text-sm font-medium tabular-nums", bucket === "over_90" && summary.aging[bucket] > 0 && "text-status-danger-ink")}>
              {money(summary.aging[bucket], props)}
            </dd>
          </div>
        ))}
      </dl>
      {summary.top.length > 0 ? (
        <WidgetList className="mt-5 border-t pt-4">
          {summary.top.map((customer) => (
            <li key={customer.id} className={ROW}>
              <Initials name={customer.name} />
              <div className="min-w-0 flex-1">
                {canOpenCustomer ? (
                  <Link href={`/customers/${customer.id}`} className="block truncate text-sm font-medium hover:underline">
                    {customer.name}
                  </Link>
                ) : (
                  <p className="truncate text-sm font-medium">{customer.name}</p>
                )}
                {customer.overdue > 0 ? (
                  <p className="text-xs font-medium text-status-warning-ink">{t("dashboard.purchase.cards.overdueSub", { amount: money(customer.overdue, props) })}</p>
                ) : null}
              </div>
              <span className="shrink-0 text-sm font-semibold tabular-nums">{money(customer.owed, props)}</span>
            </li>
          ))}
        </WidgetList>
      ) : null}
    </WidgetFrame>
  );
}

/** R4: each money account in use and what it holds. */
export async function MoneyAccounts(props: SectionProps) {
  const { t } = props;
  const { accounts, transit, total } = await moneyAccounts(props.scope);
  return (
    <WidgetFrame
      testId="dashboard-money-accounts"
      icon={<Wallet />}
      title={t("dashboard.finance.cards.cash")}
      link={{ href: "/accounting/cash-bank", label: t("dashboard.till.attention.open") }}
    >
      {accounts.map((account) => (
        <WidgetFigure key={account.id} label={account.name} value={money(account.balance, props)} tone={account.balance < 0 ? "bad" : undefined} />
      ))}
      {transit !== 0 ? <WidgetFigure label={t("dashboard.finance.accounts.transit")} value={money(transit, props)} /> : null}
      <WidgetFigure label={t("dashboard.finance.receivables.total")} value={money(total, props)} strong />
    </WidgetFrame>
  );
}

/** R3/R4/R5: supplier bills past due or due within the week. */
export async function BillsDue(props: SectionProps) {
  const { t } = props;
  const { rows, overdue, dueSoon } = await billsDue(props.scope);
  const canOpen = can(props, "purchasing.view");
  return (
    <WidgetFrame
      testId="dashboard-bills-due"
      icon={<Receipt />}
      tone={overdue > 0 ? "warning" : "primary"}
      title={t("dashboard.finance.bills.title")}
      subtitle={t("dashboard.finance.bills.subtitle", { days: BILLS_DUE_DAYS })}
      link={canOpen ? { href: "/purchases/bills?status=open", label: t("dashboard.till.attention.open") } : undefined}
    >
      {rows.length === 0 ? (
        <WidgetClear>{t("dashboard.finance.bills.empty")}</WidgetClear>
      ) : (
        <>
          {overdue > 0 || dueSoon > 0 ? (
            <div className="mb-4 flex gap-2">
              {overdue > 0 ? (
                <div className="rounded-control bg-status-danger-soft min-w-0 flex-1 px-3 py-2.5">
                  <p className="truncate text-xs font-medium text-status-danger-ink">{t("dashboard.finance.bills.overdue")}</p>
                  <p className="mt-0.5 truncate text-sm font-semibold tabular-nums">{money(overdue, props)}</p>
                </div>
              ) : null}
              {dueSoon > 0 ? (
                <div className="rounded-control bg-subtle min-w-0 flex-1 px-3 py-2.5">
                  <p className="text-caption text-ink-3 truncate">{t("dashboard.finance.bills.soon")}</p>
                  <p className="mt-0.5 truncate text-sm font-semibold tabular-nums">{money(dueSoon, props)}</p>
                </div>
              ) : null}
            </div>
          ) : null}
          <WidgetList>
            {rows.map((bill) => (
              <li key={bill.id} className={ROW} data-testid="dashboard-bill">
                <div className="min-w-0 flex-1">
                  {canOpen ? (
                    <Link href={`/purchases/bills/${bill.id}`} className="block truncate text-sm font-medium hover:underline">
                      {bill.supplier || bill.number}
                    </Link>
                  ) : (
                    <p className="truncate text-sm font-medium">{bill.supplier || bill.number}</p>
                  )}
                  <p className={cn("truncate text-xs", bill.overdue ? "font-medium text-status-danger-ink" : "text-muted-foreground")}>
                    {bill.number} · {bill.overdue ? t("dashboard.finance.bills.overdueSince", { day: day(bill.dueDate, props) }) : t("dashboard.finance.bills.due", { day: day(bill.dueDate, props) })}
                  </p>
                </div>
                <span className="shrink-0 text-sm font-semibold tabular-nums">{money(bill.dueAmount, props)}</span>
              </li>
            ))}
          </WidgetList>
        </>
      )}
    </WidgetFrame>
  );
}

/** R4: what the books need: months to close, failed postings, drawer counts that came out wrong. */
export async function FinanceChecks(props: SectionProps) {
  const { t, locale } = props;
  const checks = await financeChecks(props.scope);
  const rows: Array<{ id: string; text: string; href?: string; tone?: "warning" }> = [];
  if (checks.monthsToClose && checks.monthsToClose.length > 0) {
    rows.push({
      id: "months",
      text: t("dashboard.finance.checks.months", { count: count(checks.monthsToClose.length, locale), oldest: month(checks.monthsToClose[0]!, locale) }),
      href: "/accounting/periods",
      tone: checks.monthsToClose.length > 1 ? "warning" : undefined,
    });
  }
  if (checks.failedPostings) rows.push({ id: "postings", text: t("dashboard.finance.checks.postings", { count: count(checks.failedPostings, locale) }), href: "/accounting/reliability", tone: "warning" });
  if (checks.drawersWaiting > 0) {
    rows.push({ id: "drawers-waiting", text: t("dashboard.finance.checks.drawersWaiting", { count: count(checks.drawersWaiting, locale) }), href: can(props, "sales.view") ? "/sales/register-sessions?status=closed" : undefined, tone: "warning" });
  }
  if (checks.drawersOff > 0) {
    rows.push({ id: "drawers-off", text: t("dashboard.finance.checks.drawersOff", { count: count(checks.drawersOff, locale) }), href: can(props, "sales.view") ? "/sales/register-sessions?status=closed" : undefined });
  }
  return (
    <WidgetFrame
      testId="dashboard-finance-checks"
      icon={<BookCheck />}
      tone={rows.some((row) => row.tone === "warning") ? "warning" : "primary"}
      title={t("dashboard.finance.checks.title")}
      subtitle={checks.lastClosed ? t("dashboard.finance.checks.lastClosed", { month: month(checks.lastClosed, locale) }) : undefined}
    >
      {rows.length === 0 ? (
        <WidgetClear>{t("dashboard.finance.checks.clear")}</WidgetClear>
      ) : (
        <WidgetList>
          {rows.map((row) => (
            <WidgetRow key={row.id} testId={`dashboard-finance-check-${row.id}`} text={row.text} href={row.href} action={t("dashboard.till.attention.open")} tone={row.tone} />
          ))}
        </WidgetList>
      )}
    </WidgetFrame>
  );
}


// ------------------------------------------------------------------ the overview's financial summary

/**
 * The overview's financial summary: cash and bank, the month's statement and
 * the bills to pay, each a card of its own inside one frame (widget-registry.tsx
 * draws the frame), each read behind its own Suspense boundary: its icon tile,
 * name and figure, its lines, and the way to the full screen. Web glow-up
 * W6-T1: the Figma export's pixel sizes and hexes became the kit's type,
 * radius and ink tokens, so these cards read like every other widget.
 */

const SUMMARY_CARD = "rounded-card border-border bg-card flex h-full min-w-0 flex-col border p-5";
const SUMMARY_LINES = "text-body mt-4 min-w-0 border-t";
const SUMMARY_LINE = "flex min-w-0 items-center gap-3 border-b py-2.5";
/** A bill: the supplier, what is due, the day at the end. */
const BILL_LINE = "grid grid-cols-[minmax(0,1fr)_max-content_max-content] items-center gap-x-3 border-b py-2.5";

/** One card of the financial summary: its icon tile, its name over its figure, its lines, the footer pinned to the bottom. */
function SummaryCard({
  testId,
  icon,
  label,
  labelTitle,
  value,
  children,
  footer,
}: {
  testId: string;
  icon: ReactNode;
  label: string;
  labelTitle?: string;
  value: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section className={SUMMARY_CARD} data-testid={testId}>
      <header className="flex min-w-0 items-center gap-3">
        <span className="flex shrink-0" aria-hidden>
          {icon}
        </span>
        <div className="min-w-0">
          <h3 className={cn("text-small truncate", INK.subtitle)} title={labelTitle}>
            {label}
          </h3>
          <p className={cn("text-figure-m truncate tabular-nums", INK.title)} title={value}>
            {value}
          </p>
        </div>
      </header>
      <div className={cn(SUMMARY_LINES, INK.rule, INK.body)}>{children}</div>
      {footer ? <footer className="text-small mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-4">{footer}</footer> : null}
    </section>
  );
}

function SummaryLine({ icon, label, value, tone }: { icon?: ReactNode; label: string; value: string; tone?: "bad" }) {
  return (
    <div className={cn(SUMMARY_LINE, INK.rule)}>
      {icon ? <IconTile icon={icon} tone="neutral" size="sm" /> : null}
      {/* A label wraps to a second line rather than being cut ("Other income less other expen…"), in any language. */}
      <span className="min-w-0 flex-1 break-words">{label}</span>
      <span className={cn("shrink-0 font-semibold tabular-nums", tone === "bad" && "text-status-danger-ink")}>{value}</span>
    </div>
  );
}

export function SummaryCardLoading({ rows = 3 }: { rows?: number }) {
  return (
    <div className={cn(SUMMARY_CARD, "min-h-72")} aria-busy="true">
      <div className="flex items-center gap-3">
        <Skeleton className="rounded-tile size-8 shrink-0" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-3.5 w-32" />
          <Skeleton className="h-5 w-36" />
        </div>
      </div>
      <div className={cn(SUMMARY_LINES, INK.rule)}>
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className={cn(SUMMARY_LINE, "justify-between py-3.5", INK.rule)}>
            <Skeleton className="h-3.5" style={{ width: `${40 + ((index * 19) % 30)}%` }} />
            <Skeleton className="h-3.5 w-20" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** How many money accounts the card lists; the rest are a click away. */
const ACCOUNTS_SHOWN = 4;

/** Cash and bank: what every money account holds now, the first few by name. */
export async function MoneyAccountsSummary(props: SectionProps) {
  const { t } = props;
  const { accounts, transit, total } = await moneyAccounts(props.scope);
  return (
    <SummaryCard
      testId="dashboard-money-accounts"
      icon={<CashBalanceIcon />}
      label={t("dashboard.finance.summary.cash")}
      value={money(total, props)}
      footer={
        <ViewLink href="/accounting/cash-bank">
          {t("dashboard.finance.summary.accounts")}
        </ViewLink>
      }
    >
      {accounts.slice(0, ACCOUNTS_SHOWN).map((account) => (
        <SummaryLine
          key={account.id}
          icon={account.subtype === "bank" ? <Landmark /> : account.subtype === "cash" ? <HandCoins /> : <Wallet />}
          label={account.name}
          value={money(account.balance, props)}
          tone={account.balance < 0 ? "bad" : undefined}
        />
      ))}
      {transit !== 0 ? <SummaryLine icon={<Receipt />} label={t("dashboard.finance.accounts.transit")} value={money(transit, props)} /> : null}
    </SummaryCard>
  );
}

/** The month's statement: its net sales, what they cost, the running costs, and the net profit under them. */
export async function ProfitMonthSummary(props: SectionProps & { month: StatementMonth }) {
  const { t } = props;
  const summary = await profitSummary(props.scope, props.month);
  const loss = summary.netProfit < 0;
  return (
    <SummaryCard
      testId="dashboard-profit-month"
      icon={<MonthToDateIcon />}
      label={props.month === "last" ? t("dashboard.finance.summary.lastMonth") : t("dashboard.finance.summary.monthToDate")}
      labelTitle={summary.partial ? t("dashboard.finance.profit.partial") : undefined}
      value={money(summary.netSales, props)}
    >
      <SummaryLine label={t("dashboard.finance.summary.totalSales")} value={money(summary.netSales, props)} />
      <SummaryLine label={t("dashboard.finance.profit.costOfSales")} value={money(summary.costOfSales, props)} />
      <SummaryLine label={t("dashboard.finance.summary.expenses")} value={money(summary.operatingExpenses, props)} />
      {summary.otherNet !== 0 ? <SummaryLine label={t("dashboard.finance.profit.other")} value={money(summary.otherNet, props)} /> : null}
      <div
        className={cn(
          "rounded-control mt-4 flex items-center justify-between gap-3 px-3.5 py-2.5",
          loss ? "bg-status-danger-soft text-status-danger-ink" : "bg-status-success-soft text-status-success-ink",
        )}
        data-testid="dashboard-profit-net"
      >
        <span className="text-body truncate font-semibold">{t("dashboard.finance.summary.netProfit")}</span>
        <span className="text-title-2 shrink-0 tabular-nums">{money(summary.netProfit, props)}</span>
      </div>
    </SummaryCard>
  );
}

/** How many bills the card lists. */
const BILLS_SHOWN = 3;

/** The bills to pay: what is past due or due within the week, the soonest few, and how many in all. */
export async function BillsDueSummary(props: SectionProps) {
  const { t, locale } = props;
  const { rows, overdue, dueSoon, count: bills } = await billsDue(props.scope, BILLS_SHOWN);
  const canOpen = can(props, "purchasing.view");
  return (
    <SummaryCard
      testId="dashboard-bills-due"
      icon={<BillsCardIcon />}
      label={t("dashboard.finance.summary.payables")}
      value={money(overdue + dueSoon, props)}
      footer={
        <>
          {canOpen ? (
            <ViewLink href="/purchases/bills?status=open">
              {t("dashboard.finance.summary.bills")}
            </ViewLink>
          ) : (
            <span />
          )}
          {bills > 0 ? <span className={cn("text-caption", INK.subtitle)}>{t("dashboard.finance.summary.billsDue", { count: count(bills, locale), days: BILLS_DUE_DAYS })}</span> : null}
        </>
      }
    >
      {rows.length === 0 ? (
        <div className="pt-3">
          <WidgetClear>{t("dashboard.finance.bills.empty")}</WidgetClear>
        </div>
      ) : (
        rows.map((bill) => (
          <div key={bill.id} className={cn(BILL_LINE, INK.rule)} data-testid="dashboard-bill">
            {canOpen ? (
              <Link href={`/purchases/bills/${bill.id}`} className="truncate hover:underline" title={bill.number}>
                {bill.supplier || bill.number}
              </Link>
            ) : (
              <span className="truncate" title={bill.number}>
                {bill.supplier || bill.number}
              </span>
            )}
            <span className="font-semibold tabular-nums">{money(bill.dueAmount, props)}</span>
            <span
              className={cn("text-small text-end", bill.overdue ? "text-status-danger-ink font-medium" : "text-ink-3")}
              title={bill.overdue ? t("dashboard.finance.bills.overdueSince", { day: day(bill.dueDate, props) }) : t("dashboard.finance.bills.due", { day: day(bill.dueDate, props) })}
            >
              {day(bill.dueDate, props)}
            </span>
          </div>
        ))
      )}
    </SummaryCard>
  );
}
