import { setRequestLocale } from "next-intl/server";
import { ModelsPage } from "@/components/electronics/models-page";
import { requireInventorySwitch, requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/** BT T2 Electronics (D-770): Products → Models, models with their release days and accessories (Settings → Inventory "Models"). Reads with products.view. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "products.view");
  await requireInventorySwitch(locale, "model");
  return <ModelsPage canEdit={hasPermission(session.user.permissions, "products.edit")} />;
}
