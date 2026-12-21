import { setRequestLocale } from "next-intl/server";
import { ReceiptForm } from "@/components/receivables/receipt-form";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { businessDay } from "@/lib/dates/business-time";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { newReceiptPageData } from "@/lib/accounting/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Accounting → Customer receipts → New; from a customer's statement (`?customerId=`) it starts with that customer. */
export default async function NewCustomerReceiptPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "sales.receipt");
  const viewer = accountingViewerOf(session.user);
  const query = await searchParams;
  const customerId = typeof query.customerId === "string" && /^[0-9a-f]{24}$/i.test(query.customerId) ? query.customerId : null;
  const { timezone, currency, locations, accounts, defaultCustomer } = await newReceiptPageData(viewer, customerId);
  return (
    <ReceiptForm
      locations={locations}
      accounts={accounts}
      today={businessDay(new Date(), timezone)}
      timezone={timezone}
      currency={currency}
      canWriteOff={hasPermission(viewer.permissions, "accounting.write_off")}
      defaultCustomer={defaultCustomer}
    />
  );
}
