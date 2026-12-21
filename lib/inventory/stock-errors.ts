import { ConflictError } from "@/lib/api/errors";
import type { StockShortage } from "@/lib/inventory/stock-types";

/**
 * A back-office movement (or a till sale that may not oversell) asked for
 * more than a level holds. Nothing was written. `details.shortages` names each
 * line so a screen can mark the rows.
 */
export class InsufficientStockError extends ConflictError {
  readonly shortages: StockShortage[];

  constructor(shortages: StockShortage[]) {
    super("Insufficient stock", { shortages });
    this.name = "InsufficientStockError";
    this.code = "INSUFFICIENT_STOCK";
    this.shortages = shortages;
  }
}

/** G11: one sale line that could only be filled from expired batches. */
export interface ExpiredStockLine {
  index: number;
  productId: string;
  variantId: string | null;
  locationId: string;
  /** Units the line would have taken from expired batches. */
  expiredQty: number;
  batches: Array<{ number: string; expiry: string | null }>;
}

/**
 * G11: a sale would have taken units from batches past their expiry, and
 * nobody allowed it (`pos.sell_expired` and the till's "sell anyway"). Nothing
 * was written. Write the expired stock off (an adjustment, reason Expired), or
 * sell it with the override.
 */
export class ExpiredStockError extends ConflictError {
  readonly lines: ExpiredStockLine[];

  constructor(lines: ExpiredStockLine[]) {
    super("Only expired stock is left for some items", { expired: lines });
    this.name = "ExpiredStockError";
    this.code = "EXPIRED_STOCK";
    this.lines = lines;
  }
}

/** The key was used before for a different set of lines: a client bug, never a retry. */
export class StockKeyReusedError extends ConflictError {
  constructor(key: string) {
    super("This stock request key was already used for a different request", { key });
    this.name = "StockKeyReusedError";
    this.code = "STOCK_KEY_REUSED";
  }
}
