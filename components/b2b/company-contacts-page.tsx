"use client";

import { ArrowLeft } from "@/components/icons/i/arrow-left";
import Link from "@/components/language/link";
import { PageHeader } from "@/components/common/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrency } from "@/providers/currency-provider";
import type { CompanyProfile } from "./b2b-api";
import { useB2bText } from "./b2b-text";
import { CompanyProfileCard } from "./company-profile-card";
import { ContactsTab } from "./contacts-tab";
import { PortalUsersTab } from "./portal-users-tab";
import { useB2bLoad } from "./use-b2b-load";

/** CG3 W3-T10 (COM-B1, COM-B2): the company's profile card, contacts and portal users, one under the other. */
export function CompanyContactsPage({ customerId, canEdit, canManage }: { customerId: string; canEdit: boolean; canManage: boolean }) {
  const bt = useB2bText();
  const { currency } = useCurrency();
  const profile = useB2bLoad<CompanyProfile>(`/api/v1/b2b/companies/${customerId}`);
  const name = profile.status === "ready" ? profile.data.name : "";
  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8" data-testid="b2b-company-page">
      <Link href={`/customers/${customerId}`} className="inline-flex items-center gap-1.5 text-small text-ink-2 hover:text-ink">
        <ArrowLeft aria-hidden className="size-4" />
        {bt("page.back", "Back to the customer")}
      </Link>
      <PageHeader title={name || bt("page.title", "Company account")} description={bt("page.subtitle", "The people you deal with, and who can order online.")} />
      {profile.status === "loading" ? <Skeleton className="h-64 w-full rounded-card" /> : null}
      {profile.status === "ready" ? (
        <>
          <CompanyProfileCard customerId={customerId} currency={currency.code} canEdit={canEdit} onType={profile.reload} />
          {profile.data.accountType === "company" ? (
            <>
              <ContactsTab customerId={customerId} companyName={profile.data.name} canEdit={canEdit} />
              <PortalUsersTab customerId={customerId} companyName={profile.data.name} currency={currency.code} canManage={canManage} />
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
