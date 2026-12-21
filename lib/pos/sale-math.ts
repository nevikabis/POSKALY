import { quantizeToCurrency, roundMoney } from "@/lib/intl/money";
import { hardwareSaleLineOf } from "@/lib/invoice-charges/till-lines";
import { promotionLineDiscount, type PromotionCartLine, type PromotionLine } from "@/lib/marketing/promotions/apply-promotions";
import { warrantyUntil } from "@/lib/inventory/serial-rules";
import { comboCartPricing } from "@/lib/pos/combo-cart";
import type { POSPromotionsCatalog } from "@/lib/pos/offline-catalog";
import { nameWithModifiers, nameWithProvider, type POSCartItem, type POSTenderDraft } from "@/lib/pos/pos-types";
import type { ReceiptLineInput } from "@/lib/pos/receipt-figures";
import { roundSaleForCash } from "@/lib/sales/sale-rounding";
import type { TenderKindMeta } from "@/lib/sales/tender-kinds";
import type { CashRounding } from "@/lib/settings/sections/tenders";
import { computeLineDiscountAmount, computeSaleTotals, type SaleItemInput, type SaleTotals } from "@/lib/tax/sale-totals";
import type { TaxRoundingMode } from "@/lib/tax/tax-constants";
// Posmic CG-37 (D-490): a pack's line in the base unit, as createSale keeps it (till-core).
import { packSaleLine } from "@/lib/till-core/pack-units";
import { packLineName } from "@/lib/pack-units/pack-unit-rules";
import type { TaxTablesSnapshot } from "@/lib/tax/tax-data";
import type { ResolvedTaxGroup } from "@/lib/tax/tax-groups";
import { taxGroupAt } from "@/lib/tax/tax-schedule";

/**
 * The till's arithmetic, with the server's own functions (M1's
 * `computeSaleTotals`, T1's `roundSaleForCash`): what the cashier sees is
 * what the sale will store. Client-safe.
 */

export interface POSSaleDiscount {
  type: "percent" | "amount";
  value: number;
  reason?: string;
  note?: string;
}

export interface CartTotalsInput {
  cart: POSCartItem[];
  discount: POSSaleDiscount | null;
  taxExempt: boolean;
  tax: Pick<TaxTablesSnapshot, "groups" | "pricesIncludeTax" | "rounding">;
  currency: string;
  /** The moment priced at (a rate change set ahead may have started); now when absent. */
  at?: Date;
  /**
   * The seat holds `pos.combo_discount` (docs/COMBO_PLAN.md P12): the sale discount is shared onto
   * combos' parts too. Without it, as the server does, combos take none of it.
   */
  comboDiscount?: boolean;
  /** CRM 2 P39: by cart line, the offer `applyPromotions` worked in (`cartPromotionLines` feeds it); absent: none. */
  promotions?: ReadonlyArray<PromotionLine | null> | null;
}

/** The till's totals, the server's way, and the combos' own saving inside them. */
export type CartTotals = SaleTotals & {
  /**
   * The combos' saving (their parts bought separately − their price): in `subtotal` and in the
   * line discounts, as the sale stores it, but an offer, not a discount. The till shows a combo
   * at its own price, so its figures take this out of both.
   */
  comboSaving: number;
};

/**
 * The snapshot's groups by id, as charged at `at`: a rate change set ahead
 * starts by the till's own clock, offline too (lib/tax/tax-schedule.ts).
 */
export function taxGroupsById(tax: Pick<TaxTablesSnapshot, "groups">, at: Date = new Date()): Map<string, ResolvedTaxGroup> {
  return new Map(tax.groups.map((group) => [group.id, taxGroupAt(group, at)]));
}

/** A line's own markdown; on a combo, the discount given on top of its price (its saving is no markdown). */
export function lineDiscountAmount(item: POSCartItem, currency: string): number {
  if (item.combo) return comboCartPricing(item, currency)?.extra ?? 0;
  return computeLineDiscountAmount(item.price, item.quantity, item.lineDiscount ?? null, currency);
}

/** The line before its own markdown: price × quantity, or what the combos cost. */
export function lineGrossAmount(item: POSCartItem, currency: string): number {
  if (item.combo) return comboCartPricing(item, currency)?.total ?? 0;
  return quantizeToCurrency(item.price * item.quantity, currency);
}

/** What the line comes to after its own markdown. */
export function lineNetAmount(item: POSCartItem, currency: string): number {
  return Math.max(0, quantizeToCurrency(lineGrossAmount(item, currency) - lineDiscountAmount(item, currency), currency));
}

/**
 * The cart as the server's `createSale` sees it: one line per cart line, a
 * combo one line per part (lib/sales/combo-lines.ts) at the part's own price
 * and tax group, its share of the saving and of any discount on top as an
 * amount off (source "combo").
 */
