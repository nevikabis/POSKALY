import { requirePermission } from "@/lib/access/page-guard";
import { MarketingSettingsContent } from "./marketing-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Settings → Marketing (CRM §4.9): the marketing managers', not a settings key of its own (P21). */
export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "marketing.manage");
  return <MarketingSettingsContent />;
}
