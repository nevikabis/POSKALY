import { setRequestLocale } from "next-intl/server";
import { ExchangeCreditsTable } from "@/components/sales/exchange-credits-table";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { listUnspentExchangeCredits, openDrawersAt } from "@/lib/sales/exchange-credit";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Sales → Returns → Exchange credit not spent (`sales.view`; settling it takes
 * `customers.manage_credit` for store credit, `pos.return` for cash). Q1.
 */
export default async function ExchangeCreditsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "sales.view");
  const scope = scopeOf(session.user);
  const canPayCash = hasPermission(session.user.permissions, "pos.return");
  const [rows, { timezone }] = await Promise.all([listUnspentExchangeCredits(scope), accountingContext()]);
  const drawers = canPayCash ? await openDrawersAt([...new Set(rows.map((row) => row.locationId))], scope) : [];
  return (
    <ExchangeCreditsTable
      rows={rows}
      drawers={drawers}
      canStoreCredit={hasPermission(session.user.permissions, "customers.manage_credit")}
      canPayCash={canPayCash}
      timeZone={timezone}
    />
  );
}
