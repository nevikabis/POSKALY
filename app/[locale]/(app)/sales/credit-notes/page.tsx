import { setRequestLocale } from "next-intl/server";
import { CreditNotesPage } from "@/components/wholesale/credit/notes-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/**
 * BT W2 Wholesale (D-764): Sales → Credit and debit notes, for customers (customers.manage_credit) and suppliers
 * (purchasing.bill). Opens for whoever sees customers or purchases.
 */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("notes");
  const session = await requirePermission(locale, ["customers.view", "purchasing.view"]);
  const permissions = session.user.permissions;
  return <CreditNotesPage viewCustomer={hasPermission(permissions, "customers.view")} viewSupplier={hasPermission(permissions, "purchasing.view")} canCustomer={hasPermission(permissions, "customers.manage_credit")} canSupplier={hasPermission(permissions, "purchasing.bill")} />;
}
