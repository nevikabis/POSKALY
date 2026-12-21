"use client";

import type { ReactNode } from "react";
import type { POSCustomer } from "@/lib/pos/pos-types";
import type { TenderKind } from "@/lib/settings/sections/tenders";

/**
 * The tender dialog's slot per kind: what a kind shows once the cashier
 * picks it (L1: a gift card code field, the points to redeem, the store
 * credit on the account). T1's kinds use the default amount field and a
 * reference. A slot may cap the amount (a balance) and writes what the
 * server's `validate` reads into `meta`.
 *
 * Registered with `registerTenderSlot`, from a module listed in
 * components/pos/pos-extensions.ts (append-only).
 */
export interface TenderSlotContext {
  /** What is left to pay on the sale (or the balance). */
  remaining: number;
  /** The amount this tender will pay, as typed. */
  amount: number;
  setAmount: (amount: number) => void;
  meta: Record<string, unknown>;
  setMeta: (meta: Record<string, unknown>) => void;
  customer: POSCustomer | null;
  isOffline: boolean;
  fp: (amount: number) => string;
  currency: string;
  /** Flag the entry as not yet valid (a code still to be checked). */
  setBlocked: (blocked: string | null) => void;
}

export interface TenderSlot {
  /** Shown under the kind's name in the method rail. */
  description?: (context: Pick<TenderSlotContext, "customer" | "fp" | "isOffline">) => string;
  icon?: ReactNode;
  /** Rendered in place of the plain amount + reference fields. */
  render: (context: TenderSlotContext) => ReactNode;
  /** Whether to offer the kind at all right now (a walk-in with no credit: no). */
  available?: (context: Pick<TenderSlotContext, "customer" | "isOffline">) => boolean;
  /** The most this kind can pay now (the balance held); absent = what is left. */
  maxAmount?: (context: Pick<TenderSlotContext, "customer" | "remaining">) => number;
}

const SLOTS_KEY = "__posifyTenderSlots";

function slots(): Map<TenderKind, TenderSlot> {
  const holder = globalThis as unknown as Record<string, Map<TenderKind, TenderSlot> | undefined>;
  return (holder[SLOTS_KEY] ??= new Map());
}

export function registerTenderSlot(kind: TenderKind, slot: TenderSlot): void {
  slots().set(kind, slot);
}

export function getTenderSlot(kind: TenderKind): TenderSlot | undefined {
  return slots().get(kind);
}
