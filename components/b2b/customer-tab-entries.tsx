"use client";

import { Skeleton } from "@/components/ui/skeleton";
import { useCurrency } from "@/providers/currency-provider";
import { hasPermission } from "@/lib/access/permissions";
import type { CustomerTabContext } from "@/components/customers/customer-tabs";
import type { CompanyProfile } from "./b2b-api";
import { CompanyOrdersTab } from "./company-orders-tab";
import { CompanyProfileCard } from "./company-profile-card";
import { ContactsTab } from "./contacts-tab";
import { PortalUsersTab } from "./portal-users-tab";
import { useB2bLoad } from "./use-b2b-load";

/**
 * CG3 W3-T10 (COM-B1, COM-B2): the entries `customer-tabs.tsx` lists: Contacts (the company's stat strip and "Credit and
 * ordering" card above its people), Portal users, and Orders. A person's account shows the offer to make it a company
 * account instead; the keys are the customers page's `customers.view`, with `customers.edit` to change, `b2b.manage`
 * for portal users and `sales_orders.view` for the orders (the server checks each).
 */

function useCompany(customerId: string) {
  const { currency } = useCurrency();
  const profile = useB2bLoad<CompanyProfile>(`/api/v1/b2b/companies/${customerId}`);
  return { currency, profile };
}

export function CompanyContactsTab({ customer, permissions }: CustomerTabContext) {
  const { currency, profile } = useCompany(customer.id);
  const canEdit = hasPermission(permissions, "customers.edit");
  if (profile.status === "loading") return <Skeleton className="h-64 w-full rounded-card" />;
  const isCompany = profile.status === "ready" && profile.data.accountType === "company";
  return (
    <div className="flex flex-col gap-6">
      <CompanyProfileCard customerId={customer.id} currency={currency.code} canEdit={canEdit} onType={profile.reload} />
      {isCompany ? <ContactsTab customerId={customer.id} companyName={customer.name} canEdit={canEdit} /> : null}
    </div>
  );
}

export function CompanyPortalUsersTab({ customer, permissions }: CustomerTabContext) {
  const { currency, profile } = useCompany(customer.id);
  if (profile.status === "loading") return <Skeleton className="h-64 w-full rounded-card" />;
  if (profile.status !== "ready" || profile.data.accountType !== "company") {
    return <CompanyProfileCard customerId={customer.id} currency={currency.code} canEdit={hasPermission(permissions, "customers.edit")} onType={profile.reload} />;
  }
  return <PortalUsersTab customerId={customer.id} companyName={customer.name} currency={currency.code} canManage={hasPermission(permissions, "b2b.manage")} />;
}

export function CompanyOrdersTabEntry({ customer, permissions }: CustomerTabContext) {
  const { currency, profile } = useCompany(customer.id);
  if (profile.status === "loading") return <Skeleton className="h-64 w-full rounded-card" />;
  if (profile.status !== "ready" || profile.data.accountType !== "company") {
    return <CompanyProfileCard customerId={customer.id} currency={currency.code} canEdit={hasPermission(permissions, "customers.edit")} onType={profile.reload} />;
  }
  return <CompanyOrdersTab customerId={customer.id} canQuote={hasPermission(permissions, "quotations.create")} />;
}