export function cartSaleItems(
  cart: POSCartItem[],
  options: { groups: Map<string, ResolvedTaxGroup>; currency: string; comboDiscount?: boolean; promotions?: ReadonlyArray<PromotionLine | null> | null },
): SaleItemInput[] {
  const groupOf = (chargeTax: boolean, taxGroupId: string | null) => (chargeTax && taxGroupId ? (options.groups.get(taxGroupId) ?? null) : null);
  return cart.flatMap((item, index): SaleItemInput[] => {
    const pricing = item.combo ? comboCartPricing(item, options.currency) : null;
    if (!item.combo || !pricing) {
      // An offer sits only on a line the cashier did not discount: `applyPromotions` judged that, as for createSale.
      const offer = options.promotions?.[index];
      const lineDiscount = offer ? promotionLineDiscount(offer) : (item.lineDiscount ?? null);
      // Posmic CG-37 (D-490): a pack's line is worked out as the server stores it: packs × factor at its price ÷ factor.
      const base = item.pack ? packSaleLine(item.quantity, item.price, item.pack.factor) : { price: item.price, quantity: item.quantity };
      return [{ price: base.price, quantity: base.quantity, lineDiscount, group: groupOf(item.chargeTax, item.taxGroupId) }];
    }
    return item.combo.items.map((part, index): SaleItemInput => {
      const priced = pricing.parts[index]!;
      const off = Math.round((priced.saving + priced.extra) * 1e6) / 1e6;
      return {
        price: part.price,
        quantity: priced.qty,
        lineDiscount: off > 0 ? { type: "amount", value: off, source: "combo", ...(priced.extra > 0 ? { extra: priced.extra } : {}) } : null,
        group: groupOf(part.chargeTax, part.taxGroupId),
        ...(options.comboDiscount ? {} : { takesSaleDiscount: false }),
      };
    });
  });
}

export function cartTotals(input: CartTotalsInput): CartTotals {
  const groups = taxGroupsById(input.tax, input.at);
  const comboSaving = roundMoney(input.cart.reduce((sum, item) => sum + (item.combo ? (comboCartPricing(item, input.currency)?.saving ?? 0) : 0), 0));
  const totals = computeSaleTotals({
    items: cartSaleItems(input.cart, { groups, currency: input.currency, comboDiscount: input.comboDiscount, promotions: input.promotions }),
    discount: input.discount ? { type: input.discount.type, value: input.discount.value } : null,
    pricesIncludeTax: input.tax.pricesIncludeTax,
    exempt: input.taxExempt,
    rounding: input.tax.rounding as TaxRoundingMode,
    currency: input.currency,
  });
  return { ...totals, comboSaving };
}

/**
 * CRM 2 P39: the cart as `applyPromotions` reads it, one line per cart line, as the server's
 * `priceSaleLines` reads the sale's: the category and brand from the till's offer catalogue
 * (`POSPromotionsCatalog.items`, lib/pos/offline-catalog.ts), a combo as one line that takes none.
 */
export function cartPromotionLines(cart: POSCartItem[], items: POSPromotionsCatalog["items"]): PromotionCartLine[] {
  return cart.map((item) => ({
    productId: item.productId,
    categoryIds: items[item.productId]?.categoryIds ?? null,
    brandId: items[item.productId]?.brandId ?? null,
    price: item.price,
    qty: item.quantity,
    kind: item.kind,
    combo: Boolean(item.combo),
    lineDiscount: item.lineDiscount ?? null,
  }));
}

/** Whether a sale discount has a line to land on: without `pos.combo_discount` a sale of combos alone takes none (P12). */
export function saleDiscountHasRoom(cart: ReadonlyArray<Pick<POSCartItem, "combo">>, comboDiscount: boolean): boolean {
  return comboDiscount || cart.some((item) => !item.combo);
}

/** The total the tenders must pay, after cash rounding on the cash part. */
export function roundedTotal(params: {
  exactTotal: number;
  tenders: POSTenderDraft[];
  kinds: TenderKindMeta[];
  rounding: CashRounding;
  currency: string;
  allowPartial: boolean;
}) {
  const cashKinds = new Set(params.kinds.filter((kind) => kind.cash).map((kind) => kind.kind));
  const hasCash = params.tenders.some((tender) => cashKinds.has(tender.kind));
  const nonCashPaid = quantizeToCurrency(
    params.tenders.filter((tender) => !cashKinds.has(tender.kind)).reduce((sum, tender) => sum + (Number(tender.amount) || 0), 0),
    params.currency,
  );
  return roundSaleForCash({ exactTotal: params.exactTotal, nonCashPaid, hasCash: hasCash && !params.allowPartial, rounding: params.rounding, currency: params.currency });
}

export function sumTenders(tenders: ReadonlyArray<{ amount: number }>, currency: string): number {
  return quantizeToCurrency(tenders.reduce((sum, tender) => sum + (Number(tender.amount) || 0), 0), currency);
}

