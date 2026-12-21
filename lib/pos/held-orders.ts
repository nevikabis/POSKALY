import type { POSCartItem, POSCustomer, POSSaleQuotation } from "@/lib/pos/pos-types";

/**
 * A parked ("held") sale (main-app's lib/pos/held-orders.ts). Persisted in
 * localStorage so it survives serving another customer, a reload or an
 * accidental navigation. Scoped to the register: a held sale is a physical
 * counter concept, not shared server state.
 */
export interface POSHeldDiscount {
  type: "percent" | "amount";
  value: number;
  reason?: string;
  note?: string;
}

export interface HeldOrder {
  id: string;
  label: string;
  heldAt: string;
  cart: POSCartItem[];
  customer: POSCustomer | null;
  isWalkIn: boolean;
  orderNote: string;
  discount: POSHeldDiscount | null;
  /** G12: the salesperson named before the sale was parked; absent on orders held before it existed. */
  salesperson?: { id: string; name: string } | null;
  /**
   * The quotation the sale is made from (docs/QUOTATION_PLAN.md §4.6); its lines carry
   * `POSCartItem.quotation`. Read again from the server on resume (revalidateHeldCart).
   */
  quotation?: POSSaleQuotation | null;
  /**
   * A kiosk cart never persists its live claim token. Resuming it must claim
   * the current order again and revalidate its snapshot before payment.
   */
  kiosk?: { orderId: string; ticket: string; estimatedTotal: number } | null;
}

const STORAGE_PREFIX = "pos:held-orders";
const MAX_HELD_ORDERS = 50;
// Bump when HeldOrder/POSCartItem shape changes incompatibly: stale entries are dropped rather than resumed malformed.
// 3: a cart line may be a combo (POSCartItem.combo, docs/COMBO_PLAN.md §4.5).
// 4: a sale may be made from a quotation (HeldOrder.quotation, POSCartItem.quotation, docs/QUOTATION_PLAN.md §4.6).
// 5: a held cart may refer to a kiosk order, but never keeps a live claim.
// The reviewed plan called this kiosk hold v4; dev already used v4 for
// quotations, so v5 preserves the real application's v2/v3/v4 entries.
const SCHEMA_VERSION = 5;
const READABLE_VERSIONS: ReadonlySet<unknown> = new Set([2, 3, 4, SCHEMA_VERSION]);

export function heldOrdersScope(registerId?: string | null): string {
  return registerId ? `${STORAGE_PREFIX}:${registerId}` : STORAGE_PREFIX;
}

function isBrowser(): boolean {
  return typeof window !== "undefined" && !!window.localStorage;
}

export function getHeldOrders(scope: string = STORAGE_PREFIX): HeldOrder[] {
  if (!isBrowser()) return [];
  try {
    const raw = window.localStorage.getItem(scope);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!READABLE_VERSIONS.has(parsed?.version) || !Array.isArray(parsed.orders)) return [];
    return parsed.orders.filter(
      (entry: unknown): entry is HeldOrder => !!entry && typeof (entry as HeldOrder).id === "string" && Array.isArray((entry as HeldOrder).cart),
    );
  } catch {
    return [];
  }
}

/** Throws when the sale could not be persisted: callers clear the cart only on a confirmed hold. */
function writeHeldOrders(orders: HeldOrder[], scope: string): void {
  if (!isBrowser()) throw new Error("Held orders are unavailable in this environment.");
  window.localStorage.setItem(scope, JSON.stringify({ version: SCHEMA_VERSION, orders: orders.slice(0, MAX_HELD_ORDERS) }));
}

export class HeldOrdersFullError extends Error {
  readonly max = MAX_HELD_ORDERS;
  constructor() {
    super(`This register already has ${MAX_HELD_ORDERS} held orders. Resume or delete one first.`);
    this.name = "HeldOrdersFullError";
  }
}

export function saveHeldOrder(order: Omit<HeldOrder, "id" | "heldAt">, scope: string = STORAGE_PREFIX): HeldOrder {
  const entry: HeldOrder = {
    ...order,
    id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `held_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    heldAt: new Date().toISOString(),
  };
  const next = [entry, ...getHeldOrders(scope)];
  if (next.length > MAX_HELD_ORDERS) throw new HeldOrdersFullError();
  writeHeldOrders(next, scope);
  return entry;
}

export function loadHeldOrders(scope: string = STORAGE_PREFIX): HeldOrder[] {
  return getHeldOrders(scope);
}

export function removeHeldOrder(id: string, scope: string = STORAGE_PREFIX): HeldOrder[] {
  const next = getHeldOrders(scope).filter((order) => order.id !== id);
  try {
    writeHeldOrders(next, scope);
  } catch (err) {
    console.error("Failed to remove held POS order:", err);
    return getHeldOrders(scope);
  }
  return next;
}

/** BT port wave 8 (posmic's): how many items a held sale holds. */
export function heldItemCount(order: Pick<HeldOrder, "cart">): number {
  return order.cart.reduce((sum, item) => sum + (item.quantity || 0), 0);
}

/** What a held sale came to when it was parked: price times quantity of every line. */
export function heldSubtotal(order: Pick<HeldOrder, "cart">): number {
  return order.cart.reduce((sum, item) => sum + (item.price || 0) * (item.quantity || 0), 0);
}
