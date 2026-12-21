import type { Tx } from "@/lib/pg/transaction";
import type { StockMovementKind, StockSourceKind } from "@/lib/inventory/stock-kinds";
import type { StockChannel } from "@/lib/inventory/negative-stock";

/**
 * The vocabulary of the stock ledger's one entry point,
 * `applyStockMovements` (lib/inventory/stock-ledger.ts). Types only, so
 * screens and the till may import them.
 */

/** The document a movement came from. */
export interface StockSource {
  kind: StockSourceKind;
  id?: string | null;
  /** The document's number, as the person knows it (`SAL-000012`). */
  number?: string;
}

/** Who did it. Absent for the system (a cron job, a replayed offline sale with no operator). */
export interface StockActor {
  userId?: string | null;
  name?: string;
}

export interface StockLineInput {
  productId: string;
  /** Absent or null for a product without variants; required for one with. */
  variantId?: string | null;
  locationId: string;
  /** Signed: + arrives, − leaves. Its sign must agree with `kind`. */
  qty: number;
  kind: StockMovementKind;
  /**
   * What one unit cost. On an inbound line it moves the branch's average
   * (D-E7); on an outbound line it is recorded as given (a purchase return at
   * the bill's cost) and otherwise defaults to the branch's average right
   * now. Absent is "unknown", never 0.
   */
  unitCost?: number | null;
  /** The line's identity inside the call (a sale line's id); defaults to its position. */
  ref?: string;
  source?: StockSource;
  reason?: string;
  /** This line may take its level below zero whatever the policy says. */
  allowOversell?: boolean;
  /** When it happened, if not now (an offline sale keeps its own time). */
  at?: Date;
  /**
   * G11, for a product with Track batches on. Inbound: the batches the units
   * go into (a receipt's batch number and expiry; a return's or a transfer's
   * own batches); units not named land as "no batch". Outbound: the batches to
   * take from first (a purchase return from its receipt's batch); the rest is
   * taken soonest-expiry-first (FEFO). Ignored for any other product.
   */
  batches?: StockBatchPortion[];
  /**
   * G11: an outbound line takes only from the batches it names; whatever they
   * do not cover comes from "no batch", never soonest-expiry-first (a stock
   * count that found exactly which batch is short).
   */
  batchesOnly?: boolean;
  /** G11: a sale line may take expired batches (someone allowed to said so). */
  allowExpired?: boolean;
}

/** G11: units of one batch, by its number (unique per item and branch). */
export interface StockBatchPortion {
  number: string;
  /** `YYYY-MM-DD`, or null for a batch without one. On an inbound line it sets a new batch's expiry. */
  expiry?: string | null;
  /** The day the batch was made (MFG), `YYYY-MM-DD`; on an inbound line it sets a new batch's (or one that had none). */
  manufactured?: string | null;
  /** Positive. */
  qty: number;
  /**
   * Inbound: what a unit of this batch cost where it came from (a transfer
   * carries the sender's batch cost); absent, the line's own `unitCost`.
   * Only the batch's cost: the level's average still takes the line's.
   */
  unitCost?: number;
}

export interface ApplyStockOptions {
  /**
   * The idempotency key of the whole call, e.g. `sale:<clientRequestId>`.
   * Each line's movement is stored under `<key>:<line ref>`; a call with the
   * same key again returns the first call's result and changes nothing.
   */
  key: string;
  actor?: StockActor;
  /**
   * The caller's unit of work (lib/pg/transaction.ts). Without one the
   * ledger opens its own. With one the caller commits, and calls
   * `result.afterCommit()` afterwards for the low-stock and oversold alerts.
   */
  tx?: Tx;
  /** `pos` for a till sale: the till's own oversell rules apply (D-E8). Default `backoffice`. */
  channel?: StockChannel;
  /** Every line may go below zero: an offline sale replayed from a till. */
  allowOversell?: boolean;
  /** G11: every sale line may take expired batches (an offline replay, an allowed override). */
  allowExpired?: boolean;
  /** Defaults for lines that name none. */
  source?: StockSource;
  reason?: string;
  at?: Date;
}

export interface AppliedStockLine {
  /** The line's position in the call. */
  index: number;
  movementId: string;
  /** The movement's own key, `<call key>:<line ref>`. */
  key: string;
  productId: string;
  variantId: string | null;
  locationId: string;
  kind: StockMovementKind;
  qty: number;
  /** The level right after this line. */
  qtyAfter: number;
  /**
   * One unit's cost at the moment: the arriving cost for inbound, the branch's
   * average for a sale — the sale line's COGS snapshot. Undefined when the
   * cost was never known; fall back to `resolveItemCost`, never to 0.
   */
  unitCost?: number;
  avgCostAfter?: number;
  /** An outflow that left the level below zero: report it. */
  oversold: boolean;
  /** G11: the batches the units came from or went into (Track batches products only); `manufactured` only when known. */
  batches?: Array<{ number: string; expiry: string | null; manufactured?: string | null; qty: number }>;
}

export interface SkippedStockLine {
  index: number;
  productId: string;
  /** The product holds no stock (a service, a gift card, Track stock off): nothing to move. */
  reason: "untracked";
}

export interface StockLedgerResult {
  key: string;
  /** The key had been used: this is the first call's result and nothing changed. */
  replayed: boolean;
  lines: AppliedStockLine[];
  skipped: SkippedStockLine[];
  /**
   * Alerts that follow a committed movement (low stock, oversold). Run by the
   * ledger when it opened the transaction; a caller that passed its own
   * `tx` calls this after its commit. Safe to call twice; never throws.
   */
  afterCommit: () => Promise<void>;
}

/** One line the guard refused: the level held less than the line needed. */
export interface StockShortage {
  index: number;
  productId: string;
  variantId: string | null;
  locationId: string;
  requested: number;
  available: number;
}
