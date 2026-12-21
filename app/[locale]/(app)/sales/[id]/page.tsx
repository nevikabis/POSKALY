import { notFound } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { ScrollText } from "@/components/icons/i/scroll-text";
import Link from "@/components/language/link";
import { SaleDetail } from "@/components/sales/sale-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { customerBadgesOf } from "@/lib/customers/customers";
import { saleFeedback } from "@/lib/customers/feedback";
import { salePageData } from "@/lib/sales/page-data";
import { saleQuotationLink } from "@/lib/sales/quotations/quotation-page-data";
import { hasFeature } from "@/lib/business-type";
import { SaleWarrantyCardsCard } from "@/components/electronics/sale-warranty-cards-card";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/**
 * One sale. A sale in a branch the viewer is not scoped to is a 404. With a
 * Sale invoice default, its print kit (the template, its words, this sale's
 * branch identity and customer lines) comes along for Print invoice (D-P06).
 * A sale made from a quotation says which, linked when the viewer may open it
 * (docs/QUOTATION_PLAN.md §4.7).
 */
export default async function SalePage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "sales.view");
  const canVoid = hasPermission(session.user.permissions, "sales.edit");
  // Where a void's cash would come from: only for a sale the viewer may still void.
  const [data, quotation, t] = await Promise.all([salePageData(session.user, id, { canVoid }), saleQuotationLink(session.user, id), getTranslations({ locale })]);
  if (!data) notFound();
  // The customer's tier and group as of now, beside their name (CRM P6).
  const [customerBadges, feedback] = await Promise.all([
    data.sale.customerId ? customerBadgesOf(data.sale.customerId) : null,
    data.sale.customerId ? saleFeedback(String(data.sale.id)) : null,
  ]);
  const detail = (
    <SaleDetail
      sale={data.sale}
      can={{
        void: canVoid,
        chargeCores: hasPermission(session.user.permissions, ["pos.access", "sales.create"]),
        readCoreRules: hasPermission(session.user.permissions, ["pos.access", "products.view"]),
        returnAtTill: hasPermission(session.user.permissions, ["pos.access", "pos.return"], "all"),
      }}
      voidCash={data.voidCash}
      invoicePrint={data.invoicePrint}
      timeZone={data.timezone}
      customerBadges={customerBadges}
      feedback={feedback}
    />
  );
  // BT port wave 4 (posmic BT E, D-775): the sale's warranty cards and their reprint (nothing while the sale has none).
  const withCards = (await hasFeature("warranty")) ? (
    <>
      {detail}
      <div className="mt-6">
        <SaleWarrantyCardsCard saleId={String(data.sale.id)} />
      </div>
    </>
  ) : (
    detail
  );
  if (!quotation) return withCards;
  return (
    <div className="space-y-3">
      <p className="inline-flex items-center gap-1.5 rounded-full border bg-muted/40 px-3 py-1 text-xs text-muted-foreground print:hidden" data-testid="sale-from-quotation">
        <ScrollText className="h-3.5 w-3.5" aria-hidden />
        {t.rich("quotations.screens.sale.fromQuotation", {
          number: quotation.number,
          link: (chunks) =>
            quotation.canOpen ? (
              <Link href={`/sales/quotations/${quotation.id}`} className="font-mono font-medium text-foreground underline-offset-4 hover:underline">
                {chunks}
              </Link>
            ) : (
              <span className="font-mono font-medium text-foreground">{chunks}</span>
            ),
        })}
      </p>
      {withCards}
    </div>
  );
}
