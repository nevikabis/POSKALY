import { setRequestLocale } from "next-intl/server";
import { FiscalPeriods, type FiscalPeriodRow, type FiscalYearCloseOption } from "@/components/accounting/fiscal-periods";
import { requirePermission } from "@/lib/access/page-guard";
import { businessDay } from "@/lib/dates/business-time";
import { accountingViewerOf, canClosePeriods } from "@/lib/accounting/accounting-actor";
import { closableMonths, latestClosedPeriod, listFiscalPeriods, periodsFor } from "@/lib/accounting/periods";
import { completedFiscalYearClosePlans, openFiscalYearMonths } from "@/lib/accounting/year-close";
import { statementContext } from "@/lib/accounting/statements/statement-context";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Accounting → Fiscal periods: what is closed, and closing the next month. */
export default async function PeriodsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "accounting.view");
  const viewer = accountingViewerOf(session.user);
  const [context, periods, latest] = await Promise.all([statementContext(), listFiscalPeriods(), latestClosedPeriod()]);
  const { timezone } = context;
  const rows: FiscalPeriodRow[] = periodsFor(periods, viewer.scope).map((period) => ({
    id: String(period._id),
    label: period.label,
    fromDay: businessDay(new Date(period.from), period.timezone || timezone),
    toDay: businessDay(new Date(period.to), period.timezone || timezone),
    status: period.status,
    closedDay: businessDay(new Date(period.closedAt), period.timezone || timezone),
    closedBy: period.closedBy?.name ?? null,
    reopenedDay: period.reopenedAt ? businessDay(new Date(period.reopenedAt), period.timezone || timezone) : null,
    reopenedBy: period.reopenedBy?.name ?? null,
    note: period.note ?? null,
    // A branch-limited viewer gets no whole-business figures.
    snapshot: period.snapshot
      ? { income: period.snapshot.income, expenses: period.snapshot.expenses, net: period.snapshot.net, journals: period.snapshot.journals }
      : null,
  }));
  const yearCloseOptions: FiscalYearCloseOption[] = completedFiscalYearClosePlans(context.today, context.fiscalYearStart).map((year) => ({
    ...year,
    openMonths: openFiscalYearMonths(year, latest?.label ?? null),
  }));
  return (
    <FiscalPeriods
      periods={rows}
      closable={closableMonths(new Date(), timezone, latest?.label ?? null)}
      closedThrough={latest?.label ?? null}
      canClose={canClosePeriods(viewer)}
      timezone={timezone}
      yearCloseOptions={yearCloseOptions}
    />
  );
}
