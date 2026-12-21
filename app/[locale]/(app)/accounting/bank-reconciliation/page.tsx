import { notFound } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { BankReconciliationView } from "@/components/accounting/bank-reconciliation";
import { Card, CardContent } from "@/components/ui/card";
import { requirePermission } from "@/lib/access/page-guard";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { accountingViewerOf, seesWholeBusiness } from "@/lib/accounting/accounting-actor";
import { reconcilableAccounts, reconciliationWorkspace } from "@/lib/accounting/bank-reconciliation";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/**
 * Accounting → Bank reconciliation: the first bank account, or the one in
 * `?account=`. A bank account is every branch's, so only someone who sees
 * the whole business reconciles it.
 */
export default async function BankReconciliationPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "accounting.view");
  const viewer = accountingViewerOf(session.user);
  if (!seesWholeBusiness(viewer)) {
    const t = await getTranslations({ locale });
    const text = t.has("accounting.reconciliation.wholeBusinessOnly")
      ? t("accounting.reconciliation.wholeBusinessOnly")
      : "A bank account belongs to every branch: reconciling it is for someone who sees the whole business.";
    return (
      <Card>
        <CardContent className="py-10 text-center text-small text-ink-3">{text}</CardContent>
      </Card>
    );
  }
  const accounts = await reconcilableAccounts();
  const wanted = one((await searchParams).account);
  const accountId = /^[0-9a-f]{24}$/i.test(wanted) ? wanted : (accounts[0]?.id ?? "");
  const workspace = accountId
    ? await reconciliationWorkspace(accountId, viewer).catch((error: unknown) => {
        if (error instanceof NotFoundError || error instanceof ValidationError) notFound();
        throw error;
      })
    : null;
  return <BankReconciliationView accounts={accounts} workspace={workspace} />;
}
