import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { hasPermission } from "@/lib/access/permissions";
import { CompanyContactsPage } from "@/components/b2b/company-contacts-page";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/**
 * CG3 W3-T10 (COM-B1): a company account's contacts and portal users on a page of their own (`/customers/{id}/contacts`),
 * for a link from the sales order form's company contact select and from the portal invitation. The customer's page has the
 * same two as tabs. Reading needs `customers.view`; the page's controls follow `customers.edit` and `b2b.manage`.
 */
export default async function CompanyContactsRoute({ params }: PageProps) {
  const { locale, id } = await params;
  await requireFeaturePage("b2b");
  const session = await requirePermission(locale, "customers.view");
  const permissions = session.user.permissions;
  return <CompanyContactsPage customerId={id} canEdit={hasPermission(permissions, "customers.edit")} canManage={hasPermission(permissions, "b2b.manage")} />;
}
