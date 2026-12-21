"use client";

import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { SectionPage } from "@/components/common/section-page";
import { RecordLoading } from "@/components/common/record-list";
import { AUTO_PARTS_NAV_KEYS, type AutoPartsSection } from "@/lib/auto-parts/auto-parts-sections";

// Each section is a script of its own: an address shows one, and all of them together go over the page's size limit.
const loading = () => <RecordLoading />;
const CoresSection = dynamic(() => import("./cores-section").then((module) => module.CoresSection), { loading });
const CustomerVehiclesSection = dynamic(() => import("./customer-vehicles-section").then((module) => module.CustomerVehiclesSection), { loading });
const DiagramsSection = dynamic(() => import("./diagrams-section").then((module) => module.DiagramsSection), { loading });
const FleetsSection = dynamic(() => import("./fleets-section").then((module) => module.FleetsSection), { loading });
const LabelsSection = dynamic(() => import("./labels-section").then((module) => module.LabelsSection), { loading });
const NumbersSection = dynamic(() => import("./numbers-section").then((module) => module.NumbersSection), { loading });
const SettingsSection = dynamic(() => import("./settings-section").then((module) => module.SettingsSection), { loading });
const VehiclesSection = dynamic(() => import("./vehicles-section").then((module) => module.VehiclesSection), { loading });
const WrongFitSection = dynamic(() => import("./wrong-fit-section").then((module) => module.WrongFitSection), { loading });

/** BT P Auto Parts (D-777): the auto parts pages: one per area (a menu entry each, POS-107 0C), each a section of its own file. */

export interface AutoPartsCan {
  editCatalogue: boolean;
  editCustomers: boolean;
  settleCores: boolean;
  editSettings: boolean;
}

/** The pages with a line under their title (POS-107 3C, 3D). */
const PAGE_TEXT: ReadonlySet<AutoPartsSection> = new Set(["numbers", "vehicles", "customers", "cores", "fleets", "diagrams", "labels", "wrong-fit", "settings"]);

export function AutoPartsPage({ section, features, can, depositMethods }: { section: AutoPartsSection; features: { cores: boolean; fleets: boolean }; can: AutoPartsCan; depositMethods?: readonly string[] }) {
  const nav = useTranslations("nav");
  const text = useTranslations("autoParts.pageText");
  return (
    <SectionPage className={section === "labels" ? "print:hidden" : undefined} title={nav(AUTO_PARTS_NAV_KEYS[section])} description={PAGE_TEXT.has(section) ? text(section) : undefined} width={section === "settings" ? "form" : "list"} testId="auto-parts-page">
      {section === "vehicles" ? <VehiclesSection can={can} cores={features.cores} /> : null}
      {section === "numbers" ? <NumbersSection can={can} /> : null}
      {section === "customers" ? <CustomerVehiclesSection can={can} /> : null}
      {section === "cores" && features.cores ? <CoresSection can={can} methods={depositMethods} /> : null}
      {section === "fleets" && features.fleets ? <FleetsSection can={can} /> : null}
      {section === "diagrams" ? <DiagramsSection can={can} /> : null}
      {section === "labels" ? <LabelsSection /> : null}
      {section === "wrong-fit" ? <WrongFitSection can={can} /> : null}
      {section === "settings" ? <SettingsSection can={can} /> : null}
    </SectionPage>
  );
}
