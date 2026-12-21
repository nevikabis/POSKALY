import "server-only";
import { hasFeature } from "@/lib/business-type";

import "@/lib/sales/tender-modules";
import { and, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
import { isDuplicateKeyError } from "@/lib/accounting/books-db";
import { postSaleSafely } from "@/lib/accounting/post-events";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError, uniqueViolationConstraint } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, scopeOf } from "@/lib/access/scope";
import { audit, type AuditContext } from "@/lib/audit";
import { adjustCustomerDue, reserveCustomerDue } from "@/lib/customers/customer-balances";
import { requireCustomerForSale, upsertCustomer } from "@/lib/customers/customers";
import type { CustomerSaleView } from "@/lib/customers/customer-types";
import { assertPaidByBalancesFits } from "@/lib/gift-cards/balance-tenders";
import { applyStockMovements } from "@/lib/inventory/stock-ledger";
import { notifySerialConflicts, sellSerials, type SerialConflict } from "@/lib/inventory/serials";
import { ExpiredStockError, InsufficientStockError } from "@/lib/inventory/stock-errors";
import type { StockLineInput } from "@/lib/inventory/stock-types";
import { isValidId, newId } from "@/lib/ids";
import { quantizeToCurrency, roundMoney } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { kioskOrders, locations, saleReturns, sales } from "@/lib/pg/schema";
import { inStockTransaction, type Tx } from "@/lib/pg/transaction";
import { loadPosOperatorById, type PosOperator } from "@/lib/pos/operator";
import { approvalMetadata, approvalNote, requireManagerApproval, type ManagerApprovalInput } from "@/lib/pos/manager-approval";
import { loadTillRegister, resolveSaleSession } from "@/lib/pos/register-session";
import type { SellableItem } from "@/lib/products/product-read";
import { comboShortageText } from "@/lib/sales/combo-lines";
import { verifiedOfflineTime } from "@/lib/pos/offline-pass-registry";
import { roundSaleForCash } from "@/lib/sales/sale-rounding";
import { priceSaleLines, type SoldLine } from "@/lib/sales/sale-pricing";
import { auditQuotationConverted, claimQuotationInSale, markQuotationConverted, quotationTermsForSale } from "@/lib/sales/quotations/quotation-convert";
import { runSaleHooksAfterCommit, runSaleHooksInTransaction, runSaleValidators, type SaleContext } from "@/lib/sales/sale-hooks";
import { assertDraftCharged, completeDraftForSale, draftCartOf, draftForSale, draftSaleCustomerId, type DraftCart, type SaleDraftRecord } from "@/lib/sales/sale-drafts";
import {
  insertSale,
  readSale,
  readSaleByClientRequestId,
  setTenderSettlements,
  type NewSaleRecord,
  type SaleComboRecord,
  type SaleLineRecord,
  type SaleRecord,
  type SaleTenderRecord,
} from "@/lib/sales/sale-record";
import {
  CLIENT_REQUEST_ID_PATTERN,
  LOCAL_RECEIPT_NUMBER_PATTERN,
  MAX_SALE_LINES,
  type SaleChannel,
  type TenderInput,
} from "@/lib/sales/sale-types";
import { checkSaleTenders, getTenderKind, settleSaleTenders } from "@/lib/sales/tenders";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { normalizePosSettings, offlineWindowMs } from "@/lib/settings/sections/pos";
import { restaurantSwitchedOn } from "@/lib/settings/sections/restaurant";
import { loadLineModifierCatalog } from "@/lib/restaurant/line-modifiers";
import { assertNotSoldOut } from "@/lib/restaurant/sold-out";
import { normalizeTenderSettings } from "@/lib/settings/sections/tenders";
import type { SaleTaxExemptionInput } from "@/lib/tax/sale-tax";
import { buildLineTaxSnapshot } from "@/lib/tax/document-tax";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { resolveSalesperson } from "@/lib/sales/salesperson";
import { knownProviderIds, lineProviderOf } from "@/lib/sales/line-provider";
import { stockLocationOf } from "@/lib/locations/stock-source";
import { redeemCouponInSale } from "@/lib/marketing/coupons/coupons";
import { KIOSK_ERROR_CODES } from "@/lib/kiosk/contracts";
import { kioskClaimMatches } from "@/lib/kiosk/order-claims";
import { maySettleKioskOrder } from "@/lib/kiosk/order-status";

/**
 * Taking a sale (PLAN §4.6): main-app's `POST /api/pos/orders` as ONE
 * service, on the ERP's models, run in one transaction with the stock ledger
 * and the customer's balance. The till and the back-office invoice both come
 * through here.
 *
 * In order:
 *  1. Idempotency: a sale carrying a `clientRequestId` the server already
 *     holds is handed back as it was (a retry, an offline replay).
 *  2. Who and where: the operator (D-E14) must hold `sales.create` and work
 *     the register; the branch must be active (and sell over a counter for a
 *     till sale).
 *  3. The lines are priced on the server (`priceSaleLines`, the one
 *     engine a quotation and the form's total share: lib/sales/sale-pricing.ts): the
 *     till's price is never trusted; an override needs `pos.price_override`.
 *     A customer in a group pays its price (lib/customers/group-pricing.ts).
 *     Quantities fit the product's unit (decimals, D-E13 of the plan). A
 *     combo is sold as its parts, one ordinary line each, priced from them
 *     (lib/sales/combo-lines.ts, docs/COMBO_PLAN.md §4.4); its saving is no
 *     discount, and a discount on top of it needs `pos.combo_discount`.
 *  4. Tax: M1's engine (groups, inclusive prices, exemption with reason and
 *     permission); an inclusive sale is STORED NET.
 *  5. Discounts need `pos.discount` and stay under the role's limit (else
 *     Settings → POS's cap); a typed price and credit need their keys, the
 *     price its role's limit too. At the till a colleague's PIN approves
 *     what the seat may not do alone (roles review 10/11,
 *     lib/pos/manager-approval.ts).
 *  6. The tenders' sum plus the due equals the total (the registry checks
 *     each kind); a due is a deposit (Settings → Tenders) or a credit sale
 *     (`pos.credit_sale`, the customer's limit, D-E19). Cash rounding applies
 *     to the cash part only.
 *  7. In one transaction: stock leaves through I1's ledger (below zero only as
 *     the till's own setting allows, offline as online), the customer's due moves, the sale is
 *     written, each tender settles, the hooks run; then the alerts and the
 *     audit row.
 *
 * Accounting: `// accounting: sale` marks where G1 posts (D-E20).
 */

export interface CreateSaleLineInput {
  productId: string;
  variantId?: string | null;
  qty: number;
  /** Used only by a trusted hotel invoice to choose a per-line tax group. */
  customTaxGroup?: string | null;
  /** A price typed over the catalogue's — the customer's group price included (needs `pos.price_override`). */
  price?: number | null;
  lineDiscount?: { type: "percent" | "amount"; value: number } | null;
  note?: string | null;
  /** L1: a `gift_card` line's card — reload this one, or email a new one's code (lib/gift-cards). */
  giftCard?: { reloadCardId?: string | null; recipientEmail?: string | null } | null;
  /**
   * A combo line: the items the till sold it as. The server sells it as the combo holds it
   * now (docs/COMBO_PLAN.md P14); these only tell an offline sale whose combo changed since.
   */
  combo?: { items?: Array<{ productId: string; variantId?: string | null; qty: number }> | null } | null;
  /** The quotation line this one sells (with `CreateSaleInput.quotationId`): at most its quantity, at its price (P8). */
  quotationLineId?: string | null;
  /** CRM 2 P36: the serial (IMEI) of each unit sold; an offline replay is flagged, not refused. */
  serials?: string[] | null;
  /** rst-t1 (RST2, D-326): a restaurant line's options by id; priced and checked on the server. */
  modifiers?: Array<{ optionId: string }> | null;
  /** Posmic CG-37 (D-490): sold in this pack of the item: `qty` counts packs and a typed `price` is one pack's (lib/sales/sale-pricing.ts). */
  packUnitId?: string | null;
  /**
   * Who did the service (a salon's stylist, picked at the till or handed from the appointment): an employee's id. Kept on
   * a service's line naming an employee of the shop (line-provider.ts); dropped otherwise.
   */
  providerEmployeeId?: string | null;
}

