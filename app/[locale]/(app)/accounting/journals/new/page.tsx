import { setRequestLocale } from "next-intl/server";
import { ManualJournalForm } from "@/components/accounting/manual-journal-form";
import { requirePermission } from "@/lib/access/page-guard";
import { businessDay } from "@/lib/dates/business-time";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { activeAccounts } from "@/lib/accounting/chart";
import { getClosedThrough } from "@/lib/accounting/journal";
import { SUB_LEDGER_KEYS } from "@/lib/accounting/manual-journal";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Accounting → Journals → New: a journal typed by hand. */
export default async function NewJournalPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "accounting.journal");
  const viewer = accountingViewerOf(session.user);
  const [{ timezone }, accounts, locations, closedThrough] = await Promise.all([
    accountingContext(),
    activeAccounts(),
    visibleBranches(viewer.scope),
    getClosedThrough({ fresh: true }),
  ]);
  return (
    <ManualJournalForm
      // The accounts kept by their documents take no hand entry (the server refuses them too).
      accounts={accounts.filter((account) => !account.systemKey || !SUB_LEDGER_KEYS.has(account.systemKey))}
      locations={locations}
      today={businessDay(new Date(), timezone)}
      closedThrough={closedThrough ? businessDay(closedThrough, timezone) : null}
      branchRequired={viewer.scope.locationIds !== null}
    />
  );
}
