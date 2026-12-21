import { setRequestLocale } from "next-intl/server";
import { CashBankOverview } from "@/components/banking/cash-bank-overview";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { cashBankOverview } from "@/lib/banking/cash-bank";
import { listFundTransfers } from "@/lib/banking/fund-transfers";
import { listOpeningBalances } from "@/lib/banking/opening-balances";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Accounting → Cash and bank: the money accounts and their balances, transfers between them, opening balances. */
export default async function CashBankPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, ["accounting.view", "accounting.transfers"]);
  const viewer = accountingViewerOf(session.user);
  const [overview, transfers, openings] = await Promise.all([
    cashBankOverview(viewer),
    listFundTransfers({ page: 1, limit: 20 }, viewer),
    listOpeningBalances(viewer),
  ]);
  return (
    <CashBankOverview
      overview={overview}
      transfers={transfers}
      openings={openings}
      canViewLedger={hasPermission(session.user.permissions, "accounting.view")}
    />
  );
}