export interface CreateSaleInput {
  channel: SaleChannel;
  /** A till sale: the register the device stands at. */
  registerId?: string | null;
  /** A back-office sale: the branch. */
  locationId?: string | null;
  registerSessionId?: string | null;
  registerSessionKey?: string | null;
  customerId?: string | null;
  /**
   * A customer named at the counter instead of picked: found by phone or
   * email, else made (M3's `upsertCustomer`, source "pos"). How an offline
   * till attaches a customer it created while the line was down — the queued
   * customer replays first, and this finds it by the same number.
   */
  customer?: { name: string; phone?: string | null; email?: string | null; clientRequestId?: string | null } | null;
  /** G12: who made the sale on the floor (`resolveSalesperson`). */
  salespersonId?: string | null;
  /** G11: take expired batches when nothing else is left (needs `pos.sell_expired`). */
  allowExpired?: boolean;
  lines: CreateSaleLineInput[];
  discount?: { type: "percent" | "amount"; value: number; reason?: string | null; note?: string | null } | null;
  /** CRM §4.10: a coupon's code (lib/marketing/coupons): a sale discount it unlocks, online only. */
  coupon?: { code: string } | null;
  taxExempt?: SaleTaxExemptionInput | null;
  tenders: TenderInput[];
  /** The rest goes on the customer's account (a credit sale). */
  onCredit?: boolean;
  /** The rest is a balance collected later at the till (a deposit). */
  deposit?: boolean;
  note?: string | null;
  /** BT port wave 9: the module that makes this sale (`hotel_folio`), read by a module's tender (lib/hotel/folio/room-charge-tender.ts). */
  source?: string | null;
  clientRequestId?: string | null;
  localReceiptNumber?: string | null;
  /** Offline replay only: when the counter took the money (ISO 8601). */
  soldAt?: string | null;
  /** Offline replay only: the account that rang the sale up. The pass decides; this is the till's own note of it. */
  cashierId?: string | null;
  /** Offline replay only: the server's pass the till held when it queued the sale (lib/pos/offline-pass.ts). */
  offlinePass?: string | null;
  /** Roles review 10: a colleague's PIN approving what this seat may not do alone (lib/pos/manager-approval.ts); the till only. */
  approval?: ManagerApprovalInput | null;
  /** The quotation this sale is made from, online only (lib/sales/quotations/quotation-convert.ts). */
  quotationId?: string | null;
  /** Required together for the online-only settlement of one claimed kiosk order. */
  kioskOrderId?: string | null;
  kioskClaimToken?: string | null;
  kioskCartSessionId?: string | null;
  /**
   * The order (sale draft) this sale completes: a restaurant tab paid at the till, online only (lib/sales/sale-drafts.ts).
   * Its lines are the draft's, each at its price as taken; `lines` may be left empty or must hold the same items.
   */
  draftId?: string | null;
  /** The draft's version the till read: a tab changed since is refused (409), not sold from stale lines. */
  draftVersion?: number | null;
  /**
   * What the draft's bill came to when the till showed it (lib/restaurant/tab-bill.ts, before cash rounding): a sale that
   * now comes to another sum is refused (409 TAB_BILL_STALE), not charged for a sum the cashier did not ask for.
   */
  draftTotal?: number | null;
}

export interface SaleActor {
  operator: PosOperator;
  /** The signed-in account (the replaying session for an offline sale). */
  sessionUserId: string;
  audit: AuditContext;
}

export interface CreateSaleResult {
  sale: SaleRecord;
  /** The request had been applied before: nothing new happened. */
  replayed: boolean;
}

/**
 * §4.4 step 5: a shortage or an expired batch named by the cart's line, not the sale's. With a combo
 * the two differ (one combo is several lines), and the till marks the cart's. A combo's part also
 * says which combo it is in and what is left: "Family Pack: Meat 3 kg left".
 */
function atCartLines(error: unknown, sold: readonly SoldLine[]): unknown {
  const comboOf = (index: number) => {
    const entry = sold[index]!;
    return entry.combo ? { combo: { productId: entry.combo.item.productId, name: entry.combo.item.name, part: entry.item.name } } : {};
  };
  if (error instanceof InsufficientStockError) {
    const mapped = new InsufficientStockError(error.shortages.map((shortage) => ({ ...shortage, index: sold[shortage.index]!.cartIndex, ...comboOf(shortage.index) })));
    const named = error.shortages.flatMap((shortage) => {
      const entry = sold[shortage.index]!;
      return entry.combo ? [comboShortageText(entry.combo, entry.item, shortage.available)] : [];
    });
    if (named.length > 0) mapped.message = `Insufficient stock: ${named.join("; ")}`;
    return mapped;
  }
  if (error instanceof ExpiredStockError) {
    return new ExpiredStockError(error.lines.map((line) => ({ ...line, index: sold[line.index]!.cartIndex, ...comboOf(line.index) })));
  }
  return error;
}

function normalizeKey(value: unknown, pattern: RegExp): string | undefined {
  const key = String(value ?? "").trim();
  return pattern.test(key) ? key : undefined;
}

type KioskCheckout = {
  orderId: string;
  claimToken: string;
  cartSessionId: string;
};

function kioskRefusal(message: string, code: string, status = 409): never {
  throw new ApiError(message, status, code);
}

/** The three fields are inseparable: accepting a partial kiosk marker would bypass the live claim. */
function kioskCheckoutOf(input: CreateSaleInput): KioskCheckout | null {
  const values = [input.kioskOrderId, input.kioskClaimToken, input.kioskCartSessionId];
  if (values.every((value) => value === undefined || value === null || value === "")) return null;
  const orderId = String(input.kioskOrderId ?? "").trim();
  const claimToken = String(input.kioskClaimToken ?? "").trim();
  const cartSessionId = String(input.kioskCartSessionId ?? "").trim();
  if (!isValidId(orderId) || claimToken.length < 32 || !/^[A-Za-z0-9_-]{8,64}$/.test(cartSessionId)) {
    throw new ValidationError("A kiosk checkout needs its order, live claim and cart session");
  }
  return { orderId, claimToken, cartSessionId };
}

/** A sale that completes an order (a restaurant tab): the draft, the version the till read and the total its bill showed. */
type DraftCheckout = { draftId: string; version: number | null; total: number | null };

/** The error a tab payment gets from a till that is offline: a tab is paid online only (PLAN.md D7), as a kiosk order is. */
export const DRAFT_ONLINE_REQUIRED = "DRAFT_ONLINE_REQUIRED";

function draftCheckoutOf(input: CreateSaleInput): DraftCheckout | null {
  if (input.draftId === undefined || input.draftId === null || input.draftId === "") return null;
  const draftId = String(input.draftId).trim().toLowerCase();
  if (!isValidId(draftId)) throw new ValidationError({ draftId: ["The order this sale completes was not found"] });
  const version = input.draftVersion === undefined || input.draftVersion === null ? null : Number(input.draftVersion);
  if (version !== null && (!Number.isInteger(version) || version < 1)) throw new ValidationError({ draftVersion: ["Send the version you read"] });
  const total = input.draftTotal === undefined || input.draftTotal === null ? null : Number(input.draftTotal);
  if (total !== null && (!Number.isFinite(total) || total < 0)) throw new ValidationError({ draftTotal: ["Send the total of the bill you read"] });
  return { draftId, version, total };
}

