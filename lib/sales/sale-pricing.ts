import "server-only";

import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { discountPercentOf, effectiveTillLimits, priceChangePercent, saleApprovalNeeds, type ApprovalNeed, type TillSeat } from "@/lib/access/role-limits";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import type { CustomerSaleView } from "@/lib/customers/customer-types";
import { customerPriceOf, customerPricingOf, type CustomerPriceSource } from "@/lib/customers/group-pricing";
import { MAX_GIFT_CARDS_PER_SALE } from "@/lib/gift-cards/gift-card-rules";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { assertCouponsOn } from "@/lib/marketing/coupon-switch";
import { CouponRefusedError } from "@/lib/marketing/coupons/coupon-rules";
import { couponForSale, type CouponForSale } from "@/lib/marketing/coupons/coupons";
import {
  couponSaleItems,
  priceSaleLines as applySalePromotions,
  promotionSavingOf,
  unpromotedCouponBase,
} from "@/lib/marketing/promotions/sale-promotions";
import type { AppliedPromotions } from "@/lib/marketing/promotions/apply-promotions";
import type { PosOperator } from "@/lib/pos/operator";
import { tillSeatAt } from "@/lib/pos/till-limits";
import { readSellableItems, type SellableItem } from "@/lib/products/product-read";
import { expandComboLines, type ComboSale } from "@/lib/sales/combo-lines";
import { chooseLineModifiers, modifiedUnitPrice, type ChosenModifier, type LineModifierCatalog } from "@/lib/restaurant/line-modifiers";
import { MAX_SALE_LINES, type SaleChannel } from "@/lib/sales/sale-types";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import type { ISettingsData } from "@/lib/settings/settings-types";
import {
  computeLineDiscountAmount,
  computeSaleTotals,
  givenLineDiscount,
  saleHasDiscount,
  storedNetSale,
  type SaleItemInput,
  type SaleLineDiscount,
  type SaleTotals,
} from "@/lib/tax/sale-totals";
import { resolveSaleTaxExemption, type SaleTaxExemption, type SaleTaxExemptionInput } from "@/lib/tax/sale-tax";
import { readTaxSettings } from "@/lib/tax/tax-settings";
import { loadTaxTables, resolveProductTaxGroups } from "@/lib/tax/tax-data";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { lineApprovalNeeds, resolveLinePrices } from "@/lib/sales/sale-hooks";
// Posmic CG-37 (D-490): a line sold in a pack (a carton of 24): priced per pack, kept in the base unit.
import { packBaseQty, packUnitPrice } from "@/lib/till-core/pack-units";
import { linePackOf, packedQuantity, perBase, salePacksOf } from "@/lib/pack-units/pack-unit-lines";
import type { LinePack } from "@/lib/pack-units/pack-unit-rules";

/**
 * The one pricing engine (docs/QUOTATION_PLAN.md §4.1): createSale's steps
 * 4–6 and 5b, lifted out whole so a sale, the back-office form's total
 * (lib/sales/sale-quote.ts) and a quotation price the same lines the same
 * way. In order:
 *  4. The lines, priced on the server at the branch: the catalogue price, a
 *     customer group's price (lib/customers/group-pricing.ts), a typed price
 *     (`pos.price_override`, asked for at 5b), a gift card at its value, a
 *     combo broken into its parts (lib/sales/combo-lines.ts).
 *  5. Discounts: their shape, then the seat's keys and limits at the branch.
 *  5a. A coupon (CRM §4.10): its refusals, then `couponForSale` on what it
 *     comes off; its discount takes the sale discount's place. Its use is
 *     taken by createSale, in the sale's transaction.
 *  6. Tax and totals (lib/tax/sale-totals.ts), stored net when prices include tax.
 *  5b. What the seat may not do alone (`saleApprovalNeeds`): the caller asks
 *     for a PIN (the till) or refuses (the back office, a quotation).
 *
 * `preview` is the form's total: it refuses nothing a sale would refuse for
 * an item, a quantity or a right (createSale checks those on save) and reads
 * no seat, so it answers no needs.
 */

