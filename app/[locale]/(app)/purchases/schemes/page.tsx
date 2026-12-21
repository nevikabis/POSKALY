import { setRequestLocale } from "next-intl/server";
import { SupplierSchemesPage } from "@/components/wholesale/schemes/supplier-schemes-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/**
 * BT W3 Wholesale (D-765): Purchases → Supplier schemes (a wholesaler's alone: PAGE_FEATURES `wholesale.schemes`): the
 * schemes, their claims and settlements, the report. Reads with purchasing.view; makes schemes with purchasing.approve,
 * claims and records recoveries with purchasing.pay.
 */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("wholesale.schemes");
  const session = await requirePermission(locale, "purchasing.view");
  const permissions = session.user.permissions;
  return <SupplierSchemesPage canManage={hasPermission(permissions, "purchasing.approve")} canClaim={hasPermission(permissions, "purchasing.pay")} />;
}
