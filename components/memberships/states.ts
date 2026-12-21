import { BadgeCheck } from "@/components/icons/filled/badge-check";
import { CalendarX } from "@/components/icons/i/calendar-x";
import { CircleX } from "@/components/icons/i/circle-x";
import { CirclePause } from "@/components/icons/i/circle-pause";
import { CircleSlash } from "@/components/icons/i/circle-slash";
import { Clock } from "@/components/icons/filled/clock";
import type { StatusEntry } from "@/lib/status-registry";
import type { HoldingStateKey } from "@/lib/memberships/memberships-client";

/**
 * CG3 W3-T6 (SV Shared, `HOLDING_STATES`): the states of a package or membership held by a customer, for K0 `StatusMark`:
 * family, icon and word (the catalogue key `cg3Memberships.status.<state>`; the English is the fallback the screens pass).
 */
export const HOLDING_STATES: Record<HoldingStateKey, StatusEntry> = {
  active: { family: "success", icon: BadgeCheck, labelKey: "cg3Memberships.status.active" },
  ending_soon: { family: "warning", icon: Clock, labelKey: "cg3Memberships.status.endingSoon" },
  paused: { family: "neutral", icon: CirclePause, labelKey: "cg3Memberships.status.paused" },
  used_up: { family: "neutral", icon: CircleSlash, labelKey: "cg3Memberships.status.usedUp" },
  expired: { family: "neutral", icon: CalendarX, labelKey: "cg3Memberships.status.expired" },
  cancelled: { family: "neutral", icon: CircleX, labelKey: "cg3Memberships.status.cancelled" },
};

/** The words, for `StatusMark`'s `label` (it falls back to the key itself when the catalogue lacks it). */
export const HOLDING_STATE_WORDS: Record<HoldingStateKey, string> = {
  active: "Active",
  ending_soon: "Ends soon",
  paused: "Paused",
  used_up: "Used up",
  expired: "Expired",
  cancelled: "Cancelled",
};
