import { setRequestLocale } from "next-intl/server";
import { MoqPage } from "@/components/wholesale/network/moq-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/**
 * BT W1 Wholesale (D-763): Sales → Minimum orders (Settings → Inventory "Customer minimum order", the shared `moq`): the
 * rules, an override with a reason (`sales.moq_override`) and the offline sales flagged under the minimum. Reads with
 * sales.view.
 */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("moq");
  const session = await requirePermission(locale, "sales.view");
  const permissions = session.user.permissions;
  return <MoqPage canEdit={hasPermission(permissions, "products.edit")} canOverride={hasPermission(permissions, "sales.moq_override")} canReview={hasPermission(permissions, "sales.edit")} />;
}
