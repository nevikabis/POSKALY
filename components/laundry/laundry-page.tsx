"use client";

import { useTranslations } from "next-intl";
import { SectionPage } from "@/components/common/section-page";
import { BatchesSection } from "./batches-section";
import { ComplaintsSection } from "./complaints-section";
import { DeliveriesSection } from "./deliveries-section";
import { GarmentsSection } from "./garments-section";
import { MachinesSection } from "./machines-section";
import { PackagesSection } from "./packages-section";
import { QueuesSection } from "./queues-section";
import { ReportsSection } from "./reports-section";
import { SettingsSection } from "./settings-section";
import { LAUNDRY_NAV_KEYS, type LaundrySection } from "@/lib/laundry/laundry-sections";

/** BT L Laundry (D-780): the laundry pages: one per area (a menu entry each, titled with the menu's words), each a section of its own file. BT L2 (D-783): + machines, deliveries, reports. */

export interface LaundryCan {
  update: boolean;
  handOver: boolean;
  manage: boolean;
  qc: boolean;
  claims: boolean;
  payout: boolean;
  editCustomers: boolean;
  /** BT L2 (D-783): a rider's own pickups and drop-offs. */
  rider: boolean;
  /** Open a job for a pickup. */
  createJobs: boolean;
  /** Report a breakdown as the maintenance person. */
  maintenance: boolean;
  /** BT L3 (D-787): take a rider's cash into a drawer (`pos.cash_in_out`). */
  cashInOut: boolean;
}

export function LaundryPage({ section, features, can }: { section: LaundrySection; features: { batches: boolean }; can: LaundryCan }) {
  const nav = useTranslations("nav");
  return (
    <SectionPage title={nav(LAUNDRY_NAV_KEYS[section])} width={section === "settings" ? "form" : "list"} testId="laundry-page">
      {section === "garments" ? <GarmentsSection can={can} /> : null}
      {section === "queues" ? <QueuesSection can={can} /> : null}
      {section === "batches" && features.batches ? <BatchesSection can={can} /> : null}
      {section === "machines" && features.batches ? <MachinesSection can={can} /> : null}
      {section === "deliveries" ? <DeliveriesSection can={can} /> : null}
      {section === "packages" ? <PackagesSection can={can} /> : null}
      {section === "complaints" ? <ComplaintsSection can={can} /> : null}
      {section === "reports" && can.manage ? <ReportsSection /> : null}
      {section === "settings" && can.manage ? <SettingsSection /> : null}
    </SectionPage>
  );
}
