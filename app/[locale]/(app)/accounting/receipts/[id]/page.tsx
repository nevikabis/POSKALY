import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { ReceiptDetail } from "@/components/receivables/receipt-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { NotFoundError } from "@/lib/api/errors";
import { businessDay } from "@/lib/dates/business-time";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { moneyAccountOptions } from "@/lib/accounting/money-accounts";
import { getCustomerReceipt } from "@/lib/receivables/customer-receipts";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/**
 * One customer receipt. A receipt taken at a branch outside the viewer's is a
 * 404. Someone who may pay its advance back (Money review gap 2) also gets
 * the accounts the money can leave and the business's today.
 */
export default async function CustomerReceiptPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, ["sales.receipt", "accounting.view"]);
  const viewer = accountingViewerOf(session.user);
  const receipt = await getCustomerReceipt(id, viewer).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  const [accounts, ctx] = receipt.can.refund
    ? await Promise.all([moneyAccountOptions({ scope: viewer.scope }), accountingContext()])
    : [[], null];
  return (
    <ReceiptDetail
      receipt={receipt}
      canSeeBooks={hasPermission(viewer.permissions, "accounting.view")}
      accounts={accounts}
      today={ctx ? businessDay(new Date(), ctx.timezone) : null}
    />
  );
}
