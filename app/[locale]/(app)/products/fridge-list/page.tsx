import { setRequestLocale } from "next-intl/server";
import { requireFeaturePage } from "@/lib/business-type/page";
import { FridgeListPage } from "@/components/pharmacy/fridge-list-page";
import { requirePermission } from "@/lib/access/page-guard";
import { workingBranchOf } from "@/lib/access/working-branch";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT T3 Pharmacy (D-759): Products → Fridge list, what must be kept cold at a branch (a pharmacy's alone: PAGE_FEATURES). Needs products.view or inventory.view. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("pharmacy.medicines");
  const session = await requirePermission(locale, ["products.view", "inventory.view"]);
  return <FridgeListPage initialBranchId={await workingBranchOf(session.user)} />;
}
