import * as z from "zod";
import { MAX_COUNT_LINES, MAX_COUNT_QTY } from "@/lib/pos/denominations";
import { MAX_SERIALS_PER_LINE } from "@/lib/inventory/serial-rules";
import { MAX_COMBO_ITEMS } from "@/lib/products/combo-validation";
import { TENDER_KINDS } from "@/lib/settings/sections/tenders";
import { MAX_SALE_LINES, MAX_SALE_TENDERS, REFUND_METHODS, RETURN_CONDITIONS } from "@/lib/sales/sale-types";

/**
 * The shapes the sale routes accept (POS and back office share them). Shape
 * only: every business rule ("Items are required", the permission, the
 * limit) lives in lib/sales so the till's messages do not depend on zod.
 */

/** Roles review 10: a colleague's register PIN approving one till action (lib/pos/manager-approval.ts). */
const ManagerApprovalBodySchema = z.object({ userId: z.string().max(64), pin: z.string().min(1).max(16) }).nullable().optional();

export const TenderInputSchema = z.object({
  kind: z.enum(TENDER_KINDS),
  amount: z.number(),
  tendered: z.number().optional(),
  reference: z.string().max(200).optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});

export const SaleLineInputSchema = z.object({
  productId: z.string().max(64),
  variantId: z.string().max(64).nullable().optional(),
  /** Posmic CG-37 (D-490): sold in this pack of the item: `qty` counts packs and a typed `price` is one pack's. */
  packUnitId: z.string().max(64).nullable().optional(),
  qty: z.number(),
  price: z.number().nullable().optional(),
  lineDiscount: z.object({ type: z.enum(["percent", "amount"]), value: z.number() }).nullable().optional(),
  note: z.string().max(1000).nullable().optional(),
  /** L1: a gift card line's card (lib/gift-cards). */
  giftCard: z
    .object({ reloadCardId: z.string().max(64).nullable().optional(), recipientEmail: z.string().max(320).nullable().optional() })
    .nullable()
    .optional(),
  /** A combo line: the items the till sold it as (docs/COMBO_PLAN.md P14); the server prices from its own. */
  combo: z
    .object({
      items: z
        .array(z.object({ productId: z.string().max(64), variantId: z.string().max(64).nullable().optional(), qty: z.number() }))
        .max(MAX_COMBO_ITEMS)
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
  /** The quotation line this one sells (docs/QUOTATION_PLAN.md §4.4). */
  quotationLineId: z.string().max(64).nullable().optional(),
  /** CRM 2 P36: an item with serial numbers: the serial (IMEI) of each unit sold. Shape only, so an offline sale is never refused here. */
  serials: z.array(z.string().max(200)).max(MAX_SERIALS_PER_LINE).nullable().optional(),
  /** BT port wave 1 (grocery weights): weighed with its container: gross, tare and the tare's source; `qty` is the net (lib/sales/line-weight.ts). */
  weight: z
    .object({ gross: z.number().nullable().optional(), tare: z.number().nullable().optional(), tareSource: z.string().max(20).nullable().optional() })
    .nullable()
    .optional(),
  /** BT port wave 2 (hardware): a typed charge on its charge product's line (lib/invoice-charges/sale-hooks.ts). */
  charge: z.object({ code: z.string().max(20), cutJobId: z.string().max(64).nullable().optional() }).nullable().optional(),
  /** BT port wave 2 (hardware cut pieces): the pieces this line sells, their lengths adding up to its quantity. */
  pieceIds: z.array(z.string().max(64)).max(200).nullable().optional(),
  /** BT port wave 6 (memberships): the customer's package this line takes a use of; it sells at 0 (lib/memberships/line-pricing.ts). */
  packageUse: z.object({ packageId: z.string().max(64) }).nullable().optional(),
  /** Who did the service (a salon's stylist): an employee's id; kept on a service's line only. */
  providerEmployeeId: z.string().max(64).nullable().optional(),
  /** rst-t1 (RST2, D-326): a restaurant line's options by id; the server prices them and enforces required groups. */
  modifiers: z.array(z.object({ optionId: z.string().max(64) })).max(50).nullable().optional(),
});

export const SaleDiscountInputSchema = z.object({
  type: z.enum(["percent", "amount"]),
  value: z.number(),
  reason: z.string().max(500).nullable().optional(),
  note: z.string().max(1000).nullable().optional(),
});

const SaleBodyBase = {
  customerId: z.string().max(64).nullable().optional(),
  /** A customer named at the counter (found by phone or email, else made). */
  customer: z
    .object({ name: z.string().trim().min(1).max(120), phone: z.string().max(40).nullable().optional(), email: z.string().max(320).nullable().optional(), clientRequestId: z.string().max(128).nullable().optional() })
    .nullable()
    .optional(),
  /** G12: who made the sale on the floor (Settings → POS "Salesperson on each sale"). */
  salespersonId: z.string().max(64).nullable().optional(),
  /** G11: sell from expired batches when nothing else is left ("sell anyway"; needs `pos.sell_expired`). */
  allowExpired: z.boolean().optional(),
  lines: z.array(SaleLineInputSchema).max(MAX_SALE_LINES),
  discount: SaleDiscountInputSchema.nullable().optional(),
  /** CRM §4.10: a coupon's code (lib/marketing/coupons); never with `discount`, never offline. */
  coupon: z.object({ code: z.string().trim().min(1).max(60) }).nullable().optional(),
  taxExempt: z.object({ reason: z.string().max(200), reference: z.string().max(120).optional() }).nullable().optional(),
  tenders: z.array(TenderInputSchema).max(MAX_SALE_TENDERS).default([]),
  onCredit: z.boolean().optional(),
  /** BT port wave 3 (posmic BT W2 Wholesale): the reason a held customer's credit sale goes ahead (lib/wholesale/credit). */
  creditOverride: z.object({ reason: z.string().trim().min(3).max(500) }).nullable().optional(),
  deposit: z.boolean().optional(),
  note: z.string().max(2000).nullable().optional(),
  clientRequestId: z.string().max(100).nullable().optional(),
  /** The quotation the sale is made from (docs/QUOTATION_PLAN.md §4.4). */
  quotationId: z.string().max(64).nullable().optional(),
};

/** POST /api/pos/sales */
export const PosSaleBodySchema = z.object({
  ...SaleBodyBase,
  registerId: z.string().max(64),
  registerSessionId: z.string().max(64).nullable().optional(),
  /** The till's open key for a session opened offline. */
  registerSessionKey: z.string().max(64).nullable().optional(),
  localReceiptNumber: z.string().max(100).nullable().optional(),
  /** The server's offline pass the till queued the sale with (lib/pos/offline-pass.ts). */
  offlinePass: z.string().max(512).nullable().optional(),
  /** Offline replay only: when the counter took the money (ISO 8601). */
  soldAt: z.string().max(40).nullable().optional(),
  /** Offline replay only: the account that rang the sale up. */
  cashierId: z.string().max(64).nullable().optional(),
  /** A public kiosk request may be settled only by its live till claim. */
  kioskOrderId: z.string().max(64).nullable().optional(),
  kioskClaimToken: z.string().max(128).nullable().optional(),
  kioskCartSessionId: z.string().max(64).nullable().optional(),
  approval: ManagerApprovalBodySchema,
});

/** POST /api/sales (a back-office invoice). */
export const BackofficeSaleBodySchema = z.object({
  ...SaleBodyBase,
  locationId: z.string().max(64),
});

export const BalanceBodySchema = z.object({
  requestId: z.string().max(100),
  tenders: z.array(TenderInputSchema).min(1).max(MAX_SALE_TENDERS),
  registerSessionId: z.string().max(64).nullable().optional(),
  registerSessionKey: z.string().max(64).nullable().optional(),
});

export const VoidBodySchema = z.object({
  reason: z.string().max(500),
  registerSessionId: z.string().max(64).nullable().optional(),
  registerSessionKey: z.string().max(64).nullable().optional(),
  approval: ManagerApprovalBodySchema,
});

export const ReturnLineInputSchema = z.object({
  saleLineId: z.string().max(64),
  qty: z.number().positive().max(100_000),
  condition: z.enum(RETURN_CONDITIONS).optional(),
  /** CRM 2 P35: the serial numbers of the units coming back, of a line that sold them. */
  serials: z.array(z.string().max(200)).max(MAX_SERIALS_PER_LINE).optional(),
});

export const ReturnBodySchema = z.object({
  saleId: z.string().max(64),
  lines: z.array(ReturnLineInputSchema).min(1).max(250),
  reason: z.string().min(1).max(200),
  note: z.string().max(1000).nullable().optional(),
  refundMethod: z.enum(REFUND_METHODS),
  refundReference: z.string().max(120).nullable().optional(),
  requestId: z.string().min(8).max(64),
  registerSessionId: z.string().max(64).nullable().optional(),
  registerSessionKey: z.string().max(64).nullable().optional(),
  approval: ManagerApprovalBodySchema,
  /** BT port wave 1 (fashion): returned against a gift receipt: an exchange (lib/fashion/gift-receipt-hooks.ts). */
  giftReceipt: z.boolean().optional(),
});

/** Shift R2: a drawer counted note by note (lib/pos/denominations.ts checks it further). */
const CashCountSchema = z
  .array(z.object({ value: z.number().positive(), qty: z.number().int().min(0).max(MAX_COUNT_QTY) }))
  .max(MAX_COUNT_LINES);

export const SessionOpenBodySchema = z.object({
  registerId: z.string().max(64),
  openingFloat: z.number().min(0),
  /** Shift R2: the float note by note; it must add up to `openingFloat`. */
  count: CashCountSchema.nullable().optional(),
  /** Shift R3: needed when the float is not what the last shift left. */
  note: z.string().max(1000).nullable().optional(),
  requestId: z.string().max(100),
  /** Offline replay only. */
  openedAt: z.string().max(40).nullable().optional(),
  /** Set by the till on a drawer opened offline and replayed now. */
  offline: z.boolean().optional(),
  /** The server's offline pass the till queued it with (lib/pos/offline-pass.ts). */
  offlinePass: z.string().max(512).nullable().optional(),
});

export const SessionCashBodySchema = z.object({
  kind: z.enum(["in", "out", "no_sale"]),
  amount: z.number().nonnegative(),
  reason: z.string().max(300),
  requestId: z.string().max(100),
  at: z.string().max(40).nullable().optional(),
  approval: ManagerApprovalBodySchema,
  /** Set by the till on a movement queued offline and replayed now. */
  offline: z.boolean().optional(),
  /** The server's offline pass the till queued it with (lib/pos/offline-pass.ts). */
  offlinePass: z.string().max(512).nullable().optional(),
});

export const SessionCloseBodySchema = z.object({
  counted: z.record(z.string(), z.number().nonnegative()),
  /** Shift R2: the counted cash note by note; it must add up to `counted.cash`. */
  cashCount: CashCountSchema.nullable().optional(),
  /** Shift R3: of the counted cash, what stays in the drawer for the next shift. */
  cashLeft: z.number().nonnegative().nullable().optional(),
  /** Shift R4: a colleague's PIN approving a count off past the limit. */
  approval: z.object({ userId: z.string().max(64), pin: z.string().min(1).max(16) }).nullable().optional(),
  /** Shift R4: set by the till on a close queued offline and replayed now. */
  offline: z.boolean().optional(),
  /** The server's offline pass the till queued it with (lib/pos/offline-pass.ts). */
  offlinePass: z.string().max(512).nullable().optional(),
  note: z.string().max(1000).nullable().optional(),
  requestId: z.string().max(100).nullable().optional(),
  closedAt: z.string().max(40).nullable().optional(),
});

export const ReceiptBodySchema = z.object({
  channel: z.enum(["email", "sms"]),
  to: z.string().trim().max(320).optional(),
});
