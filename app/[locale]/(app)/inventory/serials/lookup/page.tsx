import { setRequestLocale } from "next-intl/server";
import { SerialLookupPage } from "@/components/electronics/serial-lookup-page";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { requireInventorySwitch, requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * BT port wave 4 (posmic BT T1/T3 Electronics, D-769, D-771): a unit's trace by its serial or IMEI, its warranty and card, and
 * for an electronics shop its activation and used grade. Posify's own Inventory → Serial numbers stays as it is.
 */
export default async function SerialLookupRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("electronics.devices");
  const session = await requirePermission(locale, "inventory.view");
  await requireInventorySwitch(locale, "serial");
  const can = (key: string) => hasPermission(session.user.permissions, key);
  return (
    <SerialLookupPage
      canPrintCards={can("inventory.view")}
      devices
      canRecordActivation={can("inventory.warranty") || can("inventory.adjust") || can("products.edit")}
      canGrade={can("inventory.adjust") || can("products.edit")}
    />
  );
}
