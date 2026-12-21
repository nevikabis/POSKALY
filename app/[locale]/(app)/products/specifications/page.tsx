import { setRequestLocale } from "next-intl/server";
import { requireFeaturePage } from "@/lib/business-type/page";
import { SpecFinderPage } from "@/components/electronics/spec-finder-page";
import { requireInventorySwitch, requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { workingBranchOf } from "@/lib/access/working-branch";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * BT T2 Electronics (D-770): Products → Find and compare, products found by their specification and compared side by side,
 * with the stock at the working branch (Settings → Inventory "Specifications"). Reads with products.view; the Fields tab
 * with products.edit.
 */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("spec");
  const session = await requirePermission(locale, "products.view");
  await requireInventorySwitch(locale, "spec");
  return <SpecFinderPage canEdit={hasPermission(session.user.permissions, "products.edit")} locationId={await workingBranchOf(session.user)} />;
}
