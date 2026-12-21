"use client";

import { useShell } from "@/components/shell/shell-provider";
import { SERVICE_TRADE_TYPES } from "@/lib/business-type/service-trades";

/**
 * The business types whose services are their trade (a haircut, a facial, a consultation): a service product of theirs is
 * never scanned, weighed, packed, branded or bought from a supplier. So its form leaves out the barcode, its standard and source,
 * the unit of measure, the amount ("500 g"), the brand and the usual supplier. Only the form: the fields keep their values and
 * the API is unchanged. Every other type's service form is as before.
 */
export const SERVICE_TRADES: readonly string[] = SERVICE_TRADE_TYPES;

/** Whether a product of this kind, for this business type, leaves the goods' fields out of its form. Pure. */
export function leavesOutGoodsFields(industry: string | undefined, kind: string | undefined): boolean {
  return kind === "service" && industry !== undefined && SERVICE_TRADES.includes(industry);
}

/** The shell's business type read for `leavesOutGoodsFields`. */
export function useLeavesOutGoodsFields(kind: string | undefined): boolean {
  return leavesOutGoodsFields(useShell()?.industry, kind);
}
