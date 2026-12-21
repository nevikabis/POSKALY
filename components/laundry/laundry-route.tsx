import { notFound } from "next/navigation";
import { LaundryPage } from "@/components/laundry/laundry-page";
import { requirePermission } from "@/lib/access/page-guard";
import type { AuthSession } from "@/lib/auth/auth";
import { hasFeature } from "@/lib/business-type";
import { hasPermission, type PermissionRequirement } from "@/lib/access/permissions";
import type { LaundrySection } from "@/lib/laundry/laundry-sections";

/**
 * What every Laundry page proves on the server, as lib/hotel/hotel-page-session.ts does for Hotel's: a laundry's alone
 * (`laundry.garments`, else 404), then the page's keys.
 */
export async function laundryPageSession(locale: string, permission: PermissionRequirement): Promise<AuthSession> {
  if (!(await hasFeature("laundry.garments"))) notFound();
  return requirePermission(locale, permission);
}

/**
 * BT L Laundry (D-780): a Laundry page on the server (one page per tab, `/laundry/<section>`, so each menu link is a page of
 * its own, as Hotel's), once the page has proved `jobs.view` (laundryPageSession): what the member may do. The type-only
 * features gate the pages (PAGE_FEATURES `laundry`, `laundry/batches`); a tab whose feature is off is not drawn.
 */
export async function LaundryRoute({ session, section }: { session: AuthSession; section: LaundrySection }) {
  const can = (key: string) => hasPermission(session.user.permissions, key);
  return (
    <LaundryPage
      section={section}
      features={{ batches: await hasFeature("laundry.batches") }}
      can={{
        update: can("jobs.update"),
        handOver: can("jobs.complete"),
        manage: can("jobs.manage"),
        qc: can("laundry.qc"),
        claims: can("laundry.claims"),
        payout: can("accounting.expenses"),
        editCustomers: can("customers.edit"),
        rider: can("laundry.rider"),
        createJobs: can("jobs.create"),
        maintenance: can("inventory.maintenance"),
        cashInOut: can("pos.cash_in_out"),
      }}
    />
  );
}
