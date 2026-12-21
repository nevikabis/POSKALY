import { setRequestLocale } from "next-intl/server";
import { TradeTypesPage } from "@/components/hardware/trade-types-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string }>;
}

export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("tradetype");
  const session = await requirePermission(locale, "sales.view");
  const permissions = session.user.permissions;
  return <TradeTypesPage canSetPolicy={hasPermission(permissions, "settings.pos")} canApply={hasPermission(permissions, "customers.edit")} />;
}
