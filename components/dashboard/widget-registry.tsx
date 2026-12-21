import { Suspense, type ReactNode } from "react";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { PackageX } from "@/components/icons/i/package-x";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { Truck } from "@/components/icons/i/truck";
import { Vault } from "@/components/icons/i/vault";
import { Wallet } from "@/components/icons/i/wallet";
import { IconTile } from "@/components/common/icon-tile";
import { statsGridColumnsFor } from "@/components/common/dashboard-stat-card";
import { CardLoading, DuesCard, LowStockCard, RegistersCard, TopProductsLoading, TopProductsSection, type SectionProps } from "@/components/dashboard/dashboard-sections";
import { ActivityFeed, BusyHours, CategoryMix, InTransitTile, StockOutTile } from "@/components/dashboard/overview-widgets";
import {
  BranchPerformanceSection,
  PosOperationsSection,
  SalesOverviewLoading,
  SalesOverviewSection,
} from "@/components/dashboard/overview-v3";
import { INK, PANEL, WidgetSkeleton } from "@/components/dashboard/widget-frame";
import {
  AttentionSection,
  ListSectionLoading,
  OwnCards,
  OwnCardsLoading,
  OwnDrawerBanner,
  QuickActions,
  RecentSalesSection,
  ShiftCard,
  ShiftCardLoading,
  TargetCard,
} from "@/components/dashboard/till-sections";
import { ExpiringBatches, LowStockList, StockCards, StockCardsLoading, StockWork } from "@/components/dashboard/stock-widgets";
import { OpenOrders, PurchaseCards, PurchaseCardsLoading, TopSuppliers } from "@/components/dashboard/purchase-widgets";
import {
  BillsDue,
  BillsDueSummary,
  FinanceCards,
  FinanceCardsLoading,
  FinanceChecks,
  MoneyAccounts,
  MoneyAccountsSummary,
  ProfitMonth,
  ProfitMonthSummary,
  Receivables,
  SummaryCardLoading,
} from "@/components/dashboard/finance-widgets";
import { DashboardMoneyMonth } from "@/components/dashboard/dashboard-money-month";
import { Approvals, Team } from "@/components/dashboard/team-widgets";
import { HrApprovalsWidget } from "@/components/dashboard/hr-approvals-widget";
import { TodayAppointmentsWidget } from "@/components/dashboard/today-appointments-widget";
import { HrCards, HrCardsLoading, HrClockedIn, HrDocuments, HrHoursToFix, HrLeavePending, HrOnLeave, HrPayroll, HrToday, HrTrend, MyShift } from "@/components/dashboard/hr-widgets";
import { MyTasksWidget } from "@/components/customers/tasks/my-tasks-widget";
import { WidgetBoundary, type WidgetFailedWords } from "@/components/dashboard/widget-boundary";
import type { StatementMonth } from "@/lib/dashboard/finance-data";
import type { ChartSpan } from "@/lib/dates/dashboard-period";
import { cardCount, DASHBOARD_WIDGETS, overviewBands, type DashboardFocus, type DashboardSectionPlan, type DashboardWidgetId, type OverviewBand, type WidgetRule } from "@/lib/dashboard/widgets";
import { cn } from "@/lib/utils";

/**
 * What each dashboard widget draws and how it looks while it loads (role
 * dashboards R1). Who sees which, and in what order, is
 * lib/dashboard/widgets.ts; this only renders the plan, one Suspense
 * boundary per widget, so every widget streams in on its own, and one error
 * boundary per widget, so a widget that fails takes nothing else with it.
 */

export interface WidgetContext extends SectionProps {
  /** The viewer's own focus: a widget borrowed from another job may read differently. */
  focus: DashboardFocus;
  /** A figure of how things stand now, drawn small under the period's figures. */
  compact?: boolean;
  /** Branches the viewer may see: the overview compares them only when there are two or more. */
  branches?: number;
  /** The month the overview's financial summary reads its statement for (`?money=`). */
  month?: StatementMonth;
  /** The sales overview's own span (`?chart=`); none while it follows the page's period. */
  chartSpan?: ChartSpan | null;
}

