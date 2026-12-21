import "server-only";

import { hasFeature } from "@/lib/business-type";

import "@/lib/sales/tender-modules";
import { couponsSwitchedOnIn } from "@/lib/settings/sections/marketing";
import { denominationsFor } from "@/lib/pos/denominations";
import { posSeatSettings } from "@/lib/pos/pos-seat-settings";
import { cookies } from "next/headers";
import { resolvePosOperator, type SessionUserLike } from "@/lib/pos/operator";
import type { POSRestaurantSettings, POSSettings } from "@/lib/pos/pos-types";
import { normalizeRestaurantSettings } from "@/lib/settings/sections/restaurant";
import { listTenderKinds } from "@/lib/sales/tenders";
import { effectiveGiftCardSettings, offeredTenders } from "@/lib/settings/sections/gift-cards";
import { documentNumbering } from "@/lib/settings/sections/numbering";
import { hrSwitchedOn } from "@/lib/settings/sections/hr";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { quotationsSwitchedOn } from "@/lib/settings/sections/quotations";
import { normalizeTenderSettings, roomChargeOffered } from "@/lib/settings/sections/tenders";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { productFactsKindOf } from "@/lib/products/product-profile-facts";
import { readTaxSettings } from "@/lib/tax/tax-settings";
import { hasPermission } from "@/lib/access/permissions";
import { FRONT_DESK_READERS, hotelCanOf } from "@/lib/hotel/hotel-sections";

/**
 * What the POS page hands the terminal (main-app's buildPOSSettings +
 * posSeatSettings, on M2's sections and T1's registry): the business-wide
 * selling settings, the registered tender kinds, and the seat's own rights
 * (the switched-in cashier's, D-E14). Every flag only stops the till from
 * offering what the server would refuse.
 */
