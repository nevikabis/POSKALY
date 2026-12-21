import { setRequestLocale } from "next-intl/server";
import { requireFeaturePage } from "@/lib/business-type/page";
import { CollectionsPage } from "@/components/collections/collections-page";
import { requireInventorySwitch, requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT T3 Fashion (D-767): Products → Collections, seasons and collections (Settings → Inventory "Collections"). Reads with products.view. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("collection");
  const session = await requirePermission(locale, "products.view");
  await requireInventorySwitch(locale, "collection");
  const permissions = session.user.permissions;
  return <CollectionsPage canEdit={hasPermission(permissions, "products.edit")} canOffer={hasPermission(permissions, "marketing.promotions")} />;
}