interface WidgetView {
  view: (context: WidgetContext) => ReactNode;
  loading: (context: WidgetContext) => ReactNode;
}

function list(rows = 4) {
  return function ListLoading() {
    return <ListSectionLoading rows={rows} />;
  };
}
const none = () => null;

const VIEWS: Record<DashboardWidgetId, WidgetView> = {
  // The period's key figures are the overview hero's tiles (page.tsx reads them for it): no row of their own (W2A-1).
  kpis: { view: none, loading: none },
  salesOverview: { view: (context) => <SalesOverviewSection {...context} />, loading: () => <SalesOverviewLoading /> },
  branchPerformance: { view: (context) => <BranchPerformanceSection {...context} />, loading: () => <WidgetSkeleton rows={4} /> },
  posOperations: { view: (context) => <PosOperationsSection {...context} />, loading: () => <WidgetSkeleton rows={5} /> },
  registers: {
    view: (context) => <RegistersCard {...context} />,
    loading: (context) => <CardLoading label={context.t("dashboard.cards.openRegisters")} icon={<Vault />} compact={context.compact} />,
  },
  lowStock: {
    view: (context) => <LowStockCard {...context} />,
    loading: (context) => <CardLoading label={context.t("dashboard.cards.lowStock")} icon={<PackageX />} compact={context.compact} />,
  },
  stockOut: {
    view: (context) => <StockOutTile {...context} />,
    loading: (context) => <CardLoading label={context.t("dashboard.stock.cards.out")} icon={<PackageX />} compact />,
  },
  inTransit: {
    view: (context) => <InTransitTile {...context} />,
    loading: (context) => <CardLoading label={context.t("dashboard.stock.cards.transit")} icon={<Truck />} compact />,
  },
  dues: {
    view: (context) => <DuesCard {...context} />,
    loading: (context) => <CardLoading label={context.t("dashboard.cards.dues")} icon={<HandCoins />} compact={context.compact} />,
  },
  categoryMix: { view: (context) => <CategoryMix {...context} />, loading: list(5) },
  activity: { view: (context) => <ActivityFeed {...context} />, loading: list(6) },
  busyHours: { view: (context) => <BusyHours {...context} />, loading: list(5) },
  topProducts: { view: (context) => <TopProductsSection {...context} />, loading: () => <TopProductsLoading /> },
  ownCards: { view: (context) => <OwnCards {...context} />, loading: (context) => <OwnCardsLoading t={context.t} /> },
  // Outside the till view, a drawer only while the viewer works one.
  shift: {
    // The till's own card; elsewhere only a line for a drawer the viewer opened themselves.
    view: (context) => (context.focus === "till" ? <ShiftCard {...context} /> : <OwnDrawerBanner {...context} />),
    loading: (context) => (context.focus === "till" ? <ShiftCardLoading /> : null),
  },
  recentSales: { view: (context) => <RecentSalesSection {...context} />, loading: list() },
  attention: {
    view: (context) => <AttentionSection {...context} alwaysShow={context.focus === "till"} />,
    loading: (context) => (context.focus === "till" ? <ListSectionLoading rows={2} /> : null),
  },
  targets: { view: (context) => <TargetCard {...context} />, loading: none },
  quickActions: { view: (context) => <QuickActions {...context} />, loading: list(2) },
  stockCards: { view: (context) => <StockCards {...context} />, loading: (context) => <StockCardsLoading t={context.t} /> },
  stockWork: { view: (context) => <StockWork {...context} />, loading: list() },
  lowStockList: {
    view: (context) => (context.focus === "overview" ? <LowStockList {...context} limit={5} look="table" /> : <LowStockList {...context} />),
    loading: list(5),
  },
  expiringBatches: { view: (context) => <ExpiringBatches {...context} />, loading: list(3) },
  purchaseCards: {
    view: (context) => <PurchaseCards {...context} />,
    loading: (context) => <PurchaseCardsLoading t={context.t} permissions={context.scope.viewer.permissions} />,
  },
  openOrders: { view: (context) => <OpenOrders {...context} />, loading: list(5) },
  topSuppliers: { view: (context) => <TopSuppliers {...context} />, loading: list(4) },
  financeCards: {
    view: (context) => <FinanceCards {...context} />,
    loading: (context) => <FinanceCardsLoading t={context.t} permissions={context.scope.viewer.permissions} />,
  },
  // The overview draws the money widgets as the financial summary's cards.
  profitMonth: {
    view: (context) => (context.focus === "overview" ? <ProfitMonthSummary {...context} month={context.month ?? "this"} /> : <ProfitMonth {...context} />),
    loading: (context) => (context.focus === "overview" ? <SummaryCardLoading rows={3} /> : <ListSectionLoading rows={5} />),
  },
  receivables: { view: (context) => <Receivables {...context} />, loading: list(5) },
  moneyAccounts: {
    view: (context) => (context.focus === "overview" ? <MoneyAccountsSummary {...context} /> : <MoneyAccounts {...context} />),
    loading: (context) => (context.focus === "overview" ? <SummaryCardLoading rows={2} /> : <ListSectionLoading rows={3} />),
  },
  billsDue: {
    view: (context) => (context.focus === "overview" ? <BillsDueSummary {...context} /> : <BillsDue {...context} />),
    loading: (context) => (context.focus === "overview" ? <SummaryCardLoading rows={3} /> : <ListSectionLoading rows={4} />),
  },
  financeChecks: { view: (context) => <FinanceChecks {...context} />, loading: list(3) },
  approvals: {
    view: (context) => <Approvals {...context} />,
    loading: (context) => <CardLoading label={context.t("dashboard.team.approvals.title")} icon={<ShieldCheck />} compact />,
  },
  team: { view: (context) => <Team {...context} />, loading: list(4) },
  hrClockedIn: { view: (context) => <HrClockedIn {...context} />, loading: list(4) },
  hrToday: { view: (context) => <HrToday {...context} />, loading: list(4) },
  hrLeavePending: { view: (context) => <HrLeavePending {...context} />, loading: list(3) },
  hrCards: { view: (context) => <HrCards {...context} />, loading: (context) => <HrCardsLoading t={context.t} /> },
  hrTrend: { view: (context) => <HrTrend {...context} />, loading: list(7) },
  hrOnLeave: { view: (context) => <HrOnLeave {...context} />, loading: list(3) },
  hrDocuments: { view: (context) => <HrDocuments {...context} />, loading: list(3) },
  hrHoursToFix: { view: (context) => <HrHoursToFix {...context} />, loading: list(3) },
  hrPayroll: { view: (context) => <HrPayroll {...context} />, loading: list(4) },
  // Nothing while it loads: most people on the till have no shift to show.
  myShift: { view: (context) => <MyShift {...context} />, loading: none },
  // HRM2 (Q29): nothing while it loads on the till, where it shows only when something waits.
  hrApprovals: { view: (context) => <HrApprovalsWidget {...context} />, loading: (context) => (context.focus === "till" ? null : <ListSectionLoading rows={3} />) },
  // CRM 2 P48: draws nothing while it loads, as it takes no room without tasks.
  myTasks: { view: (context) => <MyTasksWidget {...context} />, loading: none },
  // A business that books; read in the browser with the calendar's own read (it shows its own loading state).
  todayAppointments: {
    view: (context) => <TodayAppointmentsWidget locationId={context.scope.locationId} today={context.scope.clock.today} zone={context.scope.clock.timezone} locale={context.locale} />,
    loading: none,
  },
};

