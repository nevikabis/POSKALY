"use client";

import type { ReactNode } from "react";
import type { RefundMethod } from "@/lib/sales/sale-types";
import type { ReturnRow } from "@/lib/sales/sale-read";

/**
 * The return dialog's refund hooks per method: what a method shows once
 * picked (L1's `store_credit`: the customer's balance and the expiry it
 * will get) and what to show after the return went through (the new
 * balance). The refund itself is the server's (lib/sales/return-sale.ts →
 * M3's `refundToStoreCredit`, L1's expiry setting). Registered from a
 * module listed in components/pos/pos-extensions.ts.
 */
export interface ReturnRefundHook {
  method: RefundMethod;
  /** Under the method's button once picked. */
  hint?: (context: { customerId: string | null; fp: (amount: number) => string }) => ReactNode;
  /** After the return: what happened on this method's side. */
  done?: (context: { saleReturn: ReturnRow; fp: (amount: number) => string }) => ReactNode;
}

const HOOKS_KEY = "__posifyReturnRefundHooks";

function hooks(): Map<RefundMethod, ReturnRefundHook> {
  const holder = globalThis as unknown as Record<string, Map<RefundMethod, ReturnRefundHook> | undefined>;
  return (holder[HOOKS_KEY] ??= new Map());
}

export function registerReturnRefundHook(hook: ReturnRefundHook): void {
  hooks().set(hook.method, hook);
}

export function getReturnRefundHook(method: RefundMethod): ReturnRefundHook | undefined {
  return hooks().get(method);
}