/** A cart line as priced: createSale's `CreateSaleLineInput`. */
export interface PriceSaleLineInput {
  productId: string;
  variantId?: string | null;
  /**
   * Posmic CG-37 (D-490): sold in this pack of the item (`product_units`): `qty` counts packs and a typed `price` is one
   * pack's. The line is priced per pack (its own price, else the item's price for the customer × factor) and kept in the base
   * unit (packs × factor, the pack's price ÷ factor), its pack beside it.
   */
  packUnitId?: string | null;
  qty: number;
  /** A price typed over the catalogue's. */
  price?: number | null;
  lineDiscount?: { type: "percent" | "amount"; value: number } | null;
  note?: string | null;
  giftCard?: { reloadCardId?: string | null; recipientEmail?: string | null } | null;
  combo?: { items?: Array<{ productId: string; variantId?: string | null; qty: number }> | null } | null;
  /** rst-t1 (RST2, D-326): a restaurant line's options by id; priced and checked here when `lineModifiers` is given. */
  modifiers?: Array<{ optionId: string }> | null;
}

export interface SaleDiscountRequest {
  type: "percent" | "amount";
  value: number;
  reason?: string | null;
  note?: string | null;
}

/** Where a line's price came from: the catalogue (list or a group's), a quotation's, or typed. */
export type LinePriceSource = CustomerPriceSource | "quoted" | "typed";

/** A cart line priced; a combo's price is its parts' (`combos`), 0 here. */
export interface PricedCartLine<L extends PriceSaleLineInput = PriceSaleLineInput> {
  item: SellableItem;
  line: L;
  price: number;
  source: LinePriceSource;
  priceListId?: string;
  /** rst-t1: the options as sold (their changes are in `price`). */
  modifiers?: ChosenModifier[];
  /** Posmic CG-37 (D-490): sold in a pack; `line.qty` and `price` are the base unit's. */
  pack?: LinePack;
}

/**
 * One line of the sale as written: a cart line, or one part of a combo rung up on one. The ledger,
 * the tax and the record see these; `cartIndex` says which cart line it came from.
 */
export interface SoldLine<L extends PriceSaleLineInput = PriceSaleLineInput> {
  cartIndex: number;
  item: SellableItem;
  /** The cart line (a combo's line for its parts). */
  line: L;
  price: number;
  qty: number;
  lineDiscount: SaleLineDiscount | null;
  note?: string | null;
  /** A combo's part: the combo, and the units of the part in one. */
  combo?: ComboSale;
  qtyEach?: number;
  /** rst-t1: the cart line's options as sold. */
  modifiers?: ChosenModifier[];
  /** Posmic CG-37 (D-490): sold in a pack; `qty` and `price` are the base unit's. */
  pack?: LinePack;
}

export interface PriceSaleLinesParams<L extends PriceSaleLineInput = PriceSaleLineInput> {
  channel: SaleChannel;
  locationId: string;
  customer: CustomerSaleView | null;
  lines: readonly L[];
  discount?: SaleDiscountRequest | null;
  lineTaxGroups?: ReadonlyMap<number, string | null>;
  taxExempt?: SaleTaxExemptionInput | null;
  /** Whose keys and limits the discounts and typed prices are measured against. */
  operator: Pick<PosOperator, "id" | "isOwner" | "permissions">;
  settings: ISettingsData;
  now: Date;
  /**
   * A sale from the till's offline queue, its pass good or not (lib/pos/offline-pass.ts): held to every
   * check of a sale rung up online, but it takes no coupon, which the till could not check.
   */
  offlineClaim?: boolean;
  /** The sale time the offline pass vouched for: its tax rates and its business day. */
  offlineSoldAt?: Date;
  onCredit?: boolean;
  /**
   * A quotation's prices by cart index (§4.4): each takes the catalogue price's place, as a group
   * price does, so it is no override (lib/sales/quotations/quotation-convert.ts).
   */
  quotedPrices?: ReadonlyMap<number, number> | null;
  /** rst-t1: the restaurant's modifier groups for the lines: a required group is enforced (not on an offline replay) and the options priced. */
  lineModifiers?: LineModifierCatalog | null;
  warrantyJob?: boolean;
  /**
   * The lines are an order's, taken before the sale (a restaurant tab, lib/sales/sale-drafts.ts): an item no longer
   * sold, or a combo whose price changed since, is refused with what to do about it on the order.
   */
  takenEarlier?: boolean;
  /**
   * The quotation's own discounts (P8): the cart lines (by index) whose discount is the quote's, and
   * whether the sale discount is. They were within someone's limits when it was saved (P7), so they
   * ask for no key or limit again; any other discount is measured as on any sale.
   */
  quotedDiscounts?: { lines: ReadonlySet<number>; sale: boolean } | null;
  /** CRM §4.10: a coupon's code; `lookupActorId` is whose misses a code that matches nothing counts against. */
  coupon?: { code: string; lookupActorId?: string | null } | null;
  preview?: boolean;
}

