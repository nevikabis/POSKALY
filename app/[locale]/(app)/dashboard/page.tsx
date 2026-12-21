import { Suspense } from "react";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { ArrowUpRight } from "@/components/icons/i/arrow-up-right";
import { BarChart3 } from "@/components/icons/i/bar-chart-3";
import { LayoutDashboard } from "@/components/icons/i/layout-dashboard";
import Link from "@/components/language/link";
import { EmptyState } from "@/components/common/empty-state";
import { DashboardHeader } from "@/components/common/dashboard-header";
import { Button } from "@/components/ui/button";
import { DashboardBranchFilter } from "@/components/dashboard/dashboard-branch-filter";
import { DashboardPeriodFilter } from "@/components/dashboard/dashboard-period-filter";
import { HotelSummaryWidget } from "@/components/dashboard/hotel-summary-widget";
import { RestaurantSummaryWidget } from "@/components/dashboard/restaurant-summary-widget";
import { PharmacyDayWidget } from "@/components/dashboard/pharmacy-day-widget";
import { GymDayWidget } from "@/components/dashboard/gym-day-widget";
import { READ_ACCESS } from "@/lib/gym/gym-access";
import { DashboardLive, HeroGreeting } from "@/components/dashboard/dashboard-live";
import { HeroActions, HeroFigures, HeroFiguresLoading, HeroRow, OverviewHero, StoreStatus } from "@/components/dashboard/overview-v3";
import { DashboardSection, OverviewSection } from "@/components/dashboard/widget-registry";
import { WidgetBoundary } from "@/components/dashboard/widget-boundary";
import { PANEL } from "@/components/dashboard/widget-frame";
import { requirePermission, requireSession } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation } from "@/lib/access/scope";
import { reportStaleCronJobs } from "@/lib/cron/health";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { fileLocale, serverTranslate } from "@/lib/accounting/statements/statement-request";
import type { DashboardScope } from "@/lib/dashboard/dashboard-data";
import type { StatementMonth } from "@/lib/dashboard/finance-data";
import { dashboardPlan, hiddenDashboardParts } from "@/lib/dashboard/widgets";
import { localeHref } from "@/lib/i18n/locale-routing";
import { hiddenNavFeatures, homePathFor } from "@/lib/navigation/nav-features";
import { getBusinessType } from "@/lib/business-type";
import { attentionFirstFor } from "@/lib/dashboard/shop-day";
import { DASHBOARD_PERIOD_FALLBACK_LABELS, dashboardPeriodOf, isChartSpan } from "@/lib/dates/dashboard-period";
import { ANY_REPORT_PERMISSION } from "@/lib/reports/report-catalog";
import { reportClock, reportViewerOf } from "@/lib/reports/report-context";
import { reportTranslator } from "@/lib/reports/report-text";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ location?: string | string[]; period?: string | string[]; from?: string | string[]; to?: string | string[]; money?: string | string[]; chart?: string | string[] }>;
}

