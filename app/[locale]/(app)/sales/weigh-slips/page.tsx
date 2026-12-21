import { setRequestLocale } from "next-intl/server";
import { WeighSlipsPage } from "@/components/hardware/weigh-slips-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/** BT Lane H Hardware (D-776): Sales → Weigh slips (D-768's weighed lines, shown while Settings → POS "Weighing tare" is on). Reads with sales.view. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("weights");
  const session = await requirePermission(locale, "sales.view");
  return <WeighSlipsPage canIssue={hasPermission(session.user.permissions, "pos.access") || hasPermission(session.user.permissions, "sales.create")} />;
}
