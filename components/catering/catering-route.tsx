import { CateringPage } from "@/components/catering/catering-page";
import type { CateringPageSession } from "@/lib/catering/catering-page-session";
import { hasPermission } from "@/lib/access/permissions";
import { readBusinessAddon } from "@/lib/business-type/addons";
import type { CateringCan, CateringSection } from "@/lib/catering/catering-api";

/**
 * BT C1 Catering (D-805): what every Catering page proves on the server: the module (`catering`, opt-in: off, the page says
 * so and leads to turning it on) and the member's keys (any catering key reads; Settings → Catering needs catering.manage);
 * then a section shows their branches and what they may do. The feature `catering.events` gates every `/catering` address
 * (PAGE_FEATURES `catering`).
 */
export const CATERING_PAGE_READERS = ["catering.view", "catering.manage", "catering.confirm_override", "catering.payments", "catering.cancel", "catering.close", "catering.production", "catering.logistics", "catering.reports"];

/** What the member may do on a Catering page, once the page has proved a catering key. */
export function cateringCan(session: CateringPageSession): CateringCan {
  const can = (key: string) => hasPermission(session.user.permissions, key);
  return {
    manage: can("catering.manage"),
    cancel: can("catering.cancel"),
    confirmOverride: can("catering.confirm_override"),
    quote: can("quotations.create"),
    payments: can("catering.payments"),
    close: can("catering.close"),
    production: can("catering.production"),
    logistics: can("catering.logistics"),
  };
}

export async function CateringRoute({ session, section }: { session: CateringPageSession; section: CateringSection }) {
  // Posmic D-855: Catering → Settings also carries the Owner's switch that turns catering off (a restaurant's add-on); an old
  // catering shop has no such switch.
  const addon = section === "settings" && session.user.isOwner === true ? await readBusinessAddon("catering") : null;
  return <CateringPage section={section} branches={session.shell.branches ?? []} workingBranchId={session.shell.workingBranchId ?? null} can={cateringCan(session)} addon={addon} />;
}
