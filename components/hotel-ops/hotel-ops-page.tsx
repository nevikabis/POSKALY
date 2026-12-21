"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { SectionPage } from "@/components/common/section-page";
import { NativeSelect } from "@/components/ui/native-select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { HousekeepingBoardSection } from "./housekeeping-board";
import { LostFoundSection } from "./lost-found-section";
import { OutOfOrderSection } from "./out-of-order-section";
import { ReportsSection } from "./reports-section";
import type { OpsBranch, OpsCan, OpsSection } from "./ops-view";

/**
 * BT Wave 2 Lane H3 (D-785): a hotel's operations pages (`/hotel/housekeeping`, `/hotel/lost-found`, `/hotel/out-of-order`,
 * `/hotel/reports`), each its own menu link under Hotel; the branch they are read for.
 */
export function HotelOpsPage({ section, branches, workingBranchId, userId, can }: { section: OpsSection; branches: OpsBranch[]; workingBranchId: string | null; userId: string; can: OpsCan }) {
  const t = useFallbackTranslator(useTranslations());
  const [branchId, setBranchId] = useState<string>(workingBranchId ?? branches[0]?.id ?? "");
  const titles: Record<OpsSection, [string, string]> = {
    housekeeping: [t("hotelOps.housekeeping.title", "Housekeeping"), t("hotelOps.housekeeping.description", "Rooms by floor: what is dirty, who is cleaning, what waits for inspection.")],
    "lost-found": [t("hotelOps.lostFound.title", "Lost and found"), t("hotelOps.lostFound.description", "Items found in rooms and around the hotel, who holds them, and how they left.")],
    "out-of-order": [t("hotelOps.outOfOrder.title", "Rooms out of order"), t("hotelOps.outOfOrder.description", "Rooms taken out by hand or by a maintenance ticket, and a room's equipment.")],
    reports: [t("hotelOps.reports.title", "Hotel reports"), t("hotelOps.reports.description", "Occupancy, ADR and RevPAR, arrivals and departures, housekeeping times.")],
  };
  const [title, description] = titles[section];
  return (
    <SectionPage title={title} description={description} testId={`hotel-ops-${section}`}>
      {branches.length > 1 ? (
        <NativeSelect className="w-56" aria-label={t("hotelOps.branch", "Branch")} value={branchId} onChange={(event) => setBranchId(event.target.value)}>
          {section === "reports" ? <option value="">{t("hotelOps.allBranches", "Every branch")}</option> : null}
          {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </NativeSelect>
      ) : null}
      {section === "housekeeping" ? <HousekeepingBoardSection branchId={branchId} can={can} userId={userId} /> : null}
      {section === "lost-found" ? <LostFoundSection branchId={branchId} can={can} /> : null}
      {section === "out-of-order" ? <OutOfOrderSection branchId={branchId} can={can} /> : null}
      {section === "reports" ? <ReportsSection branchId={branchId} /> : null}
    </SectionPage>
  );
}
