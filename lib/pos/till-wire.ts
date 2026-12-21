/**
 * W3.1 (D-237): where the till's native routes meet Posify's till. The browser till calls only native routes
 * (R-01: `/api/v1/pos/…`, `/api/v1/till/…`, `/api/v1/sync/…`, the counter customer and the drafts), and they
 * speak the R2 wire (R-17, D-101): every amount, quantity, cost and rate is a decimal string ("1155.5"), where
 * Posify's terminal, its dialogs and its arithmetic read numbers. `tillNumbers` turns the wire's decimals back
 * into the numbers Posify's components were written against, by the field's name: a string under one of
 * `TILL_DECIMAL_KEYS` that reads as a decimal becomes a number; everything else passes through as sent.
 *
 * The names are the decimal fields of the till's responses in the API's own document
 * (packages/contracts/openapi.json): `tests/pos/till-wire.test.ts` reads it and fails on a decimal field
 * missing here, or on a text field that shares a name with one outside the subtrees left alone below.
 *
 * Requests need nothing: every native body takes a decimal string or a JSON number (`decimalIn`), so Posify's
 * numbers go out as they are.
 */
import { EVERY_PAGE_MAX_PAGES, everyPage, type CursorPage } from "@/lib/api/every-page";

/** The decimal fields of the till's answers (money, quantities, costs, rates and fractions). */
export const TILL_DECIMAL_KEYS: ReadonlySet<string> = new Set([
  "adjustment",
  "advance",
  "allocatedAmount",
  "amount",
  "available",
  "balance",
  "balanceAfter",
  "base",
  "cashDropped",
  "cashIn",
  "cashLeft",
  "cashOut",
  "cashOutAmount",
  "cashTaken",
  "change",
  "comparePrice",
  "counted",
  "creditLimit",
  "defaultFloat",
  "denominations",
  "discount",
  "discountCapPercent",
  "discountPercent",
  "discountTotal",
  "due",
  "estimatedTotal",
  "expected",
  "expectedCash",
  "fixed",
  "gross",
  "grossSales",
  "groupDiscountPercent",
  "held",
  "increment",
  "initialValue",
  "itemCount",
  "lineTotal",
  "loaded",
  "maxFloat",
  "maxRedeemPercent",
  "maxValue",
  "minValue",
  "openingExpected",
  "openingFloat",
  // Android v1 W5 (the exchange payout at the till, POST /till/returns/:id/exchange-credit): what was paid out and what is left.
  "paid",
  "paidAmount",
  "pointsPerUnit",
  "price",
  "priceChangePercent",
  "qty",
  "qtyEach",
  "quantity",
  "rate",
  "receipts",
  "receiptsCash",
  "coreDepositsIn",
  "coreDepositsOut",
  "redeemed",
  "refundAmount",
  "refundLeft",
  "refundedAmount",
  "refunds",
  "remaining",
  // P3B (D-670): a drawer's rental cash in and out (the X and Z reports).
  "rentalCashIn",
  "rentalCashOut",
  "requested",
  "returnable",
  "returnedQty",
  "returnedTotal",
  "rounding",
  "saleDiscount",
  "serviceCharge",
  "serviceChargeTax",
  "stock",
  "storeCredit",
  "subtotal",
  "tare",
  "tareQty",
  "tax",
  "taxTotal",
  "taxable",
  "tendered",
  "tip",
  "tipPayouts",
  "tipRefundable",
  "tips",
  "total",
  "totalVariance",
  "unallocatedAmount",
  "unspent",
  "unitCost",
  "unitPrice",
  "value",
  "valuePerPoint",
  "variance",
  "varianceApprovalLimit",
  // CG-35 (D-469): a sale's and a return's channel fees, and each fee's figures (its fee, the order's amount, free from).
  "channelFees",
  "channelFeesTax",
  "fee",
  "orderAmount",
  "freeFrom",
  // CG-37 (D-490): a pack's base units (a product's packs, a sale line's pack).
  "factor",
  // CG-43 (D-496): a customer's contract line (`contractPrices`): its percent off and its minimum quantity.
  "percentOff",
  "minQty",
  // CG-47 (D-500): a product's and a variant's own prices by restaurant channel (a map of amounts), which till-core's
  // `priceOnChannel` takes only as numbers: left as strings, the kiosk's checkout fell back to the branch's price.
  "channelPrices",
]);

/**
 * Subtrees passed through unread: a variant's option values (`{ name, value }` text, "42" a size, not money),
 * and the open maps a tender, a draft line or a sale carries for a module (D-101: "passed through unread").
 */
export const TILL_TEXT_SUBTREES: ReadonlySet<string> = new Set(["optionValues", "options", "meta", "settlement", "modifiers", "extensions", "fiscal"]);

/** A decimal as the wire writes it (at most 6 places, a sign, no exponent). */
const DECIMAL = /^-?\d+(?:\.\d+)?$/;

function decimalOf(value: unknown): unknown {
  if (typeof value === "string" && DECIMAL.test(value)) {
    const number = Number(value);
    return Number.isFinite(number) ? number : value;
  }
  if (Array.isArray(value)) return value.map(decimalOf);
  return value;
}

/** The answer with its decimal strings as numbers (a fresh copy; the input is not changed). */
export function tillNumbers<T = unknown>(value: unknown): T {
  return convert(value, null) as T;
}

function convert(value: unknown, key: string | null): unknown {
  const decimalField = key !== null && TILL_DECIMAL_KEYS.has(key);
  // A decimal field: its string, or a list of them (`denominations`), as numbers.
  if (decimalField && (typeof value === "string" || (Array.isArray(value) && value.every((each) => typeof each !== "object" || each === null)))) return decimalOf(value);
  if (Array.isArray(value)) return value.map((each) => convert(each, key));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [name, child] of Object.entries(value as Record<string, unknown>)) {
      if (TILL_TEXT_SUBTREES.has(name)) out[name] = child;
      // An object under a decimal field is a map of amounts by name (a drawer's `expected` by tender kind) or an
      // amount's parts (`tax: { rate, tax, components }`, `discount: { type, value }`): its decimal strings are
      // amounts whatever their names; its other children are walked as usual.
      else if (decimalField && typeof child === "string") out[name] = decimalOf(child);
      else out[name] = convert(child, name);
    }
    return out;
  }
  return value;
}

/** A native answer's JSON, its decimals as numbers: `fetch(…).then(tillJson)` where Posify read `res.json()`. */
export async function tillJson<T = unknown>(response: Response): Promise<T> {
  return tillNumbers<T>(await response.json());
}

/** A native list's page (R-13: `{ items, nextCursor }`). */
export type { CursorPage } from "@/lib/api/every-page";

/** The most pages a whole-list walk reads (a picker's list: branches, approvers, salespeople, operators, waiters). */
export const TILL_WALK_PAGES = EVERY_PAGE_MAX_PAGES;

/**
 * Every item of a short native list, page by page (Posify's routes answered these whole): the UI kit's walk
 * (`@/lib/api/every-page`, step 0: one walk for the till, the back office and the console). The walk stops at the last page or after
 * `TILL_WALK_PAGES` pages, so a list longer than a picker can show is cut, never read for ever.
 */
export async function walkPages<T>(read: (cursor: string | undefined) => Promise<CursorPage<T>>, maxPages = TILL_WALK_PAGES): Promise<T[]> {
  return everyPage(read, maxPages);
}