/** The sale the key names, if the server already holds it. */
export async function findSaleByClientRequestId(clientRequestId: string): Promise<SaleRecord | null> {
  return readSaleByClientRequestId(clientRequestId);
}

function sortedRows(rows: string[]): string {
  return [...rows].sort().join("|");
}

/**
 * Gift Cards R1 (G1): a key replays only the request it was made for. The
 * till keeps a sale's key across a failed try, so a sale paid again another
 * way after a lost answer must not get the first sale back as if it were this
 * one (the gift card was charged, the cashier took cash too). The tenders
 * (kind and amount) and the lines (product, variant, quantity: what the total
 * is made of) must match; an offline replay resends its payload verbatim, so
 * it always does. Order does not matter. A combo is matched as it was asked
 * for, the combo and how many, not as the parts' lines it was written as.
 */
export function replayMismatch(
  existing: {
    number: string;
    currency: string;
    kioskOrderId?: string | null;
    draftId?: string | null;
    registerId?: string | null;
    lines: ReadonlyArray<{ productId: unknown; variantId?: unknown; qty: number; comboId?: unknown; pack?: { qty: number } | null }>;
    combos?: ReadonlyArray<{ productId: unknown; qty: number }>;
    tenders: ReadonlyArray<{ method: string; amount: number; kind: string; reference?: string; meta?: Record<string, unknown> }>;
  },
  input: Pick<CreateSaleInput, "lines" | "tenders" | "kioskOrderId" | "registerId" | "draftId">,
): string | null {
  const kioskOrderId = input.kioskOrderId ? String(input.kioskOrderId) : null;
  const existingKioskOrderId = existing.kioskOrderId ? String(existing.kioskOrderId) : null;
  if (existingKioskOrderId !== kioskOrderId) {
    return `This request was already used for sale ${existing.number} with a different kiosk order`;
  }
  // A tab's payment replays only for the same tab; its items are the tab's, so a cart left empty matches them.
  const draftId = input.draftId ? String(input.draftId).trim().toLowerCase() : null;
  if ((existing.draftId ? String(existing.draftId) : null) !== draftId) {
    return `This request was already used for sale ${existing.number} with a different order`;
  }
  const linesAsked = !(draftId && (input.lines ?? []).length === 0);
  if (kioskOrderId && String(existing.registerId ?? "") !== String(input.registerId ?? "")) {
    return `This request was already used for sale ${existing.number} at another register`;
  }
  const currency = existing.currency || "USD";
  const tenderRow = (kind: string, amount: unknown) => `${kind}:${quantizeToCurrency(Number(amount) || 0, currency)}`;
  const storedTenders = existing.tenders.filter((tender) => tender.kind === "sale").map((tender) => tenderRow(tender.method, tender.amount));
  const askedTenders = (input.tenders ?? []).map((tender) => tenderRow(String(tender.kind), tender.amount));
  if (sortedRows(storedTenders) !== sortedRows(askedTenders)) {
    return `This request was already used for sale ${existing.number} with a different payment`;
  }
  // Hotel port T2 (posmic POS-160, D-897): the same key with another guest's room is refused, not answered with the first sale.
  const stored = existing.tenders.find((tender) => tender.kind === "sale" && tender.method === "room_charge");
  const asked = (input.tenders ?? []).find((tender) => String(tender.kind) === "room_charge");
  if (stored && asked && !namesSameRoom(stored, asked)) return `This request was already used for sale ${existing.number}, charged to another room`;
  const lineRow = (productId: unknown, variantId: unknown, qty: unknown) => `${String(productId ?? "").trim()}:${variantId ? String(variantId).trim() : ""}:${Number(qty)}`;
  const storedLines = [
    // Posmic CG-37 (D-490): a pack's line as it was asked for: so many packs.
    ...existing.lines.filter((line) => !line.comboId).map((line) => lineRow(line.productId, line.variantId, line.pack ? line.pack.qty : line.qty)),
    ...(existing.combos ?? []).map((combo) => lineRow(combo.productId, null, combo.qty)),
  ];
  const askedLines = (input.lines ?? []).map((line) => lineRow(line.productId, line.variantId, line.qty));
  if (linesAsked && sortedRows(storedLines) !== sortedRows(askedLines)) {
    return `This request was already used for sale ${existing.number} with different items`;
  }
  return null;
}

/**
 * POS-160: a room charge sent again names the guest it was taken for: by the folio or booking, else by what the cashier typed (the
 * booking's number or the room's, both in the stored reference: hotel/folio/room-charge-tender.ts). What is not named is not compared.
 */
function namesSameRoom(stored: { reference?: string; meta?: Record<string, unknown> }, asked: { reference?: unknown; meta?: unknown }): boolean {
  const word = (value: unknown) => String(value ?? "").trim().toLowerCase();
  const meta = (asked.meta && typeof asked.meta === "object" ? asked.meta : {}) as Record<string, unknown>;
  for (const key of ["folioId", "reservationId"]) {
    if (word(meta[key])) return !word(stored.meta?.[key]) || word(meta[key]) === word(stored.meta?.[key]);
  }
  const typed = word(asked.reference);
  // Stored by its booking alone: a room's number typed now cannot be compared.
  if (!word(stored.reference).includes(" · room ") && !/^hr-\d+$/.test(typed)) return true;
  const names = word(stored.reference).split(" · ").flatMap((part) => [part, part.replace(/^room /, "")]);
  return !typed || !word(stored.reference) || word(stored.reference) === typed || names.includes(typed);
}

function replayOf(existing: SaleRecord, input: CreateSaleInput): CreateSaleResult {
  const mismatch = replayMismatch(existing, input);
  if (mismatch) throw new ConflictError(mismatch);
  return { sale: existing, replayed: true };
}

/**
 * Who rang up a replayed offline sale: the outbox survives a sign-out, so
 * the replaying session is often not the cashier who took the money. The
 * named account stands when it exists, may use a till and works this
 * register; anything else falls back to the operator, never to a refusal.
 */
async function resolveOfflineCashier(
  cashierId: string | null | undefined,
  operator: PosOperator,
  place: { locationId: string; registerId: string | null },
): Promise<PosOperator> {
  const id = String(cashierId ?? "").trim();
  if (!id || id === operator.id) return operator;
  const cashier = await loadPosOperatorById(id);
  if (!cashier) return operator;
  const scope = scopeOf({ isOwner: cashier.isOwner, locationIds: cashier.locationIds, registerIds: cashier.registerIds });
  if (!canAccessLocation(scope, place.locationId)) return operator;
  if (place.registerId && scope.registerIds && !scope.registerIds.includes(place.registerId)) return operator;
  return cashier;
}

