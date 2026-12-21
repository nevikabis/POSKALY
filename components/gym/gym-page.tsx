"use client";

import { usePathname } from "@/hooks/use-locale-navigation";
import { useTranslations } from "next-intl";
import { RouteTabs } from "@/components/common/route-tabs";
import { SectionPage } from "@/components/common/section-page";
import type { GymSection } from "@/lib/gym/gym-sections";
import { ApplicationsSection } from "./applications-section";
import { CommitteeSection } from "./committee-section";
import { DepositsSection } from "./deposits-section";
import { EventsSection } from "./events-section";
import { FitnessSection } from "./fitness-section";
import { GuestsSection } from "./guests-section";
import { MembersSection } from "./members-section";
import { PlanChangesSection } from "./plan-changes-section";
import { PlansSection } from "./plans-section";

/** BT G Gym & Club (D-779): the gym page: a tab per area, each a section of its own file. */

export interface GymCan {
  members: boolean;
  money: boolean;
  fitness: boolean;
  club: boolean;
  committee: boolean;
}

export function GymPage({ section, sections, can }: { section: GymSection; sections: readonly GymSection[]; can: GymCan }) {
  const t = useTranslations("gym");
  const pathname = usePathname() ?? "";
  const base = pathname.replace(/\/[^/]+\/?$/, "");
  return (
    <SectionPage title={t(`tabs.${section}`)} testId="gym-page">
      {/* The side menu has one entry for the whole gym, so the sections stay reachable from here. */}
      <RouteTabs label={t("title")} tabs={sections.map((key) => ({ key, href: `${base}/${key}`, label: t(`tabs.${key}`), current: key === section }))} />
      {section === "members" ? <MembersSection can={can} /> : null}
      {section === "plans" ? <PlansSection can={can} /> : null}
      {section === "deposits" ? <DepositsSection can={can} /> : null}
      {section === "changes" ? <PlanChangesSection can={can} /> : null}
      {section === "fitness" ? <FitnessSection can={can} /> : null}
      {section === "guests" ? <GuestsSection can={can} /> : null}
      {section === "events" ? <EventsSection can={can} /> : null}
      {section === "committee" ? <CommitteeSection can={can} /> : null}
      {section === "applications" ? <ApplicationsSection can={can} /> : null}
    </SectionPage>
  );
}