export interface PricedSale<L extends PriceSaleLineInput = PriceSaleLineInput> {
  currency: string;
  items: SellableItem[];
  priced: PricedCartLine<L>[];
  combos: Map<number, ComboSale>;
  sold: SoldLine<L>[];
  /** The sale discount asked for (value > 0), as given. */
  discount: SaleDiscountRequest | null;
  hasDiscount: boolean;
  /** The largest move of a typed price, in percent; null when none was typed. */
  priceChange: number | null;
  taxExemption: SaleTaxExemption | null;
  saleItems: SaleItemInput[];
  totals: SaleTotals;
  stored: ReturnType<typeof storedNetSale>;
  /** The combos' own saving: an offer, no discount. */
  comboSaving: number;
  /** What the seat may not do alone; empty for a preview. */
  needs: ApprovalNeed[];
  /** CRM §4.10: the coupon as checked, and what it came off (the lines after their own discounts, a combo's parts left out). */
  coupon: CouponForSale | null;
  couponBase: number;
  /** CRM 2 P42: automatic offers applied to the priced lines, if any. */
  promotions: AppliedPromotions | null;
  /** CRM 2 D7: a coupon kept off promotion lines is rechecked against this base. */
  unpromotedCouponBase: number | undefined;
}

export async function priceSaleLines<L extends PriceSaleLineInput>(params: PriceSaleLinesParams<L>): Promise<PricedSale<L>> {
  const { channel, locationId, customer, lines, operator, settings, now } = params;
  const offlineClaim = Boolean(params.offlineClaim);
  const strict = !params.preview;
  const pos = normalizePosSettings(settings.pos);
  const currency = settings.general?.defaultCurrency || "USD";

  // 4. The lines, priced on the server. An offline sale is taxed at the rates in force when it was
  // rung up (a rate change set ahead may have started since), as the till charged it.
  const tables = await loadTaxTables(params.offlineSoldAt);
  const items = await readSellableItems(
    lines.map((line) => ({ productId: String(line.productId ?? "").trim(), variantId: line.variantId || null })),
    { locationId, tables },
  );
  // Posmic CG-37 (D-490): the packs the lines are sold in (a stock item's only); an offline sale or a preview takes a pack
  // since taken off the tills while it exists. Each line's base quantity: packs × factor, checked against both units.
  const packs = await salePacksOf(lines, items, { offlineReplay: offlineClaim || !strict || Boolean(params.takenEarlier) });
  const baseQtys = lines.map((line, index) => {
    const pack = packs[index] ?? null;
    if (!pack) return line.qty;
    const item = items[index]!;
    return strict ? packedQuantity(line.qty, pack, item.unit.decimals, `lines.${index}.qty`, item.unit.symbol) : packBaseQty(line.qty, pack.factor);
  });
  // Roles review 10/11: the largest move of a typed price, in percent; the key and the limit are asked for at 5.
  let priceChange: number | null = null;
  // The customer's group prices the lines (lib/customers/group-pricing.ts): their catalogue price, not a
  // discount (no `pos.discount`, outside the cap). A till sending it is no override. An offline till sends
  // no price for a line it did not override, so a group price that changed while it was offline is
  // charged as it stands now, as a catalogue price that changed is.
  const customerPricing = customerPricingOf(customer);
  // BT port wave 2: a module's own prices by cart index (price lists; a typed charge's amount), each in the catalogue
  // price's place as a quotation's is (lib/sales/sale-hooks.ts `registerLinePricing`).
  const linePricingContext = {
    channel,
    locationId,
    customerId: customer?.id ?? null,
    groupId: customer?.groupId ?? null,
    currency,
    now: params.offlineSoldAt ?? now,
    timeZone: resolveTimeZone(settings.general?.timezone),
    preview: !strict,
    offlineReplay: offlineClaim,
    lines: lines.map((line, index) => ({
      index,
      productId: items[index]!.productId,
      variantId: items[index]!.variantId ?? null,
      qty: baseQtys[index]!,
      kind: items[index]!.kind,
      basePrice: Number(items[index]!.price),
      sentPrice: line.price === undefined || line.price === null ? null : packs[index] ? perBase(Number(line.price), packs[index]!) : Number(line.price),
      groupPrices: (items[index]!.groupPrices ?? null) as Array<{ groupId: string; price: number }> | null,
      packageUse: (line as { packageUse?: { packageId: string } | null }).packageUse ?? null,
      // Posmic CG-37 (D-490): a pack's line, for a module that prices packs (a customer contract's pack line).
      ...(packs[index] ? { pack: { id: packs[index]!.packUnitId, factor: packs[index]!.factor, price: packs[index]!.price }, packQty: line.qty } : {}),
    })),
  };
  const hookPrices = await resolveLinePrices(linePricingContext);
  const priced = lines.map((line, index): PricedCartLine<L> => {
    const item = items[index]!;
    if (strict) {
      if (item.status !== "active") {
        throw new ValidationError(params.takenEarlier ? `${item.name} is no longer sold since it was added: void it, then pay the rest` : `${item.name} is no longer sold`);
      }
      // Not on this branch's list (lib/products/branch-catalog.ts): refused offline as online (the till's review list).
      if (item.soldHere === false) throw new ValidationError(`${item.name} is not sold at this branch`);
      if (!packs[index] && !isValidQuantity(line.qty, item.unit.decimals)) {
        throw new ValidationError(
          item.unit.decimals > 0
            ? `${item.name}: the quantity must fit ${item.unit.decimals} decimals of ${item.unit.symbol}`
            : `${item.name}: the quantity must be a positive whole number`,
        );
      }
    }
    // A combo is priced from its parts below (expandComboLines), at its own price: no group price, no typed one.
    if (item.kind === "combo") {
      if (strict && line.lineDiscount && (typeof line.lineDiscount.value !== "number" || line.lineDiscount.value < 0)) {
        throw new ValidationError("Line discount must not be negative");
      }
      return { item, line, price: 0, source: "list" };
    }
    const listed = customerPriceOf({ listPrice: item.price, kind: item.kind, groupPrices: item.groupPrices, pricing: customerPricing, currency });
    const hookPrice = hookPrices.get(index);
    const quotedPrice = params.quotedPrices?.get(index);
    const quoted = item.kind === "gift_card" ? undefined : quotedPrice ?? hookPrice?.price;
    const chosen = params.lineModifiers ? chooseLineModifiers(params.lineModifiers, line, item, { strict: strict && !offlineClaim }).chosen : [];
    // Posmic CG-37 (D-490): a pack at its own price, else the item's price for the customer here × factor (till-core).
    const pack = packs[index] ?? null;
    const unitPriceNow = quoted ?? listed.price;
    const listedNow = pack ? packUnitPrice(unitPriceNow, pack.factor, quoted === undefined ? pack.price : null, currency) : unitPriceNow;
    const customerPrice = chosen.length ? modifiedUnitPrice(listedNow, chosen.map((choice) => choice.priceDelta), currency) : listedNow;
    let price = customerPrice;
    let source: LinePriceSource = quoted !== undefined ? "quoted" : listed.source;
    const typed = line.price !== undefined && line.price !== null;
    if (item.kind === "gift_card") {
      if (strict) {
        if (channel !== "pos") throw new ValidationError("Gift cards are sold at the POS");
        if (!hasPermission(operator.permissions, "gift_cards.sell")) throw new AuthorizationError("You cannot sell gift cards");
      }
      if (strict || typed) price = quantizeToCurrency(Number(line.price ?? item.price), currency);
      if (strict) {
        if (!Number.isFinite(price) || price <= 0) throw new ValidationError("Enter the amount for the gift card");
        if (line.lineDiscount) throw new ValidationError("A gift card is sold at its value: no discount");
      }
    } else if (typed && (strict ? Number(line.price) !== customerPrice : Number.isFinite(Number(line.price)))) {
      price = quantizeToCurrency(Number(line.price), currency);
      if (strict && (!Number.isFinite(price) || price < 0)) throw new ValidationError(`${item.name}: enter a valid price`);
      priceChange = Math.max(priceChange ?? 0, priceChangePercent(customerPrice, price));
      source = "typed";
    }
    if (strict) {
      if (line.lineDiscount && item.kind === "gift_card") throw new ValidationError("A gift card is sold at its value: no discount");
      if (line.lineDiscount && (typeof line.lineDiscount.value !== "number" || line.lineDiscount.value < 0)) {
        throw new ValidationError("Line discount must not be negative");
      }
    }
    const priceListId = source === "quoted" && quotedPrice === undefined ? hookPrice?.priceListId : undefined;
    // Posmic CG-37 (D-490): from here on the line is the base unit's: packs × factor at the pack's price ÷ factor.
    if (pack) {
      return { item, line: { ...line, qty: baseQtys[index]! }, price: perBase(price, pack), source, priceListId, ...(chosen.length ? { modifiers: chosen } : {}), pack: linePackOf(pack, line.qty) };
    }
    return { item, line, price, source, priceListId, ...(chosen.length ? { modifiers: chosen } : {}) };
  });
  // A combo is sold as its parts (docs/COMBO_PLAN.md §4.4): one ordinary line each, in the cart's order,
  // priced from the parts at this branch. Every other line is the cart's own.
  const combos = await expandComboLines(
    priced.map(({ item, line }) => ({ item, qty: line.qty, price: line.price, lineDiscount: line.lineDiscount, sentItems: line.combo?.items })),
    { locationId, tables, currency, offlineReplay: offlineClaim, takenEarlier: Boolean(params.takenEarlier) },
  );
  const sold: SoldLine<L>[] = priced.flatMap(({ item, line, price, modifiers, pack }, cartIndex): SoldLine<L>[] => {
    const combo = combos.get(cartIndex);
    if (!combo) return [{ cartIndex, item, line, price, qty: line.qty, lineDiscount: line.lineDiscount ?? null, note: line.note, ...(modifiers ? { modifiers } : {}), ...(pack ? { pack } : {}) }];
    return combo.parts.map((part, index) => ({
      cartIndex,
      item: part.item,
      line,
      price: part.price,
      qty: part.qty,
      lineDiscount: part.lineDiscount,
      // The combo line's note sits on its first part.
      note: index === 0 ? line.note : null,
      combo,
      qtyEach: part.qtyEach,
    }));
  });
  if (strict) {
    if (sold.length > MAX_SALE_LINES) throw new ValidationError(`A sale holds at most ${MAX_SALE_LINES} lines, a combo's items counted`);
    // L1: each new card is minted one by one inside the sale's transaction; refused here, before a number is taken.
    const giftCardsSold = priced.reduce(
      (sum, { item, line }) => sum + (item.kind === "gift_card" && !(line.giftCard?.reloadCardId && isValidId(line.giftCard.reloadCardId)) ? line.qty : 0),
      0,
    );
    if (giftCardsSold > MAX_GIFT_CARDS_PER_SALE) throw new ValidationError(`A sale sells at most ${MAX_GIFT_CARDS_PER_SALE} gift cards`);
  }

  // 5. Discounts: who may, and how much.
  const discountInput = params.discount && params.discount.value > 0 ? params.discount : null;
  // A sale-wide discount would be shared onto a gift card line, which is sold at its value.
  if (discountInput && priced.some(({ item }) => item.kind === "gift_card")) {
    throw new ValidationError("A sale with a gift card cannot take a sale discount: discount the other lines, or sell the gift card on its own");
  }
  if (discountInput && discountInput.value < 0) throw new ValidationError("Discount must not be negative");
  // A combo's own saving is an offer, not a discount; one given on top of it is (P12).
  const hasDiscount = saleHasDiscount({
    items: sold.map(({ lineDiscount }) => ({ lineDiscount })),
    discount: discountInput,
  });
  // Who may, and how much, is asked for with the totals below (roles review 10/11).
  const quoted = params.quotedDiscounts ?? null;
  if (strict && hasDiscount && discountInput && !quoted?.sale && !String(discountInput.reason || "").trim()) throw new ValidationError("Choose a reason for the discount");
  // The seat's keys and limits at this branch: a sale discount reaches a combo's parts only with `pos.combo_discount` (P12),
  // or when it is a quotation's, spread as it was quoted.
  const seat: TillSeat =
    strict && (hasDiscount || priceChange !== null)
      ? await tillSeatAt(operator, locationId, pos)
      : { isOwner: operator.isOwner, permissions: operator.permissions, limits: effectiveTillLimits(null, pos) };
  const mayDiscountCombos = seat.isOwner || hasPermission(seat.permissions, "pos.combo_discount") || Boolean(quoted?.sale);
  if (strict && discountInput && combos.size > 0 && !mayDiscountCombos && sold.every((entry) => entry.combo)) {
    throw new ValidationError("A sale of combos alone takes no sale discount without the right to discount a combo");
  }
  // 5a. A coupon (CRM §4.10): a sale discount its code unlocks, outside `pos.discount` and the cap (someone
  // with `marketing.coupons` set its rules). Online only, never with a typed sale discount or a gift card.
  const couponCode = params.coupon?.code?.trim() || null;
  if (couponCode) {
    await assertCouponsOn(settings);
    if (offlineClaim) throw new CouponRefusedError("OFFLINE");
    if (discountInput) throw new CouponRefusedError("WITH_SALE_DISCOUNT");
    if (priced.some(({ item }) => item.kind === "gift_card")) throw new CouponRefusedError("WITH_GIFT_CARD");
  }

  // 6. Tax and totals (M1's engine), stored net when prices include tax.
  // G6: Settings → Tax may ask for `pos.tax_exempt` and a listed reason; G7: a customer's exemption past its last day no longer holds.
  const taxExemption = resolveSaleTaxExemption(params.taxExempt ?? null, {
    permissions: operator.permissions,
    customer,
    day: businessDay(params.offlineSoldAt ?? now, resolveTimeZone(settings.general?.timezone)),
    settings: readTaxSettings(settings.tax),
  });
  const lineTaxGroups = params.lineTaxGroups;
  const groups = lineTaxGroups && await resolveProductTaxGroups(
    [...lineTaxGroups].map(([index, id]) => ({ _id: index, kind: "service", chargeTax: true, taxGroupId: id === "none" ? null : id, categoryId: null })),
    { locationId, tables },
  );
  const rawSaleItems: SaleItemInput[] = sold.map(({ item, price, qty, lineDiscount, combo, cartIndex }) => ({
    price,
    quantity: qty,
    lineDiscount: lineDiscount
      ? {
          type: lineDiscount.type,
          value: lineDiscount.value,
          ...(lineDiscount.source ? { source: lineDiscount.source } : {}),
          ...(lineDiscount.extra ? { extra: lineDiscount.extra } : {}),
        }
      : null,
    group: groups ? (lineTaxGroups?.get(cartIndex) === "none" ? null : groups.get(String(cartIndex)) ?? null) : !params.warrantyJob && item.chargeTax && item.kind !== "gift_card" ? item.taxGroup : null,
    // A coupon puts no share on a combo's parts (CRM §4.10); a typed sale discount reaches them with the key (P12).
    ...(combo && (couponCode || !mayDiscountCombos) ? { takesSaleDiscount: false } : {}),
  }));
  // CRM 2 (X1-D): the automatic offers are applied after normal and quoted prices, exactly once for
  // a sale, quotation or preview. The generic engine keeps those three paths from drifting apart.
  const { items: saleItems, applied: promotions } = lineTaxGroups ? { items: rawSaleItems, applied: null } : await applySalePromotions({
    items: rawSaleItems,
    facts: sold.map(({ item, combo }) => ({ productId: item.productId, kind: item.kind, combo: Boolean(combo) })),
    settings,
    locationId,
    customer,
    at: params.offlineSoldAt ?? now,
    currency,
  });
  // The coupon is judged on what it comes off: the lines after their own discounts, a combo's parts left out.
  const couponBase = couponCode
    ? computeSaleTotals({ items: saleItems.filter((entry) => entry.takesSaleDiscount !== false), currency }).discountedSubtotal
    : 0;
  const unpromotedBase = unpromotedCouponBase(saleItems, currency);
  const coupon = couponCode
    ? await couponForSale({ code: couponCode, customerId: customer?.id ?? null, base: couponBase, unpromotedBase, loyalty: settings.loyalty, now, lookupActorId: params.coupon?.lookupActorId ?? null })
    : null;
  const totals = computeSaleTotals({
    items: couponSaleItems(saleItems, coupon),
    discount: coupon ? coupon.discount : discountInput ? { type: discountInput.type, value: discountInput.value } : null,
    pricesIncludeTax: tables.pricesIncludeTax,
    exempt: Boolean(taxExemption),
    rounding: tables.rounding,
    currency,
  });
  const stored = storedNetSale(saleItems, totals, currency);
  // 5b. Roles review 10/11: a discount, a typed price and credit need the seat's key, and stay within its
  // role's limits (at this branch, its till role's). A combo's own saving counts in neither the discount
  // nor the subtotal it is measured against.
  const comboSaving = [...combos.values()].reduce((sum, combo) => sum + combo.pricing.saving, 0);
  // P8: a quotation's own discounts are left out of what the seat is measured on; anything given on top is not.
  const isQuoted = (cartIndex: number) => Boolean(quoted?.lines.has(cartIndex));
  const ownDiscount = quoted
    ? saleHasDiscount({
        items: sold.filter((entry) => !isQuoted(entry.cartIndex)).map(({ lineDiscount }) => ({ lineDiscount })),
        discount: quoted.sale ? null : discountInput,
      })
    : hasDiscount;
  const quotedOff = quoted
    ? sold.reduce((sum, entry, index) => {
        if (!isQuoted(entry.cartIndex) || !entry.lineDiscount) return sum;
        const item = saleItems[index]!;
        return sum + (entry.lineDiscount.source === "combo" ? givenLineDiscount(entry.lineDiscount) : computeLineDiscountAmount(item.price, item.quantity, item.lineDiscount, currency));
      }, quoted.sale ? totals.discountAmount : 0)
    : 0;
  const needs = strict
    ? saleApprovalNeeds(seat, {
        // A coupon is not the seat's discount: only the line discounts count against its limit.
        discountPercent: ownDiscount ? discountPercentOf((coupon ? totals.lineDiscountTotal : totals.totalDiscount) - quotedOff, totals.subtotal, comboSaving + promotionSavingOf(saleItems, currency)) : null,
        priceChangePercent: priceChange,
        onCredit: Boolean(params.onCredit),
        comboDiscount: [...combos.entries()].some(([cartIndex, combo]) => combo.pricing.extra > 0 && !isQuoted(cartIndex)),
      })
    : [];
  // BT port wave 2: a module's approvals over the lines as priced (a price floor: posmic's `priceFloorNeeds`).
  if (strict && !params.warrantyJob) {
    needs.push(
      ...((await lineApprovalNeeds({
        ...linePricingContext,
        seat: { isOwner: Boolean(seat.isOwner), permissions: seat.permissions },
        priced: sold.map((entry) => ({
          cartIndex: entry.cartIndex,
          productId: entry.item.productId,
          name: entry.item.name,
          qty: entry.qty,
          price: entry.price,
          lineDiscount: entry.lineDiscount ? { type: entry.lineDiscount.type, value: entry.lineDiscount.value } : null,
          combo: Boolean(entry.combo),
        })),
      })) as ApprovalNeed[]),
    );
  }

  return {
    currency,
    items,
    priced,
    combos,
    sold,
    discount: discountInput,
    hasDiscount,
    priceChange,
    taxExemption,
    saleItems,
    totals,
    stored,
    comboSaving,
    needs,
    coupon,
    couponBase,
    promotions,
    unpromotedCouponBase: unpromotedBase,
  };
}
