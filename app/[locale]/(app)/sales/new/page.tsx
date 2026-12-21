import { setRequestLocale } from "next-intl/server";
import "@/lib/sales/tender-modules";
import { BackofficeSaleForm } from "@/components/sales/backoffice-sale-form";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { couponsSwitchedOn } from "@/lib/marketing/coupon-switch";
import { newSalePageData } from "@/lib/sales/page-data";
import { listTenderKinds } from "@/lib/sales/tenders";

interface PageProps {
  params: Promise<{ locale: string }>;
  /** `?quotation=<id>`: the sale is made from a quotation (docs/QUOTATION_PLAN.md §4.4). */
  searchParams: Promise<{ quotation?: string | string[] }>;
}

/** Sales → New sale: a back-office invoice (`sales.create`), through the same service as the till. */
export default async function NewSalePage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const { quotation } = await searchParams;
  const quotationId = (Array.isArray(quotation) ? quotation[0] : quotation)?.trim().slice(0, 64) || null;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "sales.create");
  const data = await newSalePageData(session.user);
  const permissions = session.user.permissions;
  // CRM §4.10: a coupon's code on the invoice while coupons are switched on.
  const coupons = await couponsSwitchedOn();
  return (
    <BackofficeSaleForm
      // A new quotation (or none) starts the form afresh.
      key={quotationId ?? "new"}
      quotationId={quotationId}
      branches={data.branches}
      tenderKinds={listTenderKinds()}
      enabledTenders={data.enabledTenders}
      currency={data.currency}
      can={{ credit: hasPermission(permissions, "pos.credit_sale"), overridePrice: hasPermission(permissions, "pos.price_override"), deposit: data.allowDeposits }}
      salespersonMode={data.salespersonMode}
      coupons={coupons}
    />
  );
}
