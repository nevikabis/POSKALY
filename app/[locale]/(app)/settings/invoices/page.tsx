import { requirePermission } from "@/lib/access/page-guard";
import { resolveTemplateLocale } from "@/lib/invoice-templates/locale";
import { businessPresetOptions } from "@/lib/invoice-templates/receipt-table-row";
import { printWords } from "@/lib/invoice-templates/words-server";
import { InvoiceTemplatesContent } from "./invoices-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Settings → Invoice templates (docs/INVOICE_TEMPLATE_BUILDER.md D-P08):
 * the receipt and sale invoice designs. `settings.receipt` (D-P04). The words
 * of the admin's language come with the page, so the presets' pictures need
 * no request, and so does what the presets are built for (a restaurant's
 * receipts carry the table's row).
 */
export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "settings.receipt");
  return <InvoiceTemplatesContent words={printWords(resolveTemplateLocale(locale))} presetOptions={await businessPresetOptions()} />;
}
