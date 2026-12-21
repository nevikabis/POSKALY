import type { LabCartAnswer } from "./clinic-client";

/**
 * BT T3 Clinic (D-756): the unbilled tests a lab order hands to the web till, as an appointment's cart is handed
 * (../appointments/till-handoff.ts). The till's cart-sources host reads it with `takeLabCart()` when the till opens at
 * `/pos?lab=<orderId>`; each line carries `extensions.labOrderId`, the sale names the order (`labOrderId`) and its transaction
 * bills each test once. The cart travels in `sessionStorage` (one tab, one use): ids and prices only.
 *
 * CLN-B (D-942): one bill per patient. A cart may hold the tests of several orders (Lab → To bill's patient cart, or the
 * visit's tests beside its consultation): each line names its own order and test (`extensions.labOrderId`,
 * `extensions.labOrderItemId`), and the sale names them all (`labBillingOf`: `labOrderIds`, `labOrderItemIds`). A test already
 * billed refuses the sale (409), so a second cart never charges twice.
 */

const KEY = "posmic:lab-cart";

export interface LabTillLine {
  labOrderId: string;
  labOrderItemId: string;
  productId: string;
  name: string;
  unitPrice: number;
}

export interface LabTillCart {
  /** The key the till is opened with (the first order of the cart). */
  labOrderId: string;
  labOrderIds: string[];
  customerId: string;
  locationId: string;
  lines: LabTillLine[];
}

/** The answer's lines as the till keeps them (each naming its order; an older answer names the cart's one order). Pure. */
export function labTillLinesOf(cart: LabCartAnswer): LabTillLine[] {
  return cart.lines.map((line) => ({ labOrderId: line.labOrderId ?? cart.labOrderId, labOrderItemId: line.labOrderItemId, productId: line.productId, name: line.name, unitPrice: Number(line.unitPrice) }));
}

export function stashLabCart(cart: LabCartAnswer): void {
  const value: LabTillCart = { labOrderId: cart.labOrderId, labOrderIds: cart.labOrderIds ?? [cart.labOrderId], customerId: cart.customerId, locationId: cart.locationId, lines: labTillLinesOf(cart) };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    /* private window: the till opens empty and says so */
  }
}

/** Read once and forgotten. */
export function takeLabCart(labOrderId?: string): LabTillCart | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as LabTillCart;
    if (labOrderId && value.labOrderId !== labOrderId) return null;
    sessionStorage.removeItem(KEY);
    return value;
  } catch {
    return null;
  }
}

export const tillPathForLab = (labOrderId: string) => `/pos?lab=${encodeURIComponent(labOrderId)}`;

/** A till line's extensions for a test: its order and the test itself. Pure. */
export const labLineExtensions = (line: Pick<LabTillLine, "labOrderId" | "labOrderItemId">) => ({ labOrderId: line.labOrderId, labOrderItemId: line.labOrderItemId });

/**
 * CLN-B (D-942): what the sale body names of a cart's tests: every order (`labOrderIds`) and every test (`labOrderItemIds`),
 * each once, or nothing when the cart has no test. Pure.
 */
export function labBillingOf(cart: ReadonlyArray<{ extensions?: { labOrderId?: string; labOrderItemId?: string } }>): { labOrderIds?: string[]; labOrderItemIds?: string[] } {
  const orders = [...new Set(cart.flatMap((item) => (item.extensions?.labOrderId ? [item.extensions.labOrderId] : [])))];
  const tests = [...new Set(cart.flatMap((item) => (item.extensions?.labOrderItemId ? [item.extensions.labOrderItemId] : [])))];
  return { ...(orders.length ? { labOrderIds: orders } : {}), ...(tests.length ? { labOrderItemIds: tests } : {}) };
}
