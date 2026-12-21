import type { AppliedPromotions } from "@/lib/marketing/promotions/apply-promotions";
import type { POSCartItem, POSCompletedSale, POSCustomer } from "@/lib/pos/pos-types";
import { lineDiscountAmount, lineGrossAmount, lineNetAmount } from "@/lib/pos/sale-math";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { TierView } from "@/lib/loyalty/tier-view";
import type { SaleDueKind } from "@/lib/sales/sale-types";
import type { SaleTotals } from "@/lib/tax/sale-totals";

/**
 * The customer display: a second window the till opens (`/pos/display`), for
 * a screen that faces the customer. It shows the sale as the till prices it —
 * the lines, their quantities, prices and markdowns, the discount, the tax and
 * the total — then what was paid and the change.
 *
 * The till and the display talk over a `BroadcastChannel` named for the
 * register: two windows of the same browser on the same machine. No server
 * sits between them, so the display keeps up while the till is offline, and a
 * window on another device never sees the sale. Client-safe.
 */

/** The display's page; the till adds `?register=<id>`. */
export const CUSTOMER_DISPLAY_PATH = "/pos/display";

export function customerDisplayChannelName(registerId: string): string {
  return `posify:customer-display:${registerId}`;
}

/** The till's one window per register: a second click brings it forward rather than opening another. */
export function customerDisplayWindowName(registerId: string): string {
  return `posify-customer-display-${registerId}`;
}

export interface CustomerDisplayLine {
  id: string;
  name: string;
  variantName?: string;
  image?: string;
  quantity: number;
  /** The unit's decimals, so 0.250 kg reads as 0.25 and 2 pieces as 2. */
  decimals: number;
  unitSymbol?: string;
  /** The price per unit the line is sold at. */
  price: number;
  /** The line's own markdown. */
  discount: number;
  /** Price × quantity, less the markdown. */
  amount: number;
  /** CRM 2 P42: the automatic offer that took `discount` off, by its receipt name. */
  offer?: string;
}

export type CustomerDisplayTaxMode = "added" | "included" | "exempt";

export type CustomerDisplayView =
  | { phase: "idle" }
  | {
      phase: "sale";
      /** The cashier is taking the payment. */
      paying: boolean;
      currency: string;
      customerName: string | null;
      /**
       * CRM D2, P6: their loyalty tier ("Platinum member"); null for none or
       * with loyalty off. Their group never comes here: its name is the
       * business's own word for them.
       */
      customerTier: TierView | null;
      lines: CustomerDisplayLine[];
      units: number;
      /** At shelf prices, before any markdown. */
      subtotal: number;
      lineDiscount: number;
      /** CRM 2 P42: each automatic offer and what it took off (inside `lineDiscount`); absent with none. */
      offers?: Array<{ label: string; amount: number }>;
      discount: number;
      taxMode: CustomerDisplayTaxMode;
      /** Added on top, or the share of the prices that is tax (included); 0 when exempt. */
      tax: number;
      total: number;
    }
  | {
      phase: "paid";
      currency: string;
      total: number;
      payments: Array<{ label: string; amount: number }>;
      change: number;
      due: number;
      dueKind: SaleDueKind | null;
    };

export type CustomerDisplayMessage =
  | { type: "view"; view: CustomerDisplayView }
  /** A display that just opened, asking the till for the sale on it. */
  | { type: "hello" }
  /** The till's window closed or reloaded. */
  | { type: "bye" };

export function isCustomerDisplayMessage(value: unknown): value is CustomerDisplayMessage {
  if (!value || typeof value !== "object") return false;
  const type = (value as { type?: unknown }).type;
  if (type === "hello" || type === "bye") return true;
  const view = (value as { view?: { phase?: unknown } }).view;
  return type === "view" && !!view && (view.phase === "idle" || view.phase === "sale" || view.phase === "paid");
}

export interface CustomerDisplayInput {
  cart: POSCartItem[];
  totals: Pick<SaleTotals, "subtotal" | "lineDiscountTotal" | "discountAmount" | "tax" | "includedTax" | "total">;
  taxMode: CustomerDisplayTaxMode;
  currency: string;
  /** The customer on the sale (never the cashier): the display greets them by name, with their tier. */
  customer: Pick<POSCustomer, "name" | "tier"> | null;
  paying: boolean;
  /** The sale just taken, while its sale-complete screen is up. */
  completed: Pick<POSCompletedSale, "total" | "change" | "due" | "dueKind" | "receipt"> | null;
  /** CRM 2 P42: the automatic offers on the cart, by line (lib/pos/cart-promotions.ts); absent: none. */
  promotions?: AppliedPromotions | null;
}

/** What the customer's screen shows for the till's state. */
export function customerDisplayView(input: CustomerDisplayInput): CustomerDisplayView {
  const { currency } = input;
  if (input.completed) {
    return {
      phase: "paid",
      currency,
      total: input.completed.total,
      payments: input.completed.receipt.payments.map((payment) => ({ label: payment.label, amount: payment.amount })),
      change: input.completed.change,
      due: input.completed.due,
      dueKind: input.completed.dueKind ?? null,
    };
  }
  if (input.cart.length === 0) return { phase: "idle" };
  const lines = input.cart.map<CustomerDisplayLine>((item, index) => {
    const offer = input.promotions?.lines[index] ?? null;
    const discount = offer ? offer.amount : lineDiscountAmount(item, currency);
    return {
      id: item.id,
      name: item.name,
      ...(item.variantName ? { variantName: item.variantName } : {}),
      ...(item.image ? { image: item.image } : {}),
      quantity: item.quantity,
      decimals: item.unit.decimals,
      ...(item.unit.symbol ? { unitSymbol: item.unit.symbol } : {}),
      price: item.price,
      discount,
      amount: offer ? Math.max(0, quantizeToCurrency(lineGrossAmount(item, currency) - offer.amount, currency)) : lineNetAmount(item, currency),
      ...(offer ? { offer: offer.label } : {}),
    };
  });
  const offers = input.promotions?.offers.map((offer) => ({ label: offer.label, amount: offer.amount })) ?? [];
  return {
    phase: "sale",
    paying: input.paying,
    currency,
    customerName: input.customer?.name || null,
    // The tier's name and colour only: nothing else of the customer reaches their screen.
    customerTier: input.customer?.tier ? { name: input.customer.tier.name, colour: input.customer.tier.colour } : null,
    lines,
    units: Math.round(input.cart.reduce((sum, item) => sum + item.quantity, 0) * 1000) / 1000,
    subtotal: input.totals.subtotal,
    lineDiscount: input.totals.lineDiscountTotal,
    ...(offers.length > 0 ? { offers } : {}),
    discount: input.totals.discountAmount,
    taxMode: input.taxMode,
    tax: input.taxMode === "exempt" ? 0 : input.taxMode === "included" ? input.totals.includedTax : input.totals.tax,
    total: input.totals.total,
  };
}

export function formatDisplayQuantity(quantity: number, decimals: number): string {
  return decimals > 0 ? String(Number(quantity.toFixed(decimals))) : String(Math.round(quantity));
}

/**
 * The line that changed since the last view (added, or its quantity or price
 * moved), so the display can bring it into sight; the last line when several did.
 */
export function changedLineId(previous: CustomerDisplayLine[], next: CustomerDisplayLine[]): string | null {
  const before = new Map(previous.map((line) => [line.id, line]));
  let changed: string | null = null;
  for (const line of next) {
    const old = before.get(line.id);
    if (!old || old.quantity !== line.quantity || old.amount !== line.amount) changed = line.id;
  }
  return changed;
}