export async function createSale(
  input: CreateSaleInput,
  actor: SaleActor,
  options: {
    settings?: ISettingsData;
    now?: Date;
    /** BT port wave 8: prices a module set itself, by line index (a restaurant tab's lines as taken), trusted as a quotation's. */
    lineTaxGroups?: boolean;
    expectedTotal?: number;
    trustedPrices?: ReadonlyMap<number, number>;
    jobAdvance?: number;
    warrantyJob?: boolean;
    beforeWrite?: (tx: Tx) => Promise<void>;
    /** BT port wave 2: the stock already left (a sales order's deliveries): the sale moves none (posmic `stockMode: "already_moved"`). */
    stockAlreadyMoved?: boolean;
    /** rst-t3 (RST8, D-373): lines a tab's sale sells beside its own (the service charge), each at its trusted price. */
    extraDraftLines?: ReadonlyArray<{ line: CreateSaleLineInput; price: number }>;
  } = {},
): Promise<CreateSaleResult> {
  const now = options.now ?? new Date();
  const { operator } = actor;
  const kioskCheckout = kioskCheckoutOf(input);
  const draftCheckout = draftCheckoutOf(input);

  // 1. Idempotency, by the key (the unique index holds it), for the same request only (`replayMismatch`).
  const clientRequestId = normalizeKey(input.clientRequestId, CLIENT_REQUEST_ID_PATTERN);
  if (input.clientRequestId && !clientRequestId) throw new ValidationError("The request key is malformed");
  const localReceiptNumber = normalizeKey(input.localReceiptNumber, LOCAL_RECEIPT_NUMBER_PATTERN);
  // A tab is paid online only (PLAN.md D7): a sale from the till's offline queue carrying one is refused, never replayed.
  if (draftCheckout) {
    if (localReceiptNumber || input.localReceiptNumber || input.offlinePass || input.soldAt) {
      throw new ApiError("A tab is paid while the till is online", 422, DRAFT_ONLINE_REQUIRED);
    }
    if (kioskCheckout || input.quotationId) throw new ValidationError({ draftId: ["A sale completes one order: a tab, a kiosk order or a quotation"] });
  }
  let existingSale: SaleRecord | null = null;
  if (clientRequestId) {
    existingSale = await findSaleByClientRequestId(clientRequestId);
    // A kiosk replay is checked only after the actual operator and register
    // are known below. A non-kiosk request may never turn a kiosk key into a
    // read capability for the linked sale.
    if (existingSale && !kioskCheckout && !existingSale.kioskOrderId) return replayOf(existingSale, input);
    if (existingSale && !kioskCheckout && existingSale.kioskOrderId) {
      kioskRefusal("This sale request cannot be replayed without its kiosk checkout", KIOSK_ERROR_CODES.REQUEST_MISMATCH);
    }
  }
  if (!Array.isArray(input.lines) || (input.lines.length === 0 && !draftCheckout)) throw new ValidationError("Items are required");
  if (input.lines.length > MAX_SALE_LINES) throw new ValidationError(`A sale holds at most ${MAX_SALE_LINES} lines`);
  if (input.onCredit && input.deposit) throw new ValidationError("A sale is on credit or part-paid, not both");

  // 2. Who and where.
  if (!hasPermission(operator.permissions, "sales.create")) {
    throw new AuthorizationError("You cannot take a sale");
  }
  // A sale from the till's offline queue (it carries the provisional receipt number). It is held to every
  // check of a sale rung up online. The server's pass (lib/pos/offline-pass.ts) decides only its date and
  // who rang it up, and only when the pass is this register's, no newer one had gone to the register by
  // then, and the sale falls in the window the pass opened. Otherwise it is dated on arrival, under the sender.
  const offlineClaim = input.channel === "pos" && Boolean(localReceiptNumber);
  let locationId: string;
  let registerId: string | null = null;
  let receiptPrefix: string | undefined;
  if (input.channel === "pos") {
    if (!input.registerId) throw new ValidationError("Choose the register this sale is rung up at");
    const till = await loadTillRegister(input.registerId, operator);
    locationId = till.locationId;
    registerId = String(till.register._id);
    receiptPrefix = till.register.receiptPrefix;
  } else {
    const id = String(input.locationId ?? "").trim();
    if (!isValidId(id)) throw new ValidationError("Choose the branch this sale is made at");
    const [branch] = await db.select({ isActive: locations.isActive }).from(locations).where(eq(locations._id, id.toLowerCase())).limit(1);
    if (!branch || branch.isActive === false) throw new NotFoundError("Branch");
    const scope = scopeOf({ isOwner: operator.isOwner, locationIds: operator.locationIds, registerIds: operator.registerIds });
    if (!canAccessLocation(scope, id)) throw new AuthorizationError("You do not have access to this branch");
    locationId = id;
  }
  if (kioskCheckout) {
    if (input.channel !== "pos" || offlineClaim) {
      kioskRefusal("Kiosk orders can only be settled while this till is online", KIOSK_ERROR_CODES.ONLINE_REQUIRED, 422);
    }
    if (!hasPermission(operator.permissions, "pos.kiosk_orders")) {
      throw new AuthorizationError("You cannot settle kiosk orders at this register");
    }
    const [order] = await db
      .select({ id: kioskOrders._id, locationId: kioskOrders.locationId })
      .from(kioskOrders)
      .where(and(eq(kioskOrders._id, kioskCheckout.orderId), eq(kioskOrders.locationId, locationId)))
      .limit(1);
    if (!order) throw new NotFoundError("Kiosk order");
    if (existingSale) {
      if (String(existingSale.kioskOrderId ?? "") !== kioskCheckout.orderId || String(existingSale.registerId ?? "") !== String(registerId ?? "")) {
        kioskRefusal("This kiosk checkout request belongs to a different order or register", KIOSK_ERROR_CODES.REQUEST_MISMATCH);
      }
      return replayOf(existingSale, input);
    }
  } else if (existingSale) {
    // The existing sale was non-kiosk (a kiosk one returned above), but only
    // after its register/location guards have run as they do for a first POST.
    return replayOf(existingSale, input);
  }
  // The order this sale completes, at this branch, still open; its lines are what the sale sells (`draftCartOf`).
  let draft: SaleDraftRecord | null = null;
  let draftCart: DraftCart | null = null;
  if (draftCheckout) {
    // A tab is paid at the till that owns it, never as a back-office invoice (which stands at no register).
    if (input.channel !== "pos" || !registerId) throw new ValidationError({ draftId: ["A tab is paid at a till"] });
    draft = await draftForSale(draftCheckout.draftId, { locationId, operator, registerId });
    if (draftCheckout.version !== null && draft.version !== draftCheckout.version) {
      throw new ConflictError("This order changed meanwhile: load it again", { version: draft.version });
    }
    draftCart = draftCartOf(draft, input.lines);
    // rst-t3: the service charge line after the tab's own, its price trusted.
    for (const extra of options.extraDraftLines ?? []) {
      draftCart.quotedPrices.set(draftCart.lines.length, extra.price);
      draftCart.lines.push(extra.line);
    }
  }
  const settings = options.settings ?? (await getSettingsLean());
  const pos = normalizePosSettings(settings.pos);
  const vouched =
    offlineClaim && registerId
      ? await verifiedOfflineTime({ registerId, pass: input.offlinePass, claimedAt: input.soldAt, now, windowMs: offlineWindowMs(pos) })
      : null;
  const offlineSoldAt = vouched?.at ?? null;
  const offlineReplay = vouched !== null;
  // Who rang it up comes from the pass, which names who was at the till, never from the body.
  const cashier = vouched ? await resolveOfflineCashier(vouched.operatorId, operator, { locationId, registerId }) : operator;
  const tenderSettings = normalizeTenderSettings(settings.tenders);
  const currency = settings.general?.defaultCurrency || "USD";

  // 3. The customer.
  let customer: CustomerSaleView | null = null;
  // A tab's customer is the sale's unless the till names one (or a new one at the counter): the bill's rule too.
  const customerId = draftSaleCustomerId(input, draftCart?.customerId ?? null);
  if (customerId) {
    customer = await requireCustomerForSale(String(customerId));
  } else if (input.customer?.name?.trim()) {
    // The same right M3's counter route asks for: the offline till queues the customer and the sale
    // under the same cashier, so both are refused together or neither.
    if (!hasPermission(cashier.permissions, "customers.create")) throw new AuthorizationError("You do not have permission to add customers");
    customer = (
      await upsertCustomer(
        {
          name: input.customer.name,
          phone: input.customer.phone || undefined,
          email: input.customer.email || undefined,
          clientRequestId: input.customer.clientRequestId || undefined,
          locationId,
        },
        { id: cashier.id, name: cashier.name, scope: scopeOf({ isOwner: cashier.isOwner, locationIds: cashier.locationIds, registerIds: cashier.registerIds }) },
        { source: "pos" },
      )
    ).customer;
  }

  // G12: the salesperson, when Settings → POS asks for one.
  const salespersonId = await resolveSalesperson(input.salespersonId, { mode: pos.salespersonMode, locationId, offlineReplay });

  // CRM §4.10: a coupon's code. A sale from a quotation sells at its prices and discounts, so takes none.
  const couponCode = input.coupon?.code?.trim() || null;
  if (couponCode && input.quotationId) throw new ValidationError("A sale from a quotation takes no coupon: remove the coupon");
  // §4.4: a sale made from a quotation takes its quoted prices and discounts while it is valid (P1, P8).
  const quoted = input.quotationId
    ? await quotationTermsForSale({ quotationId: input.quotationId, lines: input.lines, discount: input.discount }, { locationId, customer, operator, settings, now, offlineReplay: offlineClaim })
    : null;

  // W5-T1 (Posmic W7.T2, D-411): while the restaurant is on, an item the kitchen marked sold out at the branch is not sold
  // anew where it would be made and handed over now: at the counter, at a kiosk order's checkout, from a quotation. A
  // back-office invoice is not the kitchen's day (it bills what was agreed, often for another day), so the mark does not
  // hold it. Paying a tab keeps what it already took, and a sale from the till's offline queue was taken before the mark
  // could reach the till (the money changed hands): both stand.
  const servedNow = input.channel === "pos" || Boolean(input.quotationId);
  if (servedNow && !offlineClaim && !draftCart && restaurantSwitchedOn(settings.restaurant) && (await hasFeature("restaurant"))) {
    await assertNotSoldOut(
      locationId,
      input.lines.map((line) => ({ productId: String(line.productId ?? "").trim().toLowerCase(), variantId: line.variantId ? String(line.variantId).trim().toLowerCase() : null })),
      { now },
    );
  }

  // rst-t1 (posmic RST2): at a restaurant a counter sale's options are priced here and a required group is enforced.
  const lineModifiers = !quoted && !draftCart && restaurantSwitchedOn(settings.restaurant) && (await hasFeature("restaurant")) ? await loadLineModifierCatalog(input.lines) : null;
  // 4–6 and 5b. The lines, the discounts, tax and totals, and what the seat may not do alone: the one
  // pricing engine the form's total and a quotation share (lib/sales/sale-pricing.ts).
  const { combos, sold, discount: discountInput, taxExemption, totals, stored, needs, coupon, couponBase, unpromotedCouponBase } = await priceSaleLines({
    channel: input.channel,
    locationId,
    customer,
    lines: quoted ? quoted.lines : draftCart ? draftCart.lines : input.lines,
    discount: quoted ? quoted.discount : input.discount,
    // A tab's lines sell at their prices as taken, as a quotation's do: no override (lib/sales/sale-drafts.ts).
    quotedPrices: quoted?.quotedPrices ?? draftCart?.quotedPrices ?? (options.trustedPrices as Map<number, number> | undefined),
    lineTaxGroups: options.lineTaxGroups && options.trustedPrices && !quoted && !draftCart
      ? new Map(input.lines.map((line, index) => [index, line.customTaxGroup ?? null]))
      : undefined,
    takenEarlier: draftCart !== null,
    quotedDiscounts: quoted?.quotedDiscounts,
    lineModifiers,
    warrantyJob: options.warrantyJob === true && input.channel === "backoffice",
    taxExempt: input.taxExempt,
    operator,
    settings,
    now,
    offlineClaim,
    offlineSoldAt: offlineSoldAt ?? undefined,
    onCredit: input.onCredit,
    // CRM §4.10: a coupon, checked at 5a; its use is taken below, in the sale's transaction.
    coupon: couponCode ? { code: couponCode, lookupActorId: operator.id } : null,
  });
  // A tab is charged what its bill showed: when the sale now comes to another sum the till reads the bill again.
  if (options.expectedTotal !== undefined && options.expectedTotal !== totals.total) throw new ConflictError("The bill total changed. Preview the bill again.", { code: "FOLIO_CHANGED" });
  if (draftCheckout) assertDraftCharged(draftCheckout.total, totals.total, currency);
  // Past the seat's key or limit, a colleague approves at the till with their PIN. An offline replay is held to
  // the same key and limits: nobody can approve at an offline till, so a replay past them is refused and goes to
  // the till's review list (docs/OFFLINE.md §6).
  const approval = await requireManagerApproval({
    needs,
    approval: input.approval,
    operator,
    place: { locationId, registerId },
    canApprove: input.channel === "pos" && !offlineClaim,
    defaults: pos,
    now,
  });
  // BT port wave 3: modules check the priced sale before anything is written (posmic `validateSaleInput`: MOQ,
  // digital goods). A sale made from a checked document (quotation, sales order invoice, tab) is `back_office`.
  const saleContext: SaleContext = { channel: input.channel === "pos" && !input.quotationId && !options.trustedPrices ? "pos" : "back_office", offlineReplay: offlineClaim };
  await runSaleValidators({
    input,
    lines: sold.map((entry) => ({ productId: entry.item.productId, variantId: entry.item.variantId, kind: entry.item.kind, name: entry.item.name, qty: entry.qty, unitPrice: entry.price })),
    context: saleContext,
    operator,
    now,
    settings,
    buyer: customer ? { id: customer.id, name: customer.name, company: customer.company || null, taxId: customer.taxId || null } : null,
    place: { locationId, registerId },
    approval: input.approval,
  });

  // 7. Tenders, the due, and cash rounding on the cash part.
  const jobAdvance = Math.max(0, options.jobAdvance ?? 0);
  const allowPartial = Boolean(input.onCredit || input.deposit || jobAdvance > 0);
  if (input.deposit) {
    if (!tenderSettings.allowDeposits) throw new ValidationError("Deposits are not switched on in Settings → Payments");
    if (!customer) throw new ValidationError("Choose the customer a deposit is for");
  }
  if (input.onCredit) {
    if (!customer) throw new ValidationError("Choose the customer a credit sale is for");
  }
  const cashTenders = input.tenders.filter((tender) => getTenderKind(tender.kind)?.cash);
  const nonCashPaid = quantizeToCurrency(
    input.tenders.filter((tender) => !getTenderKind(tender.kind)?.cash).reduce((sum, tender) => sum + (Number(tender.amount) || 0), 0),
    currency,
  );
  const rounded = roundSaleForCash({
    exactTotal: totals.total,
    nonCashPaid,
    hasCash: cashTenders.length > 0 && !allowPartial,
    rounding: tenderSettings.cashRounding,
    currency,
  });
  const total = rounded.total;
  // Give kiosk checkout its stable policy error before the ordinary tender
  // validator reports a generic insufficient-payment message. `amount` is
  // the credited part of each tender, so fully-covering split tenders pass.
  if (kioskCheckout) {
    const tendered = quantizeToCurrency(input.tenders.reduce((sum, tender) => sum + Math.max(0, Number(tender.amount) || 0), 0), currency);
    if (input.onCredit || input.deposit || tendered + 0.000001 < total) {
      kioskRefusal("Kiosk orders must be paid in full at the counter", KIOSK_ERROR_CODES.FULL_PAYMENT_REQUIRED, 422);
    }
  }
  const checked = await checkSaleTenders({
    tenders: input.tenders,
    allowPartial,
    context: {
      total,
      currency,
      channel: input.channel,
      phase: "sale",
      customer,
      operator,
      offlineReplay,
      clientRequestId,
      settings: { tenders: tenderSettings },
      // BT port wave 9: the sale's branch and the module that made it (a hotel folio's final bill), for a module's tender.
      context: { locationId, source: input.source ?? null },
    },
  });
  const due = checked.due;
  if (kioskCheckout && (input.onCredit || input.deposit || due !== 0)) {
    kioskRefusal("Kiosk orders must be paid in full at the counter", KIOSK_ERROR_CODES.FULL_PAYMENT_REQUIRED, 422);
  }
  if (due > 0 && (!allowPartial || (!input.onCredit && !input.deposit && due > jobAdvance + 0.000001))) throw new ValidationError("The payments do not cover the sale");
  const dueKind = due > 0 ? (input.onCredit || jobAdvance > 0 ? "credit" : "deposit") : null;

  // When the counter took the money, and which drawer it went into.
  const soldAt = offlineSoldAt ?? now;
  const registerSessionId = await resolveSaleSession({
    registerId,
    registerSessionId: input.registerSessionId,
    registerSessionKey: input.registerSessionKey,
    required: input.channel === "pos" && pos.requireOpenRegister,
    isReplay: offlineReplay,
    soldAt: offlineReplay ? soldAt : undefined,
  });

  // The number is taken outside the transaction: a sale that rolls back leaves a gap, never a duplicate.
  const number = await nextDocumentNumberFor("sale", {
    prefix: receiptPrefix,
    seedFrom: { column: sales.number },
    locationId,
    settings,
  });
  const saleId = newId();
  const lineIds = sold.map(() => newId());
  // The stylists the lines name that are the shop's employees (read before the transaction).
  const providerOfLine = (line: unknown) => (line as { providerEmployeeId?: string | null }).providerEmployeeId ?? null;
  const providerIds = await knownProviderIds(sold.map((entry) => ({ providerEmployeeId: providerOfLine(entry.line) })));
  const comboIds = new Map([...combos.keys()].map((cartIndex) => [cartIndex, newId()]));
  const stockKey = `sale:${clientRequestId ?? String(saleId)}`;

  const exchangeReturns = input.tenders
    .map((tender, index) => ({ tender, index }))
    .filter(({ tender }) => tender.meta && typeof tender.meta.exchangeReturnId === "string");

  let afterCommit: (() => Promise<void>) | null = null;
  let oversold: SaleRecord["oversoldLines"] = undefined;
  let serialConflicts: SerialConflict[] = [];
  // Kiosk mode: the shelves the stock leaves, the branch's own or those it sells from.
  const stockAt = await stockLocationOf(locationId);
  const written = await inStockTransaction("sale.create", async (tx) => {
    afterCommit = null;
    oversold = undefined;
    await options.beforeWrite?.(tx);
    // Lock before any stock/tender write. This is the lock order every kiosk
    // checkout follows: kiosk order, then the ordinary sale/stock writers.
    let kioskOrder: typeof kioskOrders.$inferSelect | null = null;
    if (kioskCheckout) {
      const [locked] = await tx
        .select()
        .from(kioskOrders)
        .where(and(eq(kioskOrders._id, kioskCheckout.orderId), eq(kioskOrders.locationId, locationId)))
        .for("update")
        .limit(1);
      if (!locked) throw new NotFoundError("Kiosk order");
      if (locked.saleId) {
        // A second request can have read the idempotency table just before
        // the first transaction committed, then waited for this order lock.
        // Once it gets the lock, return that exact linked sale only for the
        // same request key; a different key never learns the linked outcome.
        const linkedSale = await readSale(locked.saleId, tx);
        if (linkedSale && clientRequestId && linkedSale.clientRequestId === clientRequestId) return linkedSale;
        kioskRefusal("This kiosk order has already been settled", KIOSK_ERROR_CODES.ORDER_TAKEN);
      }
      if (!maySettleKioskOrder({ storedStatus: locked.status, expiresAt: locked.expiresAt, payableUntil: locked.payableUntil, now })) {
        kioskRefusal("This kiosk order has passed its payment cutoff", KIOSK_ERROR_CODES.ORDER_CUTOFF);
      }
      if (!registerId || !kioskClaimMatches(locked, {
        operatorId: operator.id,
        registerId,
        cartSessionId: kioskCheckout.cartSessionId,
        claimToken: kioskCheckout.claimToken,
        now,
      })) {
        kioskRefusal("The kiosk order claim is no longer valid", KIOSK_ERROR_CODES.CLAIM_LOST);
      }
      kioskOrder = locked;
    }
    // The order's row is claimed first, as the kiosk order's is: a second payment of the same tab waits here and is
    // refused, or, when it is this request's retry, answers the sale its twin wrote (a fresh snapshot after the wait).
    if (draft) {
      const [paid] = await tx.select({ id: sales._id, clientRequestId: sales.clientRequestId }).from(sales).where(eq(sales.draftId, draft._id)).limit(1);
      if (paid) {
        const linkedSale = clientRequestId && paid.clientRequestId === clientRequestId ? await readSale(paid.id, tx) : null;
        if (linkedSale) return linkedSale;
        throw new ConflictError("This order is already completed", { status: "completed" });
      }
      await completeDraftForSale(tx, { draftId: draft._id, locationId, now, version: draftCheckout?.version ?? draft.version });
    }
    // P11: the quotation's row held first, so a second conversion waits here and is refused.
    if (quoted) await claimQuotationInSale(tx, quoted, settings, now);
    // Stock leaves through the ledger, a combo's parts as any line. Untracked lines are skipped by it.
    const stockLines: StockLineInput[] = options.stockAlreadyMoved ? [] : sold.map(({ item, qty }, index) => ({
      productId: item.productId,
      variantId: item.variantId,
      locationId: stockAt,
      qty: -qty,
      kind: "sale",
      ref: String(lineIds[index]),
      source: { kind: "sale", id: String(saleId), number },
      at: soldAt,
    }));
    const ledger = await applyStockMovements(stockLines, {
      key: stockKey,
      actor: { userId: cashier.id, name: cashier.name },
      channel: input.channel === "pos" ? "pos" : "backoffice",
      // Below zero only as the till's own setting allows (the product's Sell below zero at the POS, or Settings → POS),
      // offline as online: a queued sale short of stock is refused and goes to the till's review list, where a
      // manager puts the stock right and sends it again. G11: expired batches only with the override
      // (`pos.sell_expired` and "sell anyway"), offline as online.
      allowExpired: input.allowExpired === true && hasPermission(cashier.permissions, "pos.sell_expired"),
      tx,
      at: soldAt,
    }).catch((error: unknown) => {
      throw combos.size > 0 ? atCartLines(error, sold) : error;
    });
    afterCommit = ledger.afterCommit;
    const applied = new Map(ledger.lines.map((line) => [line.index, line]));
    oversold = ledger.lines
      .filter((line) => line.oversold)
      .map((line) => ({
        productId: line.productId,
        variantId: line.variantId ?? null,
        name: sold[line.index]!.item.name,
        requested: -line.qty,
        available: line.qtyAfter - line.qty,
      }));

    // The customer's account.
    if (due > 0 && customer) {
      const advanceCovered = Math.min(due, jobAdvance);
      const creditDue = quantizeToCurrency(due - advanceCovered, currency);
      if (dueKind === "credit" && creditDue > 0) {
        const decision = await reserveCustomerDue(customer.id, creditDue, { tx, currency });
        if (!decision.allowed) {
          const why =
            decision.reason === "no_credit"
              ? "This customer has no credit limit"
              : decision.reason === "over_limit"
                ? `This sale would take the customer past their credit limit (${quantizeToCurrency(decision.available, currency)} ${currency} left)`
                : decision.reason === "archived"
                  ? "This customer is archived"
                  : "Enter a valid amount";
          throw new ValidationError(why);
        }
      }
      const balanceIncrease = dueKind === "credit" ? advanceCovered : due;
      if (balanceIncrease > 0) await adjustCustomerDue(customer.id, balanceIncrease, { tx, currency });
    }

    const lines: SaleLineRecord[] = sold.map(({ cartIndex, item, line, qty, note, combo, qtyEach, modifiers, pack }, index) => {
      // The order's line this one sells (a combo's parts name the combo's line), with the options it was taken with.
      const fromDraft = draftCart?.facts[cartIndex];
      const storedLine = stored.lines[index]!;
      const taxLine = totals.document.lines[index]!;
      const moved = applied.get(index);
      const snapshot = buildLineTaxSnapshot(taxLine, totals.inclusive);
      return {
        _id: lineIds[index]!,
        productId: item.productId,
        variantId: item.variantId ?? null,
        kind: item.kind,
        name: item.name,
        productName: item.productName,
        ...(item.variantName ? { variantName: item.variantName } : {}),
        ...(item.sku ? { sku: item.sku } : {}),
        ...(item.barcode ? { barcode: item.barcode } : {}),
        ...(item.image ? { image: item.image } : {}),
        unit: { _id: item.unit._id ?? null, name: item.unit.name, symbol: item.unit.symbol, decimals: item.unit.decimals },
        qty,
        unitPrice: storedLine.price,
        ...(moved?.unitCost !== undefined ? { unitCost: moved.unitCost } : item.unitCost !== undefined ? { unitCost: item.unitCost } : {}),
        // G11: the batches the units came from (a return goes back into them).
        ...(moved?.batches && moved.batches.length > 0 ? { batches: moved.batches } : {}),
        ...(storedLine.lineDiscount ? { lineDiscount: storedLine.lineDiscount } : {}),
        saleDiscount: taxLine.discount,
        amount: roundMoney(storedLine.price * qty - (storedLine.lineDiscount?.amount ?? 0)),
        tax: taxLine.rate > 0 || snapshot.components.length > 0
          ? { rate: snapshot.rate, taxable: snapshot.taxable, tax: snapshot.tax, components: snapshot.components.map((component) => ({ ...component, rateId: String(component.rateId) })) }
          : null,
        taxGroupId: taxLine.groupId ? String(taxLine.groupId) : null,
        // G8: how the group's sales are reported, as it stood when sold.
        ...(snapshot.treatment ? { taxTreatment: snapshot.treatment } : {}),
        ...(note?.trim() ? { note: note.trim().slice(0, 1000) } : {}),
        // A service's stylist (a combo's service parts take the combo line's).
        ...((): { providerEmployeeId?: string } => {
          const provider = lineProviderOf(item.kind, providerOfLine(line), providerIds);
          return provider ? { providerEmployeeId: provider } : {};
        })(),
        ...(item.kind === "gift_card" && line.giftCard
          ? {
              giftCard: {
                reloadCardId: line.giftCard.reloadCardId && isValidId(line.giftCard.reloadCardId) ? line.giftCard.reloadCardId.toLowerCase() : null,
                ...(line.giftCard.recipientEmail?.trim() ? { recipientEmail: line.giftCard.recipientEmail.trim().toLowerCase().slice(0, 320) } : {}),
              },
            }
          : {}),
        returnedQty: 0,
        ...(moved?.oversold ? { oversold: true } : {}),
        ...(combo ? { comboId: comboIds.get(combo.cartIndex)!, comboQtyEach: qtyEach } : {}),
        ...(fromDraft ? { draftLineId: fromDraft.draftLineId, ...(!combo && fromDraft.modifiers.length > 0 ? { modifiers: fromDraft.modifiers } : {}) } : !combo && modifiers?.length ? { modifiers } : {}),
        // Posmic CG-37 (D-490): the pack it was sold in, its factor then and how many.
        ...(pack ? { pack } : {}),
      };
    });
    // The combos as the customer took them, at the shelf's prices (tax-inclusive when prices are), as a receipt prints them.
    const comboRecords: SaleComboRecord[] = [...combos.values()].map((combo) => ({
      _id: comboIds.get(combo.cartIndex)!,
      productId: combo.item.productId,
      name: combo.item.name,
      ...(combo.item.sku ? { sku: combo.item.sku } : {}),
      ...(combo.item.barcode ? { barcode: combo.item.barcode } : {}),
      qty: combo.qty,
      unitPrice: combo.unitPrice,
      listTotal: combo.pricing.listTotal,
      priceMode: combo.priceMode,
      ...(combo.percentOff !== undefined ? { percentOff: combo.percentOff } : {}),
      extraDiscount: combo.pricing.extra,
      returnedQty: 0,
    }));

    const tenders: SaleTenderRecord[] = checked.tenders.map((tender) => ({
      ...tender,
      collectedAt: soldAt,
      collectedBy: cashier.id,
      ...(registerSessionId ? { sessionId: registerSessionId } : {}),
    }));

    const doc: NewSaleRecord = {
      _id: saleId,
      number,
      channel: input.channel,
      locationId,
      registerId,
      registerSessionId,
      cashierId: cashier.id,
      salespersonId,
      customerId: customer ? customer.id : null,
      ...(customer ? { customerName: customer.name } : {}),
      // G2: their tax ID as it stands now, for the invoice.
      ...(customer?.taxId ? { customerTaxId: customer.taxId } : {}),
      currency,
      lines,
      ...(comboRecords.length > 0 ? { combos: comboRecords } : {}),
      subtotal: stored.subtotal,
      discount: stored.discount,
      ...(discountInput
        ? {
            discountMeta: {
              type: discountInput.type,
              value: discountInput.value,
              ...(discountInput.reason ? { reason: String(discountInput.reason).trim().slice(0, 500) } : {}),
              ...(discountInput.note ? { note: String(discountInput.note).trim().slice(0, 1000) } : {}),
            },
          }
        : {}),
      // CRM §4.10: the coupon's discount as computeSaleTotals took it, told apart by its source.
      ...(coupon
        ? { discountMeta: { ...coupon.discount, reason: "coupon", source: "coupon" as const, couponId: coupon.couponId, code: coupon.code } }
        : {}),
      tax: totals.tax,
      pricesIncludeTax: totals.inclusive,
      ...(taxExemption ? { taxExemption: { ...taxExemption, by: operator.id, at: now } } : {}),
      ...(rounded.adjustment !== 0
        ? { rounding: { increment: tenderSettings.cashRounding.increment, mode: tenderSettings.cashRounding.mode, adjustment: rounded.adjustment } }
        : {}),
      total,
      tenders,
      paidAmount: checked.paid,
      due,
      dueKind,
      paymentStatus: due <= 0 ? "paid" : checked.paid > 0 ? "partially_paid" : "unpaid",
      ...(due <= 0 ? { paidAt: soldAt } : {}),
      status: "completed",
      returnedTotal: 0,
      ...(input.note?.trim() ? { note: input.note.trim().slice(0, 2000) } : {}),
      ...(clientRequestId ? { clientRequestId } : {}),
      ...(kioskCheckout ? { kioskOrderId: kioskCheckout.orderId } : {}),
      ...(draft ? { draftId: draft._id } : {}),
      ...(localReceiptNumber ? { localReceiptNumber } : {}),
      soldAt,
      ...(offlineReplay ? { syncedAt: now } : {}),
      ...(oversold && oversold.length > 0 ? { oversoldLines: oversold } : {}),
      ...(approval ? { approvals: [approval] } : {}),
      stockKey,
      enteredBy: actor.sessionUserId,
    };

    // The sale's rows first: an exchange's claim, a tender's settlement and the hooks' rows name it.
    try {
      await insertSale(tx, doc);
    } catch (error) {
      // One sale per order (`sales_draft_id_key`): the claim above refuses a second first; the index holds it whatever writes.
      if (uniqueViolationConstraint(error) === "sales_draft_id_key") throw new ConflictError("This order is already completed", { status: "completed" });
      if (isDuplicateKeyError(error) && clientRequestId) throw new DuplicateSale(clientRequestId);
      throw error;
    }
    if (kioskCheckout && kioskOrder) {
      const nextStatus = kioskOrder.handoverMode === "at_payment" ? "handed_over" : "paid";
      const linked = await tx
        .update(kioskOrders)
        .set({
          status: nextStatus,
          saleId,
          paidAt: now,
          ...(nextStatus === "handed_over" ? { handedOverAt: now, handedOverBy: operator.id } : {}),
          claimedBy: null,
          claimedRegisterId: null,
          claimedSessionId: null,
          claimTokenHash: null,
          claimedAt: null,
          claimExpiresAt: null,
        })
        .where(and(
          eq(kioskOrders._id, kioskOrder._id),
          eq(kioskOrders.locationId, locationId),
          isNull(kioskOrders.saleId),
          eq(kioskOrders.claimedBy, operator.id),
          eq(kioskOrders.claimedRegisterId, registerId!),
          eq(kioskOrders.claimedSessionId, kioskCheckout.cartSessionId),
          gt(kioskOrders.claimExpiresAt, now),
          inArray(kioskOrders.status, ["placed", "expired"]),
        ))
        .returning({ id: kioskOrders._id });
      if (linked.length !== 1) kioskRefusal("The kiosk order changed while it was being settled", KIOSK_ERROR_CODES.CLAIM_LOST);
    }
    if (quoted) await markQuotationConverted(tx, quoted, { _id: saleId, number }, { userId: cashier.id, name: cashier.name }, now);
    serialConflicts = await sellSaleSerials(tx, {
      saleId: String(saleId),
      locationId: stockAt,
      customerId: customer ? customer.id : null,
      soldAt,
      offlineReplay,
      cashierId: cashier.id,
      settings,
      sold,
      lineIds,
    });

    // CRM §4.10: the coupon's use, with its row locked and its rules judged again.
    if (coupon) {
      await redeemCouponInSale(tx, {
        checked: coupon,
        saleId: String(saleId),
        locationId,
        customerId: customer ? customer.id : null,
        base: couponBase,
        unpromotedBase: unpromotedCouponBase,
        amount: totals.discountAmount,
        loyalty: settings.loyalty,
        now,
      });
    }

    // An exchange spends a return's refund: claim it so it is spent once.
    for (const { tender } of exchangeReturns) {
      const returnId = String(tender.meta!.exchangeReturnId);
      if (!isValidId(returnId)) throw new ValidationError("The exchange's return was not found");
      const [claimed] = await tx
        .update(saleReturns)
        .set({ exchangeSaleId: saleId })
        .where(
          and(
            eq(saleReturns._id, returnId.toLowerCase()),
            eq(saleReturns.refundMethod, "exchange"),
            isNull(saleReturns.exchangeSaleId),
            // Not one settled by hand meanwhile (Q1: turned into store credit or paid out in cash).
            or(isNull(saleReturns.exchangeSettled), lte(saleReturns.exchangeSettled, 0)),
            eq(saleReturns.locationId, locationId),
          ),
        )
        .returning({ total: saleReturns.total, refundAmount: saleReturns.refundAmount });
      if (!claimed) throw new ValidationError("The exchange's return was not found, or its refund was already used");
      // What the return paid out as the exchange: its total less the due and what went back to
      // points, a gift card or store credit (L1's balances first).
      if (quantizeToCurrency(Number(tender.amount), currency) > (claimed.refundAmount ?? claimed.total) + 0.000001) {
        throw new ValidationError("The exchange pays at most what the return refunded");
      }
    }

    const created = (await readSale(saleId, tx))!;
    // An exchange's refund is the customer's credit: it never buys a gift card (R5).
    if (exchangeReturns.length > 0) assertPaidByBalancesFits(created, currency);
    // Each tender takes its money now that the sale exists (L1's kinds).
    const settlements = await settleSaleTenders(created, { tx, operator, currency, now });
    if (settlements.size > 0) {
      await setTenderSettlements(tx, saleId, settlements);
      for (const [index, settlement] of settlements) created.tenders[index]!.settlement = settlement;
    }
    await runSaleHooksInTransaction({ sale: created, operator, tx, now, offlineReplay, input, context: saleContext });
    return created;
  }).catch(async (error: unknown) => {
    // A concurrent retry of the SAME sale committed first: hand that one back.
    if (error instanceof DuplicateSale) {
      const committed = await findSaleByClientRequestId(error.clientRequestId);
      if (committed) return committed;
    }
    throw error;
  });

  if (!written) throw new ConflictError("The sale could not be written");
  const replayed = written.clientRequestId === clientRequestId && String(written._id) !== String(saleId);
  if (replayed) return replayOf(written, input);

  // P14: an offline sale's combo is sold as it stands now; the log says when that is not what the till sold.
  const recipeChanged = offlineReplay ? [...combos.values()].filter((combo) => combo.recipeChanged).map((combo) => combo.item.name) : [];

  // accounting: sale (lines at unitPrice/unitCost, tax, discount, rounding.adjustment, tenders by method, due by dueKind)
  if (afterCommit) await (afterCommit as () => Promise<void>)();
  await runSaleHooksAfterCommit({ sale: written, operator, now, offlineReplay });
  await notifySerialConflicts({ saleId: String(written._id), saleNumber: written.number, locationId, conflicts: serialConflicts });
  await postSaleSafely(written._id);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "sale",
    resourceId: String(written._id),
    resourceName: written.number,
    changes: {
      summary: `${input.channel === "pos" ? "Sale" : "Invoice"} ${written.number}: ${written.total} ${currency}${
        due > 0 ? `, ${due} ${currency} ${dueKind === "credit" ? "on account" : "still to pay"}` : ""
      }${offlineReplay ? ` (taken offline as ${localReceiptNumber})` : ""}${
        offlineClaim && !offlineReplay ? ` (sent from the till's queue as ${localReceiptNumber} without a valid offline pass: checked as an online sale)` : ""
      }${approvalNote(approval)}${recipeChanged.length > 0 ? ` (sold as the combo holds it now, changed since it was rung up offline: ${recipeChanged.join(", ")})` : ""}`,
    },
    metadata: {
      channel: input.channel,
      locationId,
      registerId,
      cashierId: cashier.id,
      ...(salespersonId ? { salespersonId: String(salespersonId) } : {}),
      total: written.total,
      currency,
      lines: written.lines.length,
      tenders: written.tenders.map((tender) => ({ method: tender.method, amount: tender.amount })),
      ...(oversold && (oversold as unknown[]).length > 0 ? { oversold } : {}),
      ...approvalMetadata(approval),
      ...(offlineClaim && !offlineReplay ? { offlinePassRefused: true } : {}),
      ...(coupon ? { coupon: { id: coupon.couponId, code: coupon.code, amount: totals.discountAmount } } : {}),
      ...(recipeChanged.length > 0 ? { comboItemsChanged: recipeChanged } : {}),
    },
  });
  if (quoted) await auditQuotationConverted(actor.audit, quoted, { _id: String(written._id), number: written.number });
  return { sale: written, replayed: false };
}

/**
 * CRM 2 P36: serials follow the written sale lines. The stock ledger moved the
 * quantities first; this records the individual units and flags an offline
 * replay conflict without refusing the sale that already happened.
 */
function sellSaleSerials(
  tx: Tx,
  params: {
    saleId: string;
    locationId: string;
    customerId: string | null;
    soldAt: Date;
    offlineReplay: boolean;
    cashierId: string;
    settings: ISettingsData;
    sold: readonly SoldLine<CreateSaleLineInput>[];
    lineIds: readonly string[];
  },
): Promise<SerialConflict[]> {
  return sellSerials(tx, {
    saleId: params.saleId,
    locationId: params.locationId,
    customerId: params.customerId,
    soldAt: params.soldAt,
    timeZone: params.settings.general?.timezone || "UTC",
    offlineReplay: params.offlineReplay,
    userId: params.cashierId,
    lines: params.sold.map((entry, index) => ({
      productId: entry.item.productId,
      variantId: entry.item.variantId,
      qty: entry.qty,
      refLineId: String(params.lineIds[index]),
      serials: entry.combo ? null : (entry.line.serials ?? null),
    })),
  });
}

class DuplicateSale extends Error {
  constructor(readonly clientRequestId: string) {
    super("duplicate sale");
  }
}

/** A sale's lines as the till re-reads them: what the catalogue says each is now. */
export type { SellableItem };
