"use client";

import { CheckCheck } from "@/components/icons/i/check-check";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { CircleX } from "@/components/icons/i/circle-x";
import { Clock } from "@/components/icons/filled/clock";
import { FilePen } from "@/components/icons/i/file-pen";
import { Package } from "@/components/icons/i/package";
import { PackageCheck } from "@/components/icons/i/package-check";
import { PackageOpen } from "@/components/icons/i/package-open";
import { Truck } from "@/components/icons/i/truck";
import type { LucideIcon } from "@/components/icons/types";
import { StatusMark } from "@/components/patterns/status-mark";
import type { StatusEntry } from "@/lib/status-registry";
import type { DeliveryStatusKey, OrderStatusKey } from "./so-api";
import { useSoText } from "./so-text";

/**
 * CG3 W3-T9: the `sales_order` and `sales_delivery` status domains (COM.md, Rules for every screen), drawn by K0
 * `StatusMark` from these maps until a join moves them into the registry. Icon, word and colour family, never colour alone.
 * (`sales_delivery`, not `delivery`: the registry's `delivery` is the restaurant's.)
 */

const entry = (family: StatusEntry["family"], icon: LucideIcon, key: string): StatusEntry => ({ family, icon, labelKey: `cg3SalesOrders.status.${key}` });

export const SALES_ORDER_STATUS: Record<OrderStatusKey, StatusEntry> = {
  draft: entry("neutral", FilePen, "draft"),
  confirmed: entry("info", CircleCheck, "confirmed"),
  partly_delivered: entry("cyan", PackageOpen, "partlyDelivered"),
  delivered: entry("success", PackageCheck, "delivered"),
  closed: entry("neutral", CheckCheck, "closed"),
  cancelled: entry("neutral", CircleX, "cancelled"),
};

export const SALES_DELIVERY_STATUS: Record<DeliveryStatusKey, StatusEntry> = {
  ready: entry("info", Package, "ready"),
  on_the_way: entry("cyan", Truck, "onTheWay"),
  delivered: entry("success", CircleCheck, "delivered"),
  cancelled: entry("neutral", CircleX, "cancelled"),
};

export function OrderStatusMark({ status, look = "cell" }: { status: OrderStatusKey; look?: "pill" | "cell" | "dot" }) {
  const st = useSoText();
  const words: Record<OrderStatusKey, string> = {
    draft: st("status.draft", "Draft"),
    confirmed: st("status.confirmed", "Confirmed"),
    partly_delivered: st("status.partlyDelivered", "Partly delivered"),
    delivered: st("status.delivered", "Delivered"),
    closed: st("status.closed", "Closed"),
    cancelled: st("status.cancelled", "Cancelled"),
  };
  return <StatusMark entry={SALES_ORDER_STATUS[status]} look={look} label={words[status]} />;
}

export function DeliveryStatusMark({ status, look = "cell" }: { status: DeliveryStatusKey; look?: "pill" | "cell" | "dot" }) {
  const st = useSoText();
  const words: Record<DeliveryStatusKey, string> = {
    ready: st("status.ready", "Ready"),
    on_the_way: st("status.onTheWay", "On the way"),
    delivered: st("status.delivered", "Delivered"),
    cancelled: st("status.cancelled", "Cancelled"),
  };
  return <StatusMark entry={SALES_DELIVERY_STATUS[status]} look={look} label={words[status]} />;
}

/** The Backorder chip beside an order's status ("Backorder · 4"). */
export function BackorderChip({ units }: { units: string }) {
  const st = useSoText();
  const chip: StatusEntry = { family: "warning", icon: Clock, labelKey: "cg3SalesOrders.status.backorder" };
  return <StatusMark entry={chip} look="dot" label={st("status.backorder", "Backorder")} detail={`· ${units}`} />;
}
