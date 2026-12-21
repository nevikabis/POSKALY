import { setRequestLocale } from "next-intl/server";
import { requireFeaturePage } from "@/lib/business-type/page";
import { DistributePage } from "@/components/fashion/distribute-page";
import { requirePermission } from "@/lib/access/page-guard";
import { workingBranchOf } from "@/lib/access/working-branch";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT T2 Fashion (D-766): Inventory → Distribute by size, a style sent out to the branches by ratio (a fashion shop's alone). Needs inventory.transfer. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("fashion.sizing");
  const session = await requirePermission(locale, "inventory.transfer");
  return <DistributePage initialBranchId={await workingBranchOf(session.user)} />;
}
