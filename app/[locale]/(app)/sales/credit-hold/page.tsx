import { setRequestLocale } from "next-intl/server";
import { CreditHoldPage } from "@/components/wholesale/credit/credit-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/**
 * BT W2 Wholesale (D-764): Sales → Credit hold: the hold's policy (days overdue), the credit blacklist and the holds lifted.
 * Reads with customers.view; settings.pos sets the policy, customers.manage_credit keeps the blacklist.
 */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("credit");
  const session = await requirePermission(locale, "customers.view");
  const permissions = session.user.permissions;
  return <CreditHoldPage canSetPolicy={hasPermission(permissions, "settings.pos")} canManage={hasPermission(permissions, "customers.manage_credit")} />;
}
