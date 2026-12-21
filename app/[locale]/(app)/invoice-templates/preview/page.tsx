import { notFound } from "next/navigation";
import { TemplatePreviewScreen } from "@/components/invoice-templates/preview";
import { requirePermission } from "@/lib/access/page-guard";
import { previewPageSource } from "@/lib/invoice-templates/editor-pages";

/**
 * Template preview (docs/INVOICE_TEMPLATE_BUILDER.md D-P08, P2): `?id=` a
 * saved template, or `?preset=&lang=` a built-in preset; `?items=` the sample
 * sale's length; `?sale=` a real sale by number or id (read with the viewer's
 * own sales access). `settings.receipt`; read-only.
 */
interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function InvoiceTemplatePreviewPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "settings.receipt");
  const preview = await previewPageSource({ locale, search: await searchParams });
  if (!preview) notFound();
  return <TemplatePreviewScreen source={preview.source} items={preview.items} sale={preview.sale} words={preview.words} presetOptions={preview.presetOptions} />;
}
