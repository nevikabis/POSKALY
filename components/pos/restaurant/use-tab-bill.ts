"use client";

import { useCallback, useEffect, useState } from "react";
import { describeRefusal } from "@/lib/api/client";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import type { TabBill } from "@/lib/restaurant/tab-bill";
import { isRetryableRead } from "@/lib/pos/restaurant/floor-poll";

/** rst-t1: the time each try of a bill read gets, and the waits between tries. */
const BILL_TIMEOUTS_MS = [10_000, 20_000, 30_000] as const;
const BILL_WAITS_MS = [1000, 3000] as const;

/** What a bill is asked for: the order as the review holds it, and what the till adds to its sale. */
export interface TabBillAsk {
  tabId: string;
  /** The tab's version the review holds: a bill for another version is not this review's. */
  version: number;
  /** The customer the till names for the sale; null: the tab's own, unless a new one is named. */
  customerId: string | null;
  /**
   * A new customer named at the counter and not on file yet, as the payment will send them: the sale is then theirs, not
   * the tab's own customer's, and the bill is priced the same way. Null: none.
   */
  customer: { name: string; phone: string | null; email: string | null; clientRequestId: string } | null;
  /** Tax-free on request, as the payment will send it. */
  taxExempt: { reason: string; reference?: string } | null;
}

export interface TabBillState {
  /** The bill for exactly what was asked, once read; null while it is read, when it could not be, or when the tab has moved on. */
  bill: TabBill | null;
  /** `stale`: the server's tab is at another version than the review's, so the order must be read again first. */
  status: "idle" | "loading" | "ready" | "stale" | "failed";
  /** Why it could not be read, in the server's words where it gave any. */
  error: string | null;
  /** Reads it again (after a refused payment, or by hand after a failure). */
  reload: () => void;
}

/**
 * W5-T1 review: the order's bill as the server prices it (`POST /api/restaurant/tabs/:id/bill`), read whenever the order,
 * the customer named at the till or the tax-free request changes. The review shows nothing else as its total and the
 * payment charges nothing else, so the till never asks for a sum the sale would refuse. `ask` null: not reviewing (or
 * offline, where a table's order is not paid).
 */
export function useTabBill(ask: TabBillAsk | null, failedWords: string): TabBillState {
  const [read, setRead] = useState<{ key: string; bill: TabBill | null; error: string | null } | null>(null);
  const [turn, setTurn] = useState(0);
  const tabId = ask?.tabId ?? null;
  const version = ask?.version ?? null;
  const customerId = ask?.customerId ?? null;
  const newName = ask?.customer?.name ?? null;
  const newPhone = ask?.customer?.phone ?? null;
  const newEmail = ask?.customer?.email ?? null;
  const newKey = ask?.customer?.clientRequestId ?? null;
  const reason = ask?.taxExempt?.reason ?? null;
  const reference = ask?.taxExempt?.reference ?? null;
  // One reading per question: the order at its version, who it is sold to, tax-free or not, and each time it is asked again.
  const key = tabId === null ? null : JSON.stringify([tabId, version, customerId, newName, newPhone, newEmail, newKey, reason, reference, turn]);

  useEffect(() => {
    if (key === null || tabId === null) return;
    const controller = new AbortController();
    const body = {
      customerId,
      ...(newName !== null ? { customer: { name: newName, phone: newPhone, email: newEmail, clientRequestId: newKey } } : {}),
      taxExempt: reason ? { reason, ...(reference ? { reference } : {}) } : null,
    };
    // rst-t1: a bill that got no answer (or a struggling server) is asked again with backoff, each try given longer.
    const ask = async (): Promise<TabBill> => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await restaurantApi.tabBill(tabId, body, controller.signal, BILL_TIMEOUTS_MS[attempt]);
        } catch (error) {
          if (controller.signal.aborted || attempt >= BILL_TIMEOUTS_MS.length - 1 || !isRetryableRead(error)) throw error;
          await new Promise((resolve) => setTimeout(resolve, BILL_WAITS_MS[attempt] ?? 3000));
        }
      }
    };
    ask()
      .then((bill) => {
        if (!controller.signal.aborted) setRead({ key, bill, error: null });
      })
      .catch((error: unknown) => {
        // A refusal is said in the server's words (an item no longer sold, a combo repriced); no answer, in the till's own.
        if (!controller.signal.aborted) setRead({ key, bill: null, error: describeRefusal(error, failedWords) });
      });
    return () => controller.abort();
  }, [customerId, failedWords, key, newEmail, newKey, newName, newPhone, reason, reference, tabId]);

  const reload = useCallback(() => setTurn((current) => current + 1), []);

  if (key === null) return { bill: null, status: "idle", error: null, reload };
  // An answer to an earlier question is not this one's: it reads as loading until its own arrives.
  if (!read || read.key !== key) return { bill: null, status: "loading", error: null, reload };
  if (!read.bill) return { bill: null, status: "failed", error: read.error, reload };
  if (read.bill.version !== version) return { bill: null, status: "stale", error: null, reload };
  return { bill: read.bill, status: "ready", error: null, reload };
}