export function remainingAfterTenders(total: number, tenders: ReadonlyArray<{ amount: number }>, currency: string): number {
  return Math.max(0, quantizeToCurrency(total - sumTenders(tenders, currency), currency));
}

/**
 * The cart's lines as the sale's request sends them (POST /api/pos/sales, and the offline queue,
 * which replays it verbatim). A gift card line carries the amount chosen at the counter (L1); a
 * typed price goes only when it differs from the catalogue's; a combo never carries one (P7), and
 * names what it held when sold (P14): the server sells it as it holds it now and notes a change.
 */
export function saleLinesFromCart(cart: POSCartItem[]) {
  return cart.map((item) => ({
    productId: item.productId,
    variantId: item.variantId ?? null,
    // Posmic CG-37 (D-490): a pack's line names its pack; `qty` and a typed `price` are the pack's.
    ...(item.pack ? { packUnitId: item.pack.id } : {}),
    qty: item.quantity,
    price: !item.combo && (item.kind === "gift_card" || item.price !== item.listPrice) ? item.price : null,
    lineDiscount: item.lineDiscount ? { type: item.lineDiscount.type, value: item.lineDiscount.value } : null,
    note: item.lineNote || null,
    // Who did a service (the cart's "Stylist").
    ...(item.kind === "service" && item.employeeId ? { providerEmployeeId: item.employeeId } : {}),
    // rst-t1: a restaurant line's options by id; the server prices them.
    ...(item.modifiers?.length ? { modifiers: item.modifiers.map((modifier) => ({ optionId: modifier.optionId })) } : {}),
    ...(item.giftCard ? { giftCard: { reloadCardId: item.giftCard.reloadCardId ?? null, recipientEmail: item.giftCard.recipientEmail ?? null } } : {}),
    ...(item.combo ? { combo: { items: item.combo.items.map((part) => ({ productId: part.productId, variantId: part.variantId, qty: part.qty })) } } : {}),
    // CRM 2 P36: the serial of each unit sold.
    ...(item.serials?.length ? { serials: [...item.serials] } : {}),
    // BT port wave 6: a package use rides on the line.
    ...(item.packageUse ? { packageUse: { ...item.packageUse } } : {}),
    // BT port wave 1 (grocery weights): gross and tare beside the net quantity.
    ...(item.weight && Math.abs(item.weight.gross - item.weight.tare - item.quantity) < 1e-9 ? { weight: { ...item.weight } } : {}),
    // BT port wave 2 (hardware): a charge's price and code, a pieced line's pieces.
    ...hardwareSaleLineOf(item),
  }));
}

/**
 * The receipt's lines from the cart: shelf prices, as the customer saw them,
 * and each line's own markdown (lib/pos/receipt-figures.ts prints price ×
 * quantity and counts the markdown once, in the Discount).
 */
/** Who did a cart's services, for the receipt's "Stylist: <name>" (the snapshot's list, and the label's words). */
export interface ReceiptStylists {
  stylists?: ReadonlyArray<{ employeeId: string; name: string }>;
  label?: string;
}

export function receiptLinesFromCart(cart: POSCartItem[], currency: string, soldDay?: string, people: ReceiptStylists = {}): ReceiptLineInput[] {
  const stylistOf = (item: POSCartItem) => (item.kind === "service" && item.employeeId ? people.stylists?.find((stylist) => stylist.employeeId === item.employeeId) ?? null : null);
  return cart.map((item) => {
    const discount = lineDiscountAmount(item, currency);
    const pricing = item.combo ? comboCartPricing(item, currency) : null;
    if (item.combo && pricing) {
      // P9: the combo at its own price, what is in the bag under it; its saving is no markdown.
      return {
        name: item.name,
        quantity: item.quantity,
        unit: "",
        price: quantizeToCurrency(pricing.total / Math.max(1, item.quantity), currency),
        amount: pricing.total,
        offer: pricing.saving,
        ...(discount > 0 ? { discount } : {}),
        parts: item.combo.items.map((part, index) => ({ name: part.name, quantity: pricing.parts[index]!.qty, unit: part.unit.decimals > 0 ? part.unit.symbol : "" })),
      };
    }
    return {
      // Posmic CG-37 (D-490): a pack prints its name; its quantity and price are the pack's. And a service's stylist under it.
      name: nameWithProvider(packLineName(nameWithModifiers(item.variantName ? `${item.name} ${item.variantName}` : item.name, item.modifiers), item.pack), stylistOf(item), people.label),
      quantity: item.quantity,
      unit: item.pack ? "" : item.unit.symbol,
      price: item.price,
      ...(discount > 0 ? { discount } : {}),
      // CRM 2 P37: the units by serial, with the warranty's last day from the sale's day (`soldDay`).
      ...(item.serials?.length
        ? { serials: item.serials.map((serial) => ({ serial, warrantyUntil: soldDay ? warrantyUntil(soldDay, item.warrantyMonths) : null })) }
        : {}),
    };
  });
}
