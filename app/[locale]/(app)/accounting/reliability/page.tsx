import { getTranslations, setRequestLocale } from "next-intl/server";
import { ReliabilityView } from "@/components/accounting/statements/reliability-view";
import { Card, CardContent } from "@/components/ui/card";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { accountingViewerOf, seesWholeBusiness } from "@/lib/accounting/accounting-actor";
import { reliabilityReport } from "@/lib/accounting/reliability";
import { fallbackTranslator, textOf } from "@/lib/accounting/statements/statement-text";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Accounting → Books check. Opens on the quick checks (trial balance,
 * waiting postings, closed months, control accounts, impossible balances);
 * the documents check runs on the button, since it reads every document.
 */
export default async function ReliabilityPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, STATEMENT_PERMISSIONS.reliability);
  const viewer = accountingViewerOf(session.user);
  if (!seesWholeBusiness(viewer)) {
    const t = await getTranslations({ locale });
    const tr = fallbackTranslator({ has: (key) => t.has(key as never), t: (key, values) => t(key as never, values as never) });
    return (
      <Card>
        <CardContent className="py-10 text-center text-small text-ink-3">{textOf(tr, "accounting.reliability.wholeBusinessOnly")}</CardContent>
      </Card>
    );
  }
  const report = await reliabilityReport({ documents: false });
  return (
    <ReliabilityView
      initial={report}
      canRepair={hasPermission(session.user.permissions, STATEMENT_PERMISSIONS.reliabilityRepair)}
      // Where the jobs' schedule is explained (Settings → Maintenance).
      canSeeJobs={hasPermission(session.user.permissions, "settings.maintenance")}
    />
  );
}
