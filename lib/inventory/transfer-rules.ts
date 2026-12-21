import { roundQuantity } from "@/lib/inventory/stock-math";

/**
 * The stock transfer workflow, as plain rules with no database behind them —
 * shared by the API routes and the screens so both agree on what a transfer
 * may do next and who may do it (main-app's `transfer-rules.ts`, ported).
 *
 * Stock moves at two points, through the stock ledger:
 * - **Ship** (`ready_to_ship` → `in_transit`): the units leave the source
 *   branch (`transfer_out`). They are in a truck, not on a shelf, so they stop
 *   being sellable there; the line records what one unit cost at the source.
 * - **Receive** (`in_transit`, possibly several times): the units land at the
 *   destination (`transfer_in`, at the cost they left with). A rejected unit
 *   (damaged, short-shipped, lost) lands and is written off in the same
 *   transaction as an adjustment (`transfer_rejected`), so the loss is on the
 *   books and the ledger still adds up.
 *
 * A transfer is `completed` once every shipped unit is either accepted or
 * rejected. Cancelling an `in_transit` transfer returns its units to the
 * source, and is only allowed while nothing has been received yet.
 *
 * Client-safe.
 */

/**
 * G3 (branch scope audit): a transfer can also start as a **request** from
 * the branch that needs the stock. It is `requested` until the source
 * answers: approving makes it `ready_to_ship` (the units are promised, G5)
 * and the usual ship and receive follow; declining ends it as `declined`.
 * The requesting end may withdraw it (`cancelled`) while it waits.
 */
export const TRANSFER_STATUSES = ["requested", "draft", "ready_to_ship", "in_transit", "completed", "cancelled", "declined"] as const;
export type TransferLifecycleStatus = (typeof TRANSFER_STATUSES)[number];

export const TRANSFER_EVENT_TYPES = [
  "created",
  "updated",
  "ready_to_ship",
  "returned_to_draft",
  "shipped",
  "received",
  "completed",
  "cancelled",
  // G3: a request, its answer, and its withdrawal by the end that asked.
  "requested",
  "approved",
  "declined",
  "withdrawn",
] as const;
export type TransferEventType = (typeof TRANSFER_EVENT_TYPES)[number];

/**
 * Status changes a person makes. `completed` is deliberately absent: a
 * transfer completes by receiving its last unit, never by a bare status flip
 * that would say nothing about what actually arrived.
 */
const STATUS_TRANSITIONS: Record<TransferLifecycleStatus, TransferLifecycleStatus[]> = {
  requested: ["ready_to_ship", "declined", "cancelled"],
  draft: ["ready_to_ship", "cancelled"],
  ready_to_ship: ["draft", "in_transit", "cancelled"],
  in_transit: ["cancelled"],
  completed: [],
  cancelled: [],
  declined: [],
};

export function canTransitionTransferStatus(current: TransferLifecycleStatus, next: TransferLifecycleStatus) {
  return STATUS_TRANSITIONS[current]?.includes(next) ?? false;
}

type TransferLineProgress = {
  quantity: number;
  receivedQuantity?: number;
  rejectedQuantity?: number;
};

/** Units of a line not yet accepted or rejected. */
export function remainingTransferQuantity(line: TransferLineProgress): number {
  return Math.max(
    0,
    roundQuantity((Number(line.quantity) || 0) - (Number(line.receivedQuantity) || 0) - (Number(line.rejectedQuantity) || 0)),
  );
}

export function hasTransferReceipts(lines: TransferLineProgress[]): boolean {
  return lines.some((line) => (Number(line.receivedQuantity) || 0) > 0 || (Number(line.rejectedQuantity) || 0) > 0);
}

/**
 * What a caller may do with one transfer, given the branches they may act on.
 *
 * `allowedLocationIds === null` means unrestricted (the Owner, an unscoped
 * role). Someone scoped to some branches acts as the end they hold: the sender
 * edits a draft, readies, ships or cancels; the receiver receives. Either end
 * may see it. A request (G3) is answered by the sender's end and withdrawn
 * by the receiver's, the end that asked.
 */
export function transferAccess(
  transfer: { fromLocationId: string; toLocationId: string },
  allowedLocationIds: ReadonlySet<string> | null,
) {
  const holds = (locationId: string) => allowedLocationIds === null || allowedLocationIds.has(String(locationId));
  const atSource = holds(transfer.fromLocationId);
  const atDestination = holds(transfer.toLocationId);
  return {
    canView: atSource || atDestination,
    canSend: atSource,
    canReceive: atDestination,
    canEdit: atSource,
    canAnswerRequest: atSource,
    canWithdrawRequest: atDestination,
  };
}