export async function buildPOSSettings(user: SessionUserLike, settings: ISettingsData): Promise<POSSettings> {
  const seat = await posSeatSettings(user, settings);
  const pos = normalizePosSettings(settings.pos);
  const tenders = normalizeTenderSettings(settings.tenders);
  const [hotel, installments, tradeIn] = await Promise.all([hasFeature("hotel.pms"), hasFeature("installments"), hasFeature("tradein")]);
  const tax = readTaxSettings(settings.tax);
  return {
    currency: settings.general?.defaultCurrency || "USD",
    locale: settings.general?.defaultLanguage || "en",
    businessName: settings.general?.storeName || "",
    tenderKinds: listTenderKinds(),
    // BT port wave 9: a hotel's till also charges an in-house guest's room (the `room_charge` module tender, online only).
    enabledTenders: [...offeredTenders(tenders.enabled, settings.giftCards).filter((kind) => kind !== "room_charge" && kind !== "catering_advance" && (kind !== "trade_in" || tradeIn) && (kind !== "installment" || installments)), ...(roomChargeOffered(tenders, hotel) ? (["room_charge"] as const) : [])],
    sellGiftCards: effectiveGiftCardSettings(settings.giftCards).enabled,
    coupons: couponsSwitchedOnIn((settings as { marketing?: unknown }).marketing),
    allowDeposits: tenders.allowDeposits,
    cashRounding: tenders.cashRounding,
    requireOpenRegister: pos.requireOpenRegister,
    cashDenominations: denominationsFor(settings.general?.defaultCurrency || "USD", pos.denominations),
    openCashDrawer: pos.openCashDrawer,
    discountCapPercent: seat.discountCapPercent,
    tillLimits: seat.tillLimits,
    gridProducts: pos.gridProducts,
    // BT port wave 1 (grocery weights): the till weighs a line with its container.
    weighingTare: pos.weighingTare === true,
    fashionSizing: await hasFeature("fashion.sizing"),
    medicines: await hasFeature("pharmacy.medicines"),
    ...(await tillProductFacts()),
    installments,
    giftReceipts: pos.giftReceipts === true,
    rfid: await hasFeature("rfid"),
    offlineHours: pos.offlineHours,
    idleLockMinutes: pos.idleLockMinutes,
    printedReceipts: pos.printedReceipts,
    salespersonMode: pos.salespersonMode,
    sounds: pos.sounds,
    pricesIncludeTax: settings.general?.pricesIncludeTax === true,
    exemptReasons: tax.exemptReasons,
    exemptReasonsOnly: tax.exemptReasonsOnly,
    cashierId: seat.cashierId,
    cashierName: seat.cashierName,
    cashierSwitched: seat.cashierSwitched,
    canApplyDiscounts: seat.canApplyDiscounts,
    canDiscountCombos: seat.canDiscountCombos,
    canSellTaxFree: seat.canSellTaxFree,
    canOverridePrice: seat.canOverridePrice,
    canVoid: seat.canVoid,
    canReturn: seat.canReturn,
    canSellOnCredit: seat.canSellOnCredit,
    canSellExpired: seat.canSellExpired,
    canMoveCash: seat.canMoveCash,
    canOpenRegister: seat.canOpenRegister,
    canCloseRegister: seat.canCloseRegister,
    blindClose: pos.blindClose,
    canSeeExpectedCash: seat.canSeeExpectedCash,
    canApproveVariance: seat.canApproveVariance,
    varianceApprovalLimit: pos.varianceApprovalLimit,
    defaultFloat: pos.defaultFloat,
    maxFloat: pos.maxFloat,
    receiptChannels: seat.receiptChannels,
    adImages: pos.adImages,
    // docs/QUOTATION_PLAN.md §4.6: the till's "Open quotation", while the switch is on.
    quotationsOn: quotationsSwitchedOn(settings.quotations),
    // Hotel T5 (QA §6): the till's Kiosk orders only while kiosks take orders.
    kioskOn: pos.kiosk.enabled,
    canOpenQuotations: quotationsSwitchedOn(settings.quotations) && seat.canConvertQuotations,
    quotationPrefix: documentNumbering(settings.numbering, "quotation").prefix,
    timeClock: hrSwitchedOn(settings.hr),
    // A restaurant-type shop's alone: another type's till is the retail till whatever its stored switch says.
    restaurant: tillRestaurantOf((await hasFeature("restaurant")) ? settings.restaurant : null, seat.canTakeTables),
    // D-820 (posify port): a hotel's till opens on its rooms for whoever reads the front desk. POS-155: whoever works the till,
    // the colleague switched in by PIN with their own keys (the hotel routes check the same person, lib/port-shims/contract-routes.ts).
    hotel: hotel ? await tillHotelCan(user) : null,
  };
}

/**
 * v1.1 (W5-T1): Settings → Restaurant as the till reads it. Off (A-30), the till is the retail till and none of the rest is
 * read; on, the Tables screen is the seat's only with `restaurant.tables` (the tab routes ask for the same key).
 */
/** POS-155: what the person working the till may do on its rooms; null when they do not read the front desk. */
async function tillHotelCan(user: SessionUserLike): Promise<POSSettings["hotel"]> {
  const { permissions } = await resolvePosOperator(user, await cookies());
  return hasPermission(permissions, [...FRONT_DESK_READERS]) ? hotelCanOf((key) => hasPermission(permissions, key)) : null;
}

/**
 * Posmic D-836: whether the card menu offers "Product details" (`devices`) and which facts it shows (`productFacts`): an
 * electronics shop's device facts, or, 2026-12-12, an auto parts shop's part facts (`autoparts.vehicles`).
 */
async function tillProductFacts(): Promise<Pick<POSSettings, "devices" | "productFacts">> {
  const kind = productFactsKindOf({ devices: await hasFeature("electronics.devices"), parts: await hasFeature("autoparts.vehicles") });
  return kind ? { devices: true, productFacts: kind } : { devices: false };
}

export function tillRestaurantOf(section: unknown, canTakeTables: boolean): POSRestaurantSettings {
  const restaurant = normalizeRestaurantSettings(section);
  if (!restaurant.enabled) return { on: false, tables: false, tillStart: "counter", askGuests: false, tapOpensOrder: false };
  return { on: true, tables: canTakeTables, tillStart: restaurant.tillStart, askGuests: restaurant.askGuests, tapOpensOrder: restaurant.tapOpensOrder };
}
