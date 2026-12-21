"use client";

import { useCallback } from "react";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/**
 * Ported from posmic (POS-227, D-821): an amount off the wire (a decimal string) as the shop writes money everywhere
 * ("12,800.00 BDT"); nothing is zero.
 *
 * `const money = useMoney(); money(deposit.amount)`
 */
export function useMoney(): (value: string | number | null | undefined) => string {
  const format = useCurrencyFormatter();
  return useCallback((value) => format(Number(value ?? 0)), [format]);
}
