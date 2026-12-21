import "server-only";

import { ConflictError } from "@/lib/api/errors";
import { findNamedCustomer, requireCustomerForSale } from "@/lib/customers/customers";
import { roundMoney } from "@/lib/intl/money";
import type { AppliedPromotions } from "@/lib/marketing/promotions/apply-promotions";
import { draftCartOf, draftSaleCustomerId, requireSaleDraft } from "@/lib/sales/sale-drafts";
import { priceSaleLines } from "@/lib/sales/sale-pricing";
import { normalizeRestaurantSettings } from "@/lib/settings/sections/restaurant";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";
import type { SaleTaxExemptionInput } from "@/lib/tax/sale-tax";
import type { SaleTotals } from "@/lib/tax/sale-totals";
import type { TabActor } from "./restaurant-actor";
import { requireTab } from "./tab-store";
import { serviceChargeBase, serviceChargeFigures, serviceChargeLines, serviceChargeRuleOf, type ServiceChargeFigures } from "./service-charge";

/**
 * A tab's bill as the sale will charge it (W5-T1 review): the till's review shows these figures and its payment charges
 * `totals.total`, so what the cashier asks for is what `POST /api/restaurant/tabs/:id/pay` accepts. The till cannot work
 * it out itself: its catalogue may not hold an item on the tab, a combo is taxed part by part, and the tab's customer may
 * be exempt from tax or in an offer.
 *
 * Nothing is worked out here: the tab's lines go through `draftCartOf` and `priceSaleLines` exactly as `createSale` sends
 * them (the prices as taken, `takenEarlier`), held to the sale's own checks: an item no longer sold, or not sold at the
 * branch, refuses the bill in the words the payment would be refused in, so the till never shows a total the sale will not
 * take. It reads only: nothing is claimed, sold or kept, and what the seat may not do alone (`needs`) is the payment's to
 * ask. Cash rounding is the payment's (it depends on the tenders); both sides round `totals.total` with the one
 * `roundSaleForCash`.
 *
 * Whose sale it is follows the sale's one rule (`draftSaleCustomerId`): the customer the till names, a new one named at
 * the counter (the tab's own is then dropped, as the sale drops them), else the tab's. The payment carries
 * `totals.total` back; should the sale still come to another sum (an offer ended in between), it is refused with 409
 * TAB_BILL_STALE and the till reads the bill again.
 */
export interface TabBill {
  tabId: string;
  /** The tab's version these figures are for: the payment names it, and a tab changed since is refused (409), not charged this. */
  version: number;
  currency: string;
  /** The sale's figures (lib/tax/sale-totals.ts), before cash rounding. */
  totals: Pick<SaleTotals, "subtotal" | "lineDiscountTotal" | "discountedSubtotal" | "discountAmount" | "totalDiscount" | "tax" | "includedTax" | "total" | "inclusive" | "exempt">;
  /** The combos' own saving, inside `subtotal` and the line discounts: an offer, not a discount (a combo shows at its own price). */
  comboSaving: number;
  /** The automatic offers that came off, each by name. */
  offers: AppliedPromotions["offers"];
  /**
   * Whose sale it is priced as: the customer asked for, else the tab's; null for a walk-in, and for a new customer named
   * at the counter whom nobody on file matches yet.
   */
  customerId: string | null;
  /** rst-t3 (RST8, D-373): the service charge inside `totals` (a line of the sale): its percent, amount before tax, taxed, waived. */
  serviceCharge: ServiceChargeFigures;
  /** rst-t3 (D-549): the tip percentages the checkout offers (Settings → Restaurant). */
  tipPresets: number[];
}

export interface TabBillInput {
  /** The customer the till names for the sale (a credit sale, a deposit); absent: the tab's, as the sale takes it. */
  customerId?: string | null;
  /**
   * A new customer named at the counter, as the sale's body carries them: the sale finds them by phone or email, else
   * makes them, and is not the tab's own customer's. The bill makes nobody: it prices for whoever is on file for them.
   */
  customer?: { name: string; phone?: string | null; email?: string | null; clientRequestId?: string | null } | null;
  /** Tax-free on request, as the sale's body carries it; who may is the pricing engine's question, as on the sale. */
  taxExempt?: SaleTaxExemptionInput | null;
}

export async function tabBill(actor: Pick<TabActor, "operator">, tabId: string, input: TabBillInput = {}, options: { now?: Date; settings?: ISettingsData } = {}): Promise<TabBill> {
  const tab = await requireTab(actor, tabId);
  if (tab.status !== "open") throw new ConflictError(`This tab is already ${tab.status}`, { status: tab.status });
  const draft = await requireSaleDraft(tab.id);
  // The cart the sale sells: the lines not voided, each at its price as taken (an empty one has nothing to bill: 400).
  const cart = draftCartOf(draft);
  const customerId = draftSaleCustomerId(input, cart.customerId);
  const named = input.customer?.name?.trim() ? input.customer : null;
  const customer = customerId
    ? await requireCustomerForSale(String(customerId))
    : named
      ? await findNamedCustomer({ name: named.name, phone: named.phone || undefined, email: named.email || undefined, clientRequestId: named.clientRequestId || undefined })
      : null;
  const settings = options.settings ?? (await getSettingsLean());
  const now = options.now ?? new Date();
  const price = (lines: typeof cart.lines, quotedPrices: Map<number, number>) =>
    priceSaleLines({
      channel: "pos",
      locationId: draft.locationId,
      customer,
      lines,
      quotedPrices,
      takenEarlier: true,
      taxExempt: input.taxExempt ?? null,
      operator: actor.operator,
      settings,
      now,
    });
  let priced = await price(cart.lines, cart.quotedPrices);
  // rst-t3: the service charge on the bill after its discounts, then the bill again with its line (as the sale sells it).
  const serviceCharge = serviceChargeFigures(await serviceChargeRuleOf(tab, settings), serviceChargeBase(priced.totals), priced.currency);
  const extra = await serviceChargeLines(serviceCharge);
  if (extra.length > 0) {
    const quoted = new Map(cart.quotedPrices);
    extra.forEach((entry, index) => quoted.set(cart.lines.length + index, entry.price));
    priced = await price([...cart.lines, ...extra.map((entry) => entry.line)], quoted);
  }
  const { subtotal, lineDiscountTotal, discountedSubtotal, discountAmount, totalDiscount, tax, includedTax, total, inclusive, exempt } = priced.totals;
  return {
    tabId: draft._id,
    version: draft.version,
    currency: priced.currency,
    totals: { subtotal, lineDiscountTotal, discountedSubtotal, discountAmount, totalDiscount, tax, includedTax, total, inclusive, exempt },
    comboSaving: roundMoney(priced.comboSaving),
    offers: priced.promotions?.offers ?? [],
    customerId: customer?.id ?? null,
    serviceCharge,
    tipPresets: normalizeRestaurantSettings(settings.restaurant).tipPresets,
  };
}