function Widget({ id, context, boundary, failed }: { id: DashboardWidgetId; context: WidgetContext; boundary: string; failed: WidgetFailedWords }) {
  const view = VIEWS[id];
  const rule: WidgetRule = DASHBOARD_WIDGETS[id];
  const kind = rule.slot !== "cards" ? "panel" : cardCount(id, context.scope.viewer.permissions) > 1 ? "cards" : "card";
  return (
    <WidgetBoundary key={`${id}:${boundary}`} kind={kind} words={failed}>
      <Suspense fallback={view.loading(context)}>{view.view(context)}</Suspense>
    </WidgetBoundary>
  );
}

/**
 * One job's widgets: its figures in a row, then a wide column and a narrow
 * one. Where the period's figures meet figures of how things stand now (the
 * overview's open registers, low stock, dues, cash), the latter take a row of
 * smaller tiles of their own, so the period's figures lead. A job with only
 * narrow widgets lays them out side by side instead of leaving the wide
 * column empty.
 */
export function DashboardSection({
  section,
  context,
  heading,
  boundary,
}: {
  section: DashboardSectionPlan;
  context: WidgetContext;
  heading: string | null;
  boundary: string;
}) {
  const permissions = context.scope.viewer.permissions;
  const slot = (name: "cards" | "main" | "side") => section.widgets.filter((id) => DASHBOARD_WIDGETS[id].slot === name);
  const cards = slot("cards");
  const main = slot("main");
  const side = slot("side");
  const periodDriven = (id: DashboardWidgetId) => (DASHBOARD_WIDGETS[id] as WidgetRule).periodDriven === true;
  const lead = cards.filter(periodDriven);
  const standing = cards.filter((id) => !periodDriven(id));
  const rows = lead.length > 0 && standing.length > 0 ? [{ ids: lead, compact: false }, { ids: standing, compact: true }] : cards.length > 0 ? [{ ids: cards, compact: false }] : [];
  const failed: WidgetFailedWords = { title: context.t("dashboard.failed.title"), body: context.t("dashboard.failed.body"), retry: context.t("dashboard.failed.retry") };
  const widget = (id: DashboardWidgetId, compact = false) => <Widget key={id} id={id} context={compact ? { ...context, compact } : context} boundary={boundary} failed={failed} />;
  return (
    <section className="space-y-4" data-testid={`dashboard-section-${section.focus}`}>
      {heading ? (
        <div className="flex items-center gap-3 pt-4">
          <h2 className="text-caption text-ink-3 font-semibold uppercase tracking-wider">{heading}</h2>
          <span className="h-px flex-1 bg-border" aria-hidden />
        </div>
      ) : null}
      {rows.map((row) => (
        <div
          key={row.compact ? "standing" : "lead"}
          className={`grid gap-4 ${statsGridColumnsFor(row.ids.reduce((total, id) => total + cardCount(id, permissions), 0))}`}
          data-testid={row.compact ? "dashboard-cards-now" : "dashboard-cards"}
        >
          {row.ids.map((id) => widget(id, row.compact))}
        </div>
      ))}
      {main.length > 0 && side.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-4">{main.map((id) => widget(id))}</div>
          <div className="min-w-0 space-y-4">{side.map((id) => widget(id))}</div>
        </div>
      ) : main.length + side.length > 0 ? (
        <div className={cn("grid grid-cols-1 gap-4", side.length > 1 && "lg:grid-cols-2 xl:grid-cols-3")}>{[...main, ...side].map((id) => widget(id))}</div>
      ) : null}
    </section>
  );
}