const OBJECT_ID = /^[0-9a-f]{24}$/i;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** "2026-08-27" → "27 Aug 2026", the business day as written. */
const formatDay = (day: string, locale: string) =>
  new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00.000Z`));

/**
 * The landing page (PLAN §2.1 Dashboard), laid out for the viewer's job
 * (role dashboards, 2026-10-18): the owner's and manager's overview, the
 * till, stock, buying or money (lib/dashboard/widgets.ts). The focus comes
 * from the role (Staff → Roles) or, by default, from the viewer's keys; each
 * widget shows only to someone holding the keys behind it, and someone whose
 * keys reach into another job gets that job's widgets below their own. For
 * the business or one branch (`?location=`); the sales figures cover the
 * period picked (`?period=` or `?from=&to=`, today by default), shown only
 * when a widget follows it; the overview's financial summary reads this
 * month's statement or last month's (`?money=last`), and its sales
 * overview may read a span of its own (`?chart=`). "Today" is the business
 * timezone's day.
 *
 * Rendered on the server and never cached; every widget awaits its own query
 * behind its own Suspense boundary, so the labels are on screen at once and
 * each figure lands as soon as it is read.
 */
export default async function DashboardPage({ params, searchParams }: PageProps) {
  const [{ locale }, search] = await Promise.all([params, searchParams]);
  setRequestLocale(locale);
  // A role without the dashboard has another home; the logo and the "back to dashboard" links still bring it here.
  const { user } = await requireSession(locale);
  if (!hasPermission(user.permissions, "dashboard.view")) redirect(await localeHref(locale, await homePathFor(user)));
  const session = await requirePermission(locale, "dashboard.view");
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  // The one page everyone visits raises the alarm about stopped jobs, after
  // the response is on its way.
  after(() => reportStaleCronJobs());

  const permissions = session.user.permissions;
  const can = (required: string | readonly string[]) => hasPermission(permissions, required);
  const viewer = reportViewerOf(session.user);
  const asked = first(search.location);
  // A branch outside the viewer's (or a hand-edited id) reads as all of theirs.
  const locationId = asked && OBJECT_ID.test(asked) && canAccessLocation(viewer.scope, asked) ? asked : null;
  const [clock, words, locations, hidden] = await Promise.all([reportClock(), serverTranslate(fileLocale(locale)), visibleBranches(viewer.scope), hiddenNavFeatures()]);
  const t = reportTranslator(words);
  const period = dashboardPeriodOf({ period: first(search.period), from: first(search.from), to: first(search.to) }, clock.today);
  const scope: DashboardScope = { viewer, clock, locationId, period };
  const periodLabel =
    period.key === "custom"
      ? t("reports.ui.periodRange", { from: formatDay(period.from, locale), to: formatDay(period.to, locale) })
      : words(`admin.dashboardPage.period.${period.key}`, DASHBOARD_PERIOD_FALLBACK_LABELS[period.key]);
  const month: StatementMonth = first(search.money) === "last" ? "last" : "this";
  const chart = first(search.chart);
  const chartSpan = isChartSpan(chart) ? chart : null;
  // Posmic D-819: a hotel shop's quick actions are the front office's (till-sections.tsx `QuickActions`).
  const section = { scope, t, locale, periodLabel, branches: locations.length, month, chartSpan, hotel: !hidden.includes("bt:hotel.pms") };

  // A widget of a part switched off (HR's while HR is off) is left out.
  const plan = dashboardPlan(permissions, session.user.dashboardFocus, hiddenDashboardParts(hidden));
  const hotel = !hidden.includes("bt:hotel.pms");
  const overview = plan.focus === "overview";
  const shown = new Set(plan.sections.flatMap((entry) => entry.widgets));
  // The overview names the period; every other job says what it is about.
  const subtitle =
    plan.focus === "overview"
      ? undefined
      : plan.focus === "till"
        ? shown.has("ownCards")
          ? t("dashboard.till.subtitleOwn", { period: periodLabel })
          : t("dashboard.till.subtitle")
        : t(`dashboard.focus.subtitle.${plan.focus}`);
  const updatedAt = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { hour: "numeric", minute: "2-digit", timeZone: clock.timezone }).format(clock.now);
  const userName = session.user.name?.split(" ")[0] || session.user.email?.split("@")[0] || "";
  const failed = { title: t("dashboard.failed.title"), body: t("dashboard.failed.body"), retry: t("dashboard.failed.retry") };
  // The business day, written out, under the greeting.
  const dayLine = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${clock.today}T00:00:00.000Z`),
  );
  // The hero's figures come only from reads its widgets already make: the period's figures and the till now.
  const heroSales = shown.has("kpis");
  const heroDrawers = shown.has("posOperations");
  const boundary = `${locationId ?? "all"}:${clock.today}:${period.key}:${period.from}:${period.to}`;
  const branchIds = locationId ? [locationId] : locations.map((branch) => branch._id);
  // Posmic HC lane A (D-810): a hotel opens on its summary, for whoever may open the hotel's pages.
  const hotelSummary = hotel && can(["hotel.view", "hotel.reserve", "hotel.setup"]);
  // Posmic D-817 (R5): a restaurant-type shop with the restaurant on opens on its tables, covers, open tabs and kitchen time.
  const restaurantSummary = !hotelSummary && !hidden.includes("restaurant") && can(["restaurant.tables", "restaurant.manage"]);
  // Posmic POS-107 S13: a pharmacy's Overview opens on the stock to watch (expiring batches, low stock), for whoever sees stock.
  const pharmacyDay = overview && hidden.includes("notPharmacy") && can("inventory.view");
  // Gym & Club fixes (D17): a gym opens on its day (members, visits, who is in, plans ending, dues), for whoever reads its pages.
  const gymDay = hidden.includes("notGym") && can([...READ_ACCESS]);
  // Posmic POS-107 S13: a shop that sells off a shelf (retail, grocery, fashion, electronics, hardware) puts what needs attention first.
  const attentionFirst = overview && attentionFirstFor(await getBusinessType());

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-6 pb-8 text-foreground lg:space-y-8" data-testid="dashboard" data-focus={plan.focus} data-plain-backdrop="">
      {overview ? (
        <OverviewHero
          label={periodLabel}
          greeting={<HeroGreeting name={userName} />}
          date={
            <>
              <span data-testid="dashboard-date">{dayLine}</span>
              {/* The overview reads itself again every minute; said to a screen reader only. */}
              <DashboardLive at={clock.now.toISOString()} label={t("dashboard.live.label")} updated={t("dashboard.live.updated", { time: updatedAt })} quiet />
            </>
          }
          controls={
            <>
              {/* The store's state follows the branch picked; it streams in on its own. */}
              {can(["sales.view", "reports.sales"]) ? (
                <Suspense fallback={null}>
                  <StoreStatus {...section} />
                </Suspense>
              ) : null}
              {locations.length > 1 ? <DashboardBranchFilter locations={locations} value={locationId ?? ""} /> : null}
              {plan.periodDriven ? <DashboardPeriodFilter today={clock.today} period={period} showDays /> : null}
            </>
          }
        >
          <HeroRow>
            {heroSales || heroDrawers ? (
              <WidgetBoundary key={`hero:${boundary}`} kind="card" words={failed}>
                <Suspense fallback={<HeroFiguresLoading />}>
                  <HeroFigures {...section} sales={heroSales} drawers={heroDrawers} />
                </Suspense>
              </WidgetBoundary>
            ) : (
              <div />
            )}
            <HeroActions {...section} />
          </HeroRow>
        </OverviewHero>
      ) : (
        <DashboardHeader
          userName={userName}
          period={period}
          today={clock.today}
          subtitle={subtitle}
          filter={
            plan.periodDriven || locations.length > 1 ? (
              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:justify-end sm:gap-2.5">
                {plan.periodDriven ? <DashboardPeriodFilter today={clock.today} period={period} /> : null}
                {locations.length > 1 ? <DashboardBranchFilter locations={locations} value={locationId ?? ""} /> : null}
              </div>
            ) : null
          }
          actions={
            can(ANY_REPORT_PERMISSION) ? (
              <Button asChild variant="secondary" className="group flex-1 sm:flex-none">
                <Link href="/reports">
                  <BarChart3 className="text-ink-3 size-4" aria-hidden />
                  {t("dashboard.actions.reports")}
                  <ArrowUpRight className="text-ink-3 size-3.5 transition-transform group-hover:-translate-y-px group-hover:translate-x-px rtl:-scale-x-100" aria-hidden />
                </Link>
              </Button>
            ) : null
          }
        />
      )}

      {hotelSummary ? <HotelSummaryWidget branchIds={branchIds} /> : null}
      {restaurantSummary ? (
        <Suspense fallback={<div className="rounded-card h-24 animate-pulse border" />}>
          <RestaurantSummaryWidget branchIds={branchIds} today={clock.today} timezone={clock.timezone} locale={locale} />
        </Suspense>
      ) : null}
      {gymDay ? (
        <Suspense fallback={<div className="rounded-card h-24 animate-pulse border" />}>
          <GymDayWidget scope={scope} locale={locale} />
        </Suspense>
      ) : null}
      {pharmacyDay ? (
        <Suspense fallback={null}>
          <PharmacyDayWidget scope={scope} canReport={can("reports.inventory")} locale={locale} />
        </Suspense>
      ) : null}

      {plan.sections.map((entry, index) =>
        // The owner's overview reads in bands (admin dashboard v2); every other job in its own section.
        entry.focus === "overview" ? (
          <OverviewSection key={entry.focus} section={entry} context={{ ...section, focus: plan.focus }} boundary={boundary} attentionFirst={attentionFirst} />
        ) : (
          <DashboardSection
            key={entry.focus}
            section={entry}
            context={{ ...section, focus: plan.focus }}
            heading={index > 0 ? t(`dashboard.focus.title.${entry.focus}`) : null}
            boundary={boundary}
          />
        ),
      )}
      {/* Targets show only when set: with nothing else, the role has nothing here. */}
      {[...shown].every((id) => id === "targets") ? (
        <div className={PANEL} data-testid="dashboard-nothing">
          <EmptyState kind="empty" icon={<LayoutDashboard />} title={t("dashboard.nothing")} size="lg" />
        </div>
      ) : null}
    </div>
  );
}