/**
 * G3: who may ask a branch for stock. The asker works at the branch the
 * stock goes to (they need it there); the source is any other branch, which
 * decides. Asking moves nothing, so it needs no more than that.
 */
export function decideTransferRequest(
  request: { fromLocationId: string; toLocationId: string },
  allowedLocationIds: ReadonlySet<string> | null,
): { allowed: true } | { allowed: false; reason: string } {
  if (request.fromLocationId === request.toLocationId) return { allowed: false, reason: "Ask another branch, not your own" };
  if (allowedLocationIds !== null && !allowedLocationIds.has(String(request.toLocationId))) {
    return { allowed: false, reason: "You can only ask for stock for a branch you work at" };
  }
  return { allowed: true };
}

export type TransferAccess = ReturnType<typeof transferAccess>;

export type TransferReceiptInput = {
  productId: string;
  variantId: string;
  accepted: number;
  rejected: number;
};

type TransferReceiptLine = {
  productId: string;
  variantId: string;
  quantity: number;
  receivedQuantity: number;
  rejectedQuantity: number;
};

type TransferReceiptPlan = {
  /** Every line of the transfer with its progress after this receipt. */
  items: TransferReceiptLine[];
  /** What this receipt recorded per line, for the history entry and the ledger. */
  lines: TransferReceiptInput[];
  /** Whether this receipt accounts for the last outstanding unit. */
  completes: boolean;
};

export class TransferReceiptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransferReceiptError";
  }
}

/**
 * Applies one receipt to a transfer's lines, refusing anything that would
 * account for more units than were shipped. Input lines that name the same
 * item are added together; lines with nothing accepted or rejected are ignored.
 * Quantities may carry decimals (a product sold by the kilogram).
 */
export function planTransferReceipt(items: TransferReceiptLine[], input: TransferReceiptInput[]): TransferReceiptPlan {
  const byKey = new Map<string, { accepted: number; rejected: number }>();
  for (const row of input) {
    const accepted = roundQuantity(Number(row.accepted) || 0);
    const rejected = roundQuantity(Number(row.rejected) || 0);
    if (accepted < 0 || rejected < 0) throw new TransferReceiptError("Quantities cannot be negative");
    if (accepted === 0 && rejected === 0) continue;

    const key = `${row.productId}:${row.variantId}`;
    const current = byKey.get(key) || { accepted: 0, rejected: 0 };
    byKey.set(key, { accepted: roundQuantity(current.accepted + accepted), rejected: roundQuantity(current.rejected + rejected) });
  }

  if (byKey.size === 0) throw new TransferReceiptError("Enter at least one unit to receive or reject");

  const known = new Set(items.map((item) => `${item.productId}:${item.variantId}`));
  for (const key of byKey.keys()) {
    if (!known.has(key)) throw new TransferReceiptError("A received item is not on this transfer");
  }

  const consumed = new Set<string>();
  const lines: TransferReceiptInput[] = [];

  const nextItems = items.map((item) => {
    const key = `${item.productId}:${item.variantId}`;
    const entry = byKey.get(key);
    // An item listed twice on a transfer is filled line by line, so the receipt
    // lands on the first line with room and the rest spills over.
    if (!entry || consumed.has(key)) return { ...item };

    const room = remainingTransferQuantity(item);
    const take = Math.min(room, roundQuantity(entry.accepted + entry.rejected));
    const takeAccepted = Math.min(entry.accepted, take);
    const takeRejected = roundQuantity(take - takeAccepted);
    entry.accepted = roundQuantity(entry.accepted - takeAccepted);
    entry.rejected = roundQuantity(entry.rejected - takeRejected);
    if (entry.accepted === 0 && entry.rejected === 0) consumed.add(key);

    if (take > 0) {
      lines.push({ productId: item.productId, variantId: item.variantId, accepted: takeAccepted, rejected: takeRejected });
    }

    return {
      ...item,
      receivedQuantity: roundQuantity((Number(item.receivedQuantity) || 0) + takeAccepted),
      rejectedQuantity: roundQuantity((Number(item.rejectedQuantity) || 0) + takeRejected),
    };
  });

  for (const entry of byKey.values()) {
    if (entry.accepted > 0 || entry.rejected > 0) {
      throw new TransferReceiptError("You cannot receive more units than are still outstanding");
    }
  }

  return {
    items: nextItems,
    lines,
    completes: nextItems.every((item) => remainingTransferQuantity(item) === 0),
  };
}
