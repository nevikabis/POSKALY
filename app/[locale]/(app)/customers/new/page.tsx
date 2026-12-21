import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { CustomerCreate } from "@/components/customers/customer-create";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Customers → Add customer. */
export default async function NewCustomerPage({ params }: PageProps) {
  const { locale } = await params;
  const session = await requirePermission(locale, "customers.create");
  return <CustomerCreate canManageCredit={hasPermission(session.user.permissions, "customers.manage_credit")} />;
}
