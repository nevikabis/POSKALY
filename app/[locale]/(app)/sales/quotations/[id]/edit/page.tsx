import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { QuotationForm } from "@/components/sales/quotations/quotation-form";
import { QuotationsOff } from "@/components/sales/quotations/quotation-page-shell";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { quotationFormPageData } from "@/lib/sales/quotations/quotation-page-data";
import { quotationsOn } from "@/lib/sales/quotations/quotation-switch";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/**
 * Edit a quotation (`quotations.create`, §4.7, P9): a draft in place; a sent
 * or accepted one goes back to draft with its revision raised. A quotation
 * that can no longer be edited, or at a branch outside the viewer's, is a 404.
 */
export default async function EditQuotationPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "quotations.create");
  if (!(await quotationsOn())) {
    return <QuotationsOff locale={locale} canSwitchOn={hasPermission(session.user.permissions, "settings.quotations")} />;
  }
  const data = await quotationFormPageData(session.user, { id });
  if (!data?.editing) notFound();
  return <QuotationForm {...data} />;
}