/** The room above each band (the sales overview keeps its own room below it): one step between every band. */
const BAND_GAP: Record<OverviewBand, string> = { today: "", branches: "mt-6", people: "mt-6", products: "mt-6", money: "mt-6", activity: "mt-6" };

/** A band's panels side by side: how many columns each band takes as the screen widens (the design's widths). */
function bandGrid(band: OverviewBand, count: number): string {
  switch (band) {
    case "today":
    case "activity":
      return "grid-cols-1";
    case "branches":
      // The design's 740 : 568.
      return count > 1 ? "grid-cols-1 xl:grid-cols-[minmax(0,740fr)_minmax(0,568fr)]" : "grid-cols-1";
    case "products":
      // 520 : 340 : 448: the category mix the narrow one, the best sellers the wide one so a product's name has room.
      return count >= 3 ? "grid-cols-1 lg:grid-cols-2 xl:grid-cols-[minmax(0,520fr)_minmax(0,340fr)_minmax(0,448fr)]" : count === 2 ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1";
    default:
      return count >= 3 ? "grid-cols-1 lg:grid-cols-2 xl:grid-cols-3" : count === 2 ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1";
  }
}

/**
 * The financial summary (dashboard v4): one frame with the widget header
 * every panel has (its icon tile, title, and the month the statement
 * covers), around the money widgets' cards, each of which streams in on its own.
 */
