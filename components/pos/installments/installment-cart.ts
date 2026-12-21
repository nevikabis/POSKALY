"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * CG3 W3-T2 (IN16): what the till's "pay in installments" step needs to know and the payment dialog does not: who is attached,
 * what is in the cart and whether the till is offline. The terminal reports it once (`useInstallmentCartBridge`, one call site,
 * the join note names it); the payment dialog's step reads it (`useInstallmentCart`). Not persisted.
 */
export interface InstallmentCartLine {
  id: string;
  productId: string;
  name: string;
  quantity: number;
  categoryId?: string | null;
  /** The POS product's `installmentEligible` (false = "cannot be sold on installments"); absent = unknown, the server decides. */
  installmentEligible?: boolean;
}
/** A check the server says needs a manager (`INSTALLMENT_APPROVAL_NEEDED` details.checks): its label when it has one. */
export interface InstallmentRefusedCheck { key?: string; label?: string }
interface State { customerId: string | null; customerName: string | null; lines: InstallmentCartLine[]; offline: boolean; approvalChecks: InstallmentRefusedCheck[] | null }

let state: State = { customerId: null, customerName: null, lines: [], offline: false, approvalChecks: null };

/**
 * The terminal's `processPayment` reports an `INSTALLMENT_APPROVAL_NEEDED` refusal here (its `details.checks`, the checks that
 * did not pass); the till step shows "N checks need approval". `null` clears it (a new attempt or a finished sale).
 */
export function reportInstallmentApprovalNeeded(checks: readonly InstallmentRefusedCheck[] | null): void {
  set({ approvalChecks: checks ? checks.map((check) => ({ ...check })) : null });
}
const listeners = new Set<() => void>();
const set = (next: Partial<State>) => {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
};

export function useInstallmentCart(): State {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}

/** The terminal's one call (IN16 wiring): the attached customer, the cart's lines, offline or not. */
export function useInstallmentCartBridge(customer: { id: string; name: string } | null, lines: readonly InstallmentCartLine[], isOffline: boolean): void {
  useEffect(() => {
    set({ customerId: customer?.id ?? null, customerName: customer?.name ?? null, offline: isOffline });
  }, [customer?.id, customer?.name, isOffline]);
  const shape = lines.map((line) => `${line.id}:${line.productId}:${line.quantity}:${line.categoryId ?? ""}:${line.installmentEligible === false ? "n" : ""}`).join("|");
  useEffect(() => {
    set({ lines: lines.map((line) => ({ ...line })) });
    // `shape` stands for the lines' content: the array itself changes identity on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape]);
}
