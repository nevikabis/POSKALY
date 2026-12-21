import type { LabTillLine } from "../clinic/lab-till";
import type { CompleteCart } from "./appointments-client";

/**
 * CG3 W3-T4 (F7, SV7 "Complete and take payment"): the cart an appointment hands to the web till. The till's cart-sources host
 * (`wcmp/pos/cart-sources-host.tsx`, a join file) reads it with `takeAppointmentCart()` when the till opens at
 * `/pos?appointment=<id>` and answers `IncomingCart { mode: "replace" }`; see the join note for the exact lines. The cart travels in
 * `sessionStorage` (one tab, one use): it holds ids and prices only.
 */

const KEY = "posmic:appointment-cart";

export interface AppointmentCartLine {
  productId: string;
  name: string;
  unitPrice: number;
  employeeId: string | null;
  appointmentItemId: string;
  /** SV28: the package that pays the line (`packageUse` on the till's line, W3-T6). */
  holdingId: string | null;
}
export interface AppointmentCart {
  appointmentId: string;
  number: string;
  customerId: string;
  locationId: string;
  lines: AppointmentCartLine[];
  deposit: { amount: number; receiptId: string } | null;
  /** CLN-B (D-942): the visit's unbilled tests, sold on the same bill (each line names its lab order and test). */
  labLines?: LabTillLine[];
}

/** `usePackage`: item ids whose package use the person switched on in SV7's "Package" row (holding id by item id). */
export function stashAppointmentCart(cart: CompleteCart, usePackage: Record<string, string> = {}, labLines: LabTillLine[] = []): void {
  const value: AppointmentCart = {
    appointmentId: cart.appointmentId,
    number: cart.number,
    customerId: cart.customerId,
    locationId: cart.locationId,
    lines: cart.lines.map((line) => ({ productId: line.productId, name: line.name, unitPrice: Number(line.unitPrice), employeeId: line.employeeId, appointmentItemId: line.appointmentItemId, holdingId: usePackage[line.appointmentItemId] ?? line.holdingId })),
    deposit: cart.deposit ? { amount: Number(cart.deposit.amount), receiptId: cart.deposit.receiptId } : null,
    ...(labLines.length ? { labLines } : {}),
  };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    /* private window: the till opens empty and says so */
  }
}

/** Read once and forgotten. */
export function takeAppointmentCart(appointmentId?: string): AppointmentCart | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as AppointmentCart;
    if (appointmentId && value.appointmentId !== appointmentId) return null;
    sessionStorage.removeItem(KEY);
    return value;
  } catch {
    return null;
  }
}

export const tillPathFor = (appointmentId: string) => `/pos?appointment=${encodeURIComponent(appointmentId)}`;