function FinancialSummary({ context, month, children }: { context: WidgetContext; month: StatementMonth | null; children: ReactNode }) {
  const { t } = context;
  return (
    <section className={cn(PANEL, "flex flex-col gap-4 py-5")} data-testid="dashboard-financial-summary">
      <header className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 px-5">
        <IconTile icon={<Wallet />} size="sm" shape="round" />
        <h2 className={cn("text-title-3 min-w-0 grow basis-40 truncate", INK.title)}>{t("dashboard.finance.summary.title")}</h2>
        {month ? (
          <DashboardMoneyMonth
            value={month}
            words={{ label: t("dashboard.finance.summary.month"), this: t("dashboard.finance.summary.thisMonth"), last: t("dashboard.finance.summary.lastMonth") }}
          />
        ) : null}
      </header>
      <div className="min-w-0 px-5">{children}</div>
    </section>
  );
}

/**
 * The owner's overview (dashboard v4, 2026-10-20, after the Figma design):
 * the plan's widgets in their bands (lib/dashboard/widgets.ts). The
 * period's figures and its sales overview open the page, the viewer's
 * attention and target under them taking no room when they have nothing to
 * say (their own drawer is in the header's store dialog); each branch
 * beside the busy hours; the products row; the financial summary; and the
 * latest transactions.
 */
/**
 * Posmic POS-107 S13 (lib/dashboard/shop-day.ts): `attentionFirst` puts the viewer's attention and targets before the sales chart,
 * for a shop that sells off a shelf.
 */
export function OverviewSection({ section, context, boundary, attentionFirst = false }: { section: DashboardSectionPlan; context: WidgetContext; boundary: string; attentionFirst?: boolean }) {
  const failed: WidgetFailedWords = { title: context.t("dashboard.failed.title"), body: context.t("dashboard.failed.body"), retry: context.t("dashboard.failed.retry") };
  const widget = (id: DashboardWidgetId) => (
    <Widget
      key={id}
      id={id}
      context={DASHBOARD_WIDGETS[id].slot === "cards" && id !== "kpis" ? { ...context, compact: true } : context}
      // The month and the chart's span are their widgets' alone: only those read again.
      boundary={id === "profitMonth" ? `${boundary}:${context.month ?? "this"}` : id === "salesOverview" ? `${boundary}:${context.chartSpan ?? "page"}` : boundary}
      failed={failed}
    />
  );
  // The design always has the branches beside the busy hours, one branch or many.
  // The key figures are the hero's tiles, so `kpis` takes no panel here (W2A-1).
  const shown = section.widgets.filter((id) => id !== "kpis" && (id !== "branchPerformance" || (context.branches ?? 0) > 0));
  return (
    <div data-testid="dashboard-section-overview">
      {overviewBands(shown).map(({ band, widgets }, index) => {
        const own: DashboardWidgetId[] = band === "today" ? widgets.filter((id) => id === "attention" || id === "targets" || id === "myTasks") : [];
        const panels = widgets.filter((id) => !own.includes(id));
        const ownCards = own.length > 0 ? <div className="grid grid-cols-1 gap-4 empty:hidden lg:grid-cols-2 xl:grid-cols-3">{own.map(widget)}</div> : null;
        return (
          <section key={band} className={cn("space-y-4", index > 0 && BAND_GAP[band])} data-testid={`dashboard-band-${band}`} aria-label={band === "today" ? context.periodLabel : undefined}>
            {band === "today" ? (
              <>
                {attentionFirst ? ownCards : null}
                {panels.map(widget)}
                {attentionFirst ? null : ownCards}
              </>
            ) : band === "money" ? (
              <FinancialSummary context={context} month={panels.includes("profitMonth") ? (context.month ?? "this") : null}>
                <div className={cn("grid gap-4", bandGrid(band, panels.length))}>{panels.map(widget)}</div>
              </FinancialSummary>
            ) : panels.length > 0 ? (
              <div className={cn("grid gap-4", bandGrid(band, panels.length))}>{panels.map(widget)}</div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
