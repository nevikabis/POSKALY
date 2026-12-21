import { requirePermission } from "@/lib/access/page-guard";
import { QuotationsSettingsContent } from "./quotations-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Settings → Quotations (docs/QUOTATION_PLAN.md P15): the switch, the days, the terms, the prices a sale takes. */
export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "settings.quotations");
  return <QuotationsSettingsContent />;
}
