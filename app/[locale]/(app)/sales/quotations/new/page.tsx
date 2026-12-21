import { setRequestLocale } from "next-intl/server";
import { QuotationForm } from "@/components/sales/quotations/quotation-form";
import { QuotationsOff } from "@/components/sales/quotations/quotation-page-shell";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { quotationFormPageData } from "@/lib/sales/quotations/quotation-page-data";
import { quotationsOn } from "@/lib/sales/quotations/quotation-switch";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Sales → Quotations → New (`quotations.create`, §4.7); `?customer=<id>` starts it for that customer (their page's Quotations tab). */
export default async function NewQuotationPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "quotations.create");
  if (!(await quotationsOn())) {
    return <QuotationsOff locale={locale} canSwitchOn={hasPermission(session.user.permissions, "settings.quotations")} />;
  }
  const { customer } = await searchParams;
  const data = (await quotationFormPageData(session.user, { customerId: typeof customer === "string" ? customer : undefined }))!;
  return <QuotationForm {...data} />;
}
