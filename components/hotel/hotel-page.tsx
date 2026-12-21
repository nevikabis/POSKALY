"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { SectionPage } from "@/components/common/section-page";
import { NativeSelect } from "@/components/ui/native-select";
import type { HotelBranch, HotelCan, HotelSection } from "@/lib/hotel/hotel-sections";
import { AvailabilitySection } from "./availability-section";
import { DashboardSection } from "./dashboard-section";
import { CalendarSection } from "./calendar-section";
import { FolioDialog } from "./folio-dialog";
import { FoliosSection } from "./folios-section";
import { FrontDeskSection } from "./front-desk-section";
import { GuestsSection } from "./guests-section";
import { RatesSection } from "./rates-section";
import { ReservationDialog } from "./reservation-dialog";
import { ReservationsSection } from "./reservations-section";
import { RoomMap } from "./room-map/room-map";
import { RoomsSection } from "./rooms-section";
import { SettingsSection } from "./settings-section";
import { StayDialog } from "./stay-dialog";

/** D-820: the layout editor (its canvas, drag and resize) is the hotel's set-up and loads only on its own page: the other hotel pages do not carry it. */
const RoomLayoutEditor = dynamic(() => import("./room-map/room-layout-editor").then((module) => module.RoomLayoutEditor), {
  loading: () => <div className="min-h-80 rounded-panel bg-muted" aria-busy="true" />,
});

/**
 * BT H1 Hotel (D-781): the Hotel page: a tab per area (`/hotel/<section>`), each a section of its own file, the branch the
 * calendar, availability and rooms are read for, and the booking dialog any section opens. BT H2 (D-784): the front desk and
 * the folios, with the stay and folio dialogs. HC lane A (D-810, hotel plan §2.1): the tab bar is gone (it named ten of the
 * hotel's pages, half of them missing): the sidebar's Hotel module is the one way to every hotel page, so the page holds its
 * section, titled by the section's own name, and the branch it is read for.
 */
export function HotelPage({ section, branches, workingBranchId, can }: { section: HotelSection; branches: HotelBranch[]; workingBranchId: string | null; can: HotelCan }) {
  const t = useTranslations("hotel");
  const tn = useTranslations("nav");
  const [branchId, setBranchId] = useState<string>(workingBranchId ?? branches[0]?.id ?? "");
  const [openId, setOpenId] = useState<string | null>(null);
  const [stayId, setStayId] = useState<string | null>(null);
  const [folioId, setFolioId] = useState<string | null>(null);
  const [changed, setChanged] = useState(0);
  /** D-820: the room layout editor has changes not saved: the branch stays as it is, since another branch's rooms would drop them. */
  const [layoutUnsaved, setLayoutUnsaved] = useState(false);
  const open = (id: string) => setOpenId(id);
  return (
    <SectionPage
        testId="hotel-page"
        title={section === "settings" ? tn("hotelSettings") : t(`tabs.${section}`)}
        description={section === "dashboard" ? t("description") : undefined}
        actions={
          branches.length > 1 ? (
            <NativeSelect className="w-56" aria-label={t("branch")} disabled={layoutUnsaved} value={branchId} onChange={(event) => setBranchId(event.target.value)}>
              {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
            </NativeSelect>
          ) : undefined
        }
      >
      {section === "dashboard" ? <DashboardSection branchId={branchId} can={can} changed={changed} onOpenStay={setStayId} /> : null}
      {section === "calendar" ? <CalendarSection branchId={branchId} onOpen={open} changed={changed} /> : null}
      {section === "front-desk" ? <FrontDeskSection branchId={branchId} can={can} changed={changed} onOpenStay={setStayId} /> : null}
      {section === "room-map" ? <RoomMap key={branchId} branchId={branchId} can={can} className="sm:h-[calc(100dvh-var(--dashboard-header-height,4rem)-var(--shell-banners-height,0px)-8.5rem)] sm:min-h-[30rem]" /> : null}
      {section === "room-layout" && can.setup ? <RoomLayoutEditor key={branchId} branchId={branchId} onUnsavedChange={setLayoutUnsaved} className="sm:h-[calc(100dvh-var(--dashboard-header-height,4rem)-var(--shell-banners-height,0px)-8.5rem)] sm:min-h-[30rem]" /> : null}
      {section === "folios" ? <FoliosSection branchId={branchId} can={can} changed={changed} onOpen={setFolioId} /> : null}
      {section === "reservations" ? <ReservationsSection branchId={branchId} onOpen={open} changed={changed} can={can} /> : null}
      {section === "availability" ? <AvailabilitySection branchId={branchId} can={can} onBooked={(id) => { setChanged((value) => value + 1); open(id); }} /> : null}
      {section === "guests" ? <GuestsSection can={can} onOpen={open} /> : null}
      {section === "rooms" ? <RoomsSection branchId={branchId} branches={branches} can={can} /> : null}
      {section === "rates" ? <RatesSection can={can} /> : null}
      {section === "settings" && (can.setup || can.tax) ? <SettingsSection canSetup={can.setup} canTax={can.tax} /> : null}
      {openId ? <ReservationDialog id={openId} branchId={branchId} can={can} onClose={() => setOpenId(null)} onChanged={() => setChanged((value) => value + 1)} /> : null}
      {stayId ? <StayDialog id={stayId} can={can} onClose={() => setStayId(null)} onChanged={() => setChanged((value) => value + 1)} onOpenBooking={open} onOpenFolio={setFolioId} /> : null}
      {folioId ? <FolioDialog id={folioId} can={can} onClose={() => setFolioId(null)} onChanged={() => setChanged((value) => value + 1)} /> : null}
    </SectionPage>
  );
}
