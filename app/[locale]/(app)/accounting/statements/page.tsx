import { getTranslations, setRequestLocale } from "next-intl/server";
import { ArrowLeftRight } from "@/components/icons/i/arrow-left-right";
import { FileSpreadsheet } from "@/components/icons/i/file-spreadsheet";
import { Landmark } from "@/components/icons/i/landmark";
import { PieChart } from "@/components/icons/i/pie-chart";
import { PiggyBank } from "@/components/icons/i/piggy-bank";
import { Receipt } from "@/components/icons/i/receipt";
import { Scale } from "@/components/icons/i/scale";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { HubList } from "@/components/common/hub-list";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { seesWholeBusiness, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { fallbackTranslator, textOf, type StatementTextKey } from "@/lib/accounting/statements/statement-text";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Accounting → Statements: each statement, what it answers, one click away. */
export default async function StatementsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, [...STATEMENT_PERMISSIONS.statements, ...STATEMENT_PERMISSIONS.taxReport]);
  const viewer = accountingViewerOf(session.user);
  const t = await getTranslations({ locale });
  const tr = fallbackTranslator({ has: (key) => t.has(key as never), t: (key, values) => t(key as never, values as never) });
  const can = (required: string | readonly string[]) => hasPermission(session.user.permissions, required);
  const cards: Array<{ href: string; title: StatementTextKey; body: StatementTextKey; icon: typeof Scale; show: boolean }> = [
    { href: "/accounting/statements/profit-and-loss", title: "accounting.statements.pl.title", body: "accounting.statements.cards.profitAndLoss", icon: PieChart, show: can(STATEMENT_PERMISSIONS.statements) },
    { href: "/accounting/statements/balance-sheet", title: "accounting.statements.bs.title", body: "accounting.statements.cards.balanceSheet", icon: Scale, show: can(STATEMENT_PERMISSIONS.statements) },
    { href: "/accounting/statements/cash-flow", title: "accounting.statements.cf.title", body: "accounting.statements.cards.cashFlow", icon: ArrowLeftRight, show: can(STATEMENT_PERMISSIONS.statements) },
    { href: "/accounting/statements/changes-in-equity", title: "accounting.statements.eq.title", body: "accounting.statements.cards.changesInEquity", icon: PiggyBank, show: can(STATEMENT_PERMISSIONS.statements) },
    { href: "/accounting/statements/cash-book", title: "accounting.statements.cashBook.title", body: "accounting.statements.cards.cashBook", icon: Landmark, show: can(STATEMENT_PERMISSIONS.statements) },
    { href: "/accounting/statements/expenses", title: "accounting.statements.expenses.title", body: "accounting.statements.cards.expenses", icon: Receipt, show: can(STATEMENT_PERMISSIONS.statements) },
    { href: "/accounting/statements/tax", title: "accounting.taxReport.title", body: "accounting.statements.cards.taxReport", icon: FileSpreadsheet, show: can(STATEMENT_PERMISSIONS.taxReport) },
    {
      href: "/accounting/reliability",
      title: "accounting.reliability.title",
      body: "accounting.statements.cards.reliability",
      icon: ShieldCheck,
      show: can(STATEMENT_PERMISSIONS.reliability) && seesWholeBusiness(viewer),
    },
  ];
  return (
    <PageShell data-testid="statements-hub">
      <PageHeader title={textOf(tr, "accounting.statements.title")} description={textOf(tr, "accounting.statements.subtitle")} />
      <HubList
        label={textOf(tr, "accounting.statements.title")}
        testIdPrefix="statements-card"
        items={cards
          .filter((card) => card.show)
          .map((card) => ({ id: card.href.split("/").pop() ?? card.href, href: card.href, icon: <card.icon />, title: textOf(tr, card.title), description: textOf(tr, card.body) }))}
      />
    </PageShell>
  );
}
