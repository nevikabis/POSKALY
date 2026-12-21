import { setRequestLocale } from "next-intl/server";
import { OpeningStockImport } from "@/components/inventory/opening-stock-import";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Inventory → Opening stock: import what is on the shelves when the business starts. */
export default async function OpeningStockPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.adjust");
  return <OpeningStockImport canViewCost={hasPermission(session.user.permissions, "products.view_cost")} />;
}
