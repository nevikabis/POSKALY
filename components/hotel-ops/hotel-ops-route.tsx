import type { HotelPageSession } from "@/lib/hotel/hotel-page-session";
import { hasPermission } from "@/lib/access/permissions";
import { HotelOpsPage } from "./hotel-ops-page";
import type { OpsSection } from "./ops-view";

/** The keys that open each page (the server answers with the same keys). */
export const HOTEL_OPS_PAGE_KEYS: Readonly<Record<OpsSection, string[]>> = {
  housekeeping: ["hotel.housekeeping", "hotel.view", "hotel.reserve", "hotel.setup"],
  "lost-found": ["hotel.lost_found", "hotel.view", "hotel.reserve", "hotel.setup"],
  "out-of-order": ["hotel.view", "hotel.reserve", "hotel.setup"],
  reports: ["hotel.reports"],
};

/**
 * BT Wave 2 Lane H3 (D-785): a hotel operations page on the server, once the page has proved its keys (HOTEL_OPS_PAGE_KEYS):
 * their branches and what they may do. The type-only feature `hotel.pms` gates every `/hotel` address (PAGE_FEATURES `hotel`).
 */
export function HotelOpsRoute({ session, section }: { session: HotelPageSession; section: OpsSection }) {
  const can = (key: string) => hasPermission(session.user.permissions, key);
  return (
    <HotelOpsPage
      section={section}
      branches={session.shell.branches ?? []}
      workingBranchId={session.shell.workingBranchId ?? null}
      userId={session.user.id}
      can={{ housekeeping: can("hotel.housekeeping"), lostFound: can("hotel.lost_found"), reports: can("hotel.reports"), setup: can("hotel.setup"), supervise: can("hotel.housekeeping_supervise"), maintenance: can("inventory.maintenance") }}
    />
  );
}
