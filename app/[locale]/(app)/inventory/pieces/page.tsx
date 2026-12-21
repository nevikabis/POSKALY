import { setRequestLocale } from "next-intl/server";
import { PiecesPage } from "@/components/hardware/pieces-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/** BT Lane H Hardware (D-776): Inventory → Pieces and cuts (a hardware shop's alone: PAGE_FEATURES). Reads with inventory.view. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("hardware.cut_pieces");
  const session = await requirePermission(locale, "inventory.view");
  return <PiecesPage canAdjust={hasPermission(session.user.permissions, "inventory.adjust")} />;
}
