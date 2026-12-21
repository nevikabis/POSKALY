"use client";

import { useTranslations } from "next-intl";
import { SectionPage } from "@/components/common/section-page";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { AgentsSection } from "./agents-section";
import { ConnectionsSection } from "./connections-section";
import { ReconciliationSection } from "./reconciliation-section";
import { ReviewsSection } from "./reviews-section";
import type { ChannelBranch, ChannelCan, ChannelSection } from "./channel-view";

/**
 * BT Wave 3 Lane H4 (D-788): a hotel's agents and channel pages (`/hotel/agents`, `/hotel/channels`, `/hotel/channels/reviews`,
 * `/hotel/channels/reconciliation`), each its own menu link under Hotel.
 */
export function HotelChannelsPage({ section, branches, workingBranchId, can }: { section: ChannelSection; branches: ChannelBranch[]; workingBranchId: string | null; can: ChannelCan }) {
  const t = useFallbackTranslator(useTranslations());
  const titles: Record<ChannelSection, [string, string]> = {
    agents: [t("hotelChannels.agents.title", "Travel agents"), t("hotelChannels.agents.description", "Agents, companies and OTAs: their commission, terms and statement.")],
    channels: [t("hotelChannels.channels.title", "Channel managers"), t("hotelChannels.channels.description", "Connections, their keys and webhook address, and the room types and rates they sell.")],
    reviews: [t("nav.hotelChannelReviews", "Channel reviews"), t("hotelChannels.reviews.description", "Bookings from a channel that did not fit: try again, link a booking or dismiss.")],
    reconciliation: [t("nav.hotelOtaPayouts", "OTA payouts"), t("hotelChannels.reconciliation.description", "The channels' bookings against ours: dates, amounts, statuses, prepaid and payouts.")],
  };
  const [title, description] = titles[section];
  return (
    <SectionPage title={title} description={description} testId={`hotel-channels-${section}`}>
      {section === "agents" ? <AgentsSection can={can} branches={branches} workingBranchId={workingBranchId} /> : null}
      {section === "channels" ? <ConnectionsSection branches={branches} workingBranchId={workingBranchId} /> : null}
      {section === "reviews" ? <ReviewsSection /> : null}
      {section === "reconciliation" ? <ReconciliationSection /> : null}
    </SectionPage>
  );
}
