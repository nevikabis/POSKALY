import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { CustomerGroupsContent } from "@/components/customers/customer-groups-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Customers → Groups. */
export default async function CustomerGroupsPage({ params }: PageProps) {
  const { locale } = await params;
  const session = await requirePermission(locale, "customers.view");
  const permissions = session.user.permissions;
  return (
    <CustomerGroupsContent
      canEdit={hasPermission(permissions, "customers.edit")}
      canDelete={hasPermission(permissions, "customers.delete")}
      canManageCredit={hasPermission(permissions, "customers.manage_credit")}
    />
  );
}
