"use client";

import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { CalendarX } from "@/components/icons/i/calendar-x";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { CircleSlash } from "@/components/icons/i/circle-slash";
import type { LucideIcon } from "@/components/icons/types";
import { StatusMark } from "@/components/patterns/status-mark";
import type { StatusEntry } from "@/lib/status-registry";
import type { PriceListState } from "./pl-api";
import { usePlText } from "./pl-text";

/**
 * CG3 W3-T12: the `price_list` status domain (COM.md, Rules for every screen), drawn by K0 `StatusMark` from this map
 * until a join moves it into the registry. Icon, word and colour family, never colour alone.
 */
const entry = (family: StatusEntry["family"], icon: LucideIcon, key: string): StatusEntry => ({ family, icon, labelKey: `cg3PriceLists.status.${key}` });

export const PRICE_LIST_STATUS: Record<PriceListState, StatusEntry> = {
  active: entry("success", CircleCheck, "active"),
  scheduled: entry("info", CalendarClock, "scheduled"),
  expired: entry("neutral", CalendarX, "expired"),
  off: entry("neutral", CircleSlash, "off"),
};

export function PriceListStatusMark({ state, look = "cell" }: { state: PriceListState; look?: "pill" | "cell" | "dot" }) {
  const pt = usePlText();
  const words: Record<PriceListState, string> = {
    active: pt("status.active", "Active"),
    scheduled: pt("status.scheduled", "Scheduled"),
    expired: pt("status.expired", "Expired"),
    off: pt("status.off", "Off"),
  };
  return <StatusMark entry={PRICE_LIST_STATUS[state]} look={look} label={words[state]} />;
}
