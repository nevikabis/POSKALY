"use client";

import { useTranslations } from "next-intl";
import { RouteTabs } from "@/components/common/route-tabs";
import { SectionPage } from "@/components/common/section-page";
import { usePathname } from "@/hooks/use-locale-navigation";
import { accessPath, type AccessCan, type AccessSection } from "@/lib/gym/access-sections";
import { DeskSection } from "./desk-section";
import { EntriesSection } from "./entries-section";
import { EquipmentSection } from "./equipment-section";
import { FacilitiesSection } from "./facilities-section";
import { LockersSection } from "./lockers-section";
import { ReportsSection } from "./reports-section";
import { SetupSection } from "./setup-section";

/** BT Wave 2 G2 Gym & Club (D-782): Customers → Gate and attendance: a tab per area, each a page and a section file of its own. */
export function AccessPage({ section, sections, can }: { section: AccessSection; sections: readonly AccessSection[]; can: AccessCan }) {
  const t = useTranslations("gym.access");
  const pathname = usePathname() ?? "";
  // The business's part of the address (its handle), as the gym page builds its tabs' links.
  const base = pathname.includes("/gym/access") ? pathname.slice(0, pathname.indexOf("/gym/access")) : "";
  return (
    <SectionPage title={t(`tabs.${section}`)} testId="gym-access-page" width={section === "setup" ? "form" : undefined}>
      {/* The side menu has one entry for Gate and attendance, so the tabs stay reachable from here. */}
      <RouteTabs label={t("title")} tabs={sections.map((key) => ({ key, href: `${base}${accessPath(key)}`, label: t(`tabs.${key}`), current: key === section }))} />
      {section === "desk" ? <DeskSection can={can} /> : null}
      {section === "entries" ? <EntriesSection /> : null}
      {section === "facilities" ? <FacilitiesSection can={can} /> : null}
      {section === "lockers" ? <LockersSection can={can} /> : null}
      {section === "equipment" ? <EquipmentSection can={can} /> : null}
      {section === "reports" ? <ReportsSection /> : null}
      {section === "setup" ? <SetupSection can={can} /> : null}
    </SectionPage>
  );
}
