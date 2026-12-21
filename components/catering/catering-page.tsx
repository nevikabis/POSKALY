"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { SectionPage } from "@/components/common/section-page";
import { NativeSelect } from "@/components/ui/native-select";
import { BusinessAddonSwitch } from "@/components/business-type/business-addon-switch";
import { usePathname } from "@/hooks/use-locale-navigation";
import { addonSwitchPageOf, type BusinessAddon } from "@/lib/business-type/addon-view";
import { CATERING_NAV_KEYS, type CateringCan, type CateringSection } from "@/lib/catering/catering-api";
import { CalendarSection } from "./calendar/calendar-section";
import { EventsSection } from "./events/events-section";
import { PackagesSection } from "./packages/packages-section";
import { CateringSettingsSection } from "./settings-section";

/**
 * BT C1 Catering (D-805): the Catering pages (`/catering/<section>`: the calendar, the events, the menu packages,
 * Settings → Catering), a menu entry each, titled with the menu's words; the branch the calendar and the events are read for. An event opens on its own page
 * (`/catering/events/<id>`). C3's production, C4's equipment and reports pages have menu entries of their own.
 *
 * Posmic D-855: Settings carries the Owner's catering switch (`addon`, a restaurant's add-on) above catering's rules.
 */
export function CateringPage({
  section,
  branches,
  workingBranchId,
  can,
  addon = null,
}: {
  section: CateringSection;
  branches: Array<{ id: string; name: string }>;
  workingBranchId: string | null;
  can: CateringCan;
  addon?: BusinessAddon | null;
}) {
  const t = useTranslations("catering.c1");
  const nav = useTranslations("nav");
  const pathname = usePathname() ?? "";
  const base = pathname.replace(/\/[^/]+\/?$/, "");
  const [branchId, setBranchId] = useState<string>(workingBranchId ?? branches[0]?.id ?? "");
  return (
    <SectionPage
      title={nav(CATERING_NAV_KEYS[section])}
      width={section === "settings" ? "form" : "list"}
      testId="catering-page"
      actions={
        branches.length > 1 && (section === "calendar" || section === "events") ? (
          <NativeSelect className="w-56" aria-label={t("branch")} value={branchId} onChange={(event) => setBranchId(event.target.value)}>
            <option value="">{t("allBranches")}</option>
            {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </NativeSelect>
        ) : null
      }
    >
      {section === "calendar" ? <CalendarSection branchId={branchId} eventsHref={`${base}/events`} /> : null}
      {section === "events" ? <EventsSection branchId={branchId} branches={branches} can={can} eventsHref={`${base}/events`} /> : null}
      {section === "packages" ? <PackagesSection can={can} /> : null}
      {section === "settings" && addon ? (
        <div className="max-w-2xl">
          <BusinessAddonSwitch addon={addon} landing={addonSwitchPageOf("catering")!} />
        </div>
      ) : null}
      {section === "settings" && can.manage ? <CateringSettingsSection /> : null}
    </SectionPage>
  );
}
