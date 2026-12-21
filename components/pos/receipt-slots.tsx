"use client";

import type { ReactNode } from "react";
import type { ReceiptPrintPayload } from "@/lib/pos/pos-types";
import type { SaleDetail } from "@/lib/sales/sale-read";

/**
 * The receipt's line slots: lines a module adds under the totals (L1:
 * points earned and the new balance, a gift card's remaining balance),
 * both on the printed slip (`extraLines`) and on the sale-complete screen.
 * Registered from a module listed in components/pos/pos-extensions.ts.
 */
export interface ReceiptSlot {
  name: string;
  /** Lines for the printed receipt, from the completed sale as the server returned it (null for a sale queued offline). */
  printedLines?: (sale: SaleDetail | null, fp: (amount: number) => string) => Array<{ label: string; value: string }>;
  /** Content for the sale-complete screen. */
  complete?: (sale: SaleDetail | null, fp: (amount: number) => string) => ReactNode;
}

const SLOTS_KEY = "__posifyReceiptSlots";

function slots(): Map<string, ReceiptSlot> {
  const holder = globalThis as unknown as Record<string, Map<string, ReceiptSlot> | undefined>;
  return (holder[SLOTS_KEY] ??= new Map());
}

export function registerReceiptSlot(slot: ReceiptSlot): void {
  slots().set(slot.name, slot);
}

export function listReceiptSlots(): ReceiptSlot[] {
  return [...slots().values()];
}

/** Every module's printed lines, for the receipt payload. */
export function receiptExtraLines(sale: SaleDetail | null, fp: (amount: number) => string): ReceiptPrintPayload["extraLines"] {
  return listReceiptSlots().flatMap((slot) => slot.printedLines?.(sale, fp) ?? []);
}
