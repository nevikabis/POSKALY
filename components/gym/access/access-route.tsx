import { notFound } from "next/navigation";
import type { AuthSession } from "@/lib/auth/auth";
import { hasFeature } from "@/lib/business-type";
import { hasPermission } from "@/lib/access/permissions";
import { ACCESS_SECTIONS, type AccessSection } from "@/lib/gym/access-sections";
import { AccessPage } from "./access-page";

/**
 * BT Wave 2 G2 Gym & Club (D-782): a Gate and attendance page on the server (one page per tab, so each link is a page of its
 * own), once the page has proved any gym key (ACCESS_READ_KEYS): what the member may do. The type-only feature `gym.access` gates the
 * pages (PAGE_FEATURES `gym/access`, `gym/access/<section>`); the equipment tab needs asset maintenance on as well.
 */
export async function AccessRoute({ session, section }: { session: AuthSession; section: AccessSection }) {
  const can = (key: string) => hasPermission(session.user.permissions, key);
  if (!(await hasFeature("gym.access"))) notFound();
  const maintenanceOn = await hasFeature("maintenance");
  const sections = ACCESS_SECTIONS.filter((key) => key !== "equipment" || maintenanceOn);
  return (
    <AccessPage
      section={section}
      sections={sections}
      can={{ gate: can("gym.gate") || can("gym.override"), override: can("gym.override"), lockers: can("gym.lockers"), facilities: can("gym.facilities"), money: can("gym.money"), members: can("gym.members") }}
    />
  );
}
