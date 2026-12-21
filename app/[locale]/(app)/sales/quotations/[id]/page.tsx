import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { QuotationDetail } from "@/components/sales/quotations/quotation-detail";
import { QuotationsOff } from "@/components/sales/quotations/quotation-page-shell";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { hasFeature } from "@/lib/business-type";
import { quotationDetailPageData, quotationRecordOf } from "@/lib/sales/quotations/quotation-page-data";
import { quotationsOn } from "@/lib/sales/quotations/quotation-switch";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One quotation (`quotations.view`, §4.7). A quotation at a branch outside the viewer's is a 404. */
export default async function QuotationPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "quotations.view");
  if (!(await quotationsOn())) {
    return <QuotationsOff locale={locale} canSwitchOn={hasPermission(session.user.permissions, "settings.quotations")} />;
  }
  const data = await quotationDetailPageData(session.user, id);
  if (!data) notFound();
  return (
    <QuotationDetail
      quotation={data.quotation}
      record={quotationRecordOf(data.quotation)}
      kit={data.kit}
      emailConfigured={data.emailConfigured}
      sold={data.sold}
      cateringEvent={data.cateringEvent}
      can={{ ...data.can, salesOrder: hasPermission(session.user.permissions, "sales_orders.manage") && (await hasFeature("orders")) }}
    />
  );
}
