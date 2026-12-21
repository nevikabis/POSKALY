import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { CustomerListContent } from "@/components/customers/customer-list-content";
import { customerDuesReadable } from "@/lib/customers/customer-actor";
import { normalizeLoyaltySettings } from "@/lib/settings/sections/loyalty";
import { getSettingsLean } from "@/lib/settings/settings-store";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ groupId?: string | string[]; segmentId?: string | string[] }>;
}

/**
 * Customers: who the business sells to, what they owe and the credit they
 * hold. `?groupId=` opens the list filtered by that group (a group's "View
 * customers" link), `?segmentId=` by a saved segment (CRM §4.7).
 */
export default async function CustomersPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const { groupId, segmentId } = await searchParams;
  const initialGroupId = typeof groupId === "string" && /^[0-9a-f]{24}$/i.test(groupId) ? groupId : null;
  const initialSegmentId = typeof segmentId === "string" && /^[0-9a-f]{24}$/i.test(segmentId) ? segmentId : null;
  const session = await requirePermission(locale, "customers.view");
  const permissions = session.user.permissions;
  // CRM §4.3: the tiers the list filters by, none while loyalty is off (P7).
  const loyalty = normalizeLoyaltySettings((await getSettingsLean()).loyalty);
  return (
    <CustomerListContent
      canCreate={hasPermission(permissions, "customers.create")}
      canEdit={hasPermission(permissions, "customers.edit")}
      canDelete={hasPermission(permissions, "customers.delete")}
      canImport={hasPermission(permissions, "customers.import")}
      canManageCredit={hasPermission(permissions, "customers.manage_credit")}
      canReadDues={customerDuesReadable(permissions)}
      canReadSales={hasPermission(permissions, "sales.view")}
      tierNames={loyalty.enabled ? loyalty.tiers.map((tier) => tier.name) : []}
      initialGroupId={initialGroupId}
      canFilterBySegment={hasPermission(permissions, "marketing.view")}
      initialSegmentId={initialSegmentId}
      canSendMessages={hasPermission(permissions, "marketing.send")}
    />
  );
}
