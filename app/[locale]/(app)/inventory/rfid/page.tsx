import { setRequestLocale } from "next-intl/server";
import { requireFeaturePage } from "@/lib/business-type/page";
import { RfidPage } from "@/components/rfid/rfid-page";
import { requireInventorySwitch, requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { workingBranchOf } from "@/lib/access/working-branch";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT T3 Fashion (D-767): Inventory → RFID, tags, counts and the exit gate (Settings → Inventory "RFID"). Reads with inventory.view. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("rfid");
  const session = await requirePermission(locale, "inventory.view");
  await requireInventorySwitch(locale, "rfid");
  const permissions = session.user.permissions;
  return <RfidPage initialBranchId={await workingBranchOf(session.user)} canRegister={hasPermission(permissions, "inventory.adjust")} canCount={hasPermission(permissions, "inventory.count")} />;
}
