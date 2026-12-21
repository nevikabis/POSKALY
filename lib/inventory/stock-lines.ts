import { ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { batchDatesProblem, batchNumberOf, normalizeBatchNumber } from "@/lib/inventory/batch-number";
import { isStockMovementKind, quantityMatchesKind, type StockMovementKind } from "@/lib/inventory/stock-kinds";
import { isFiniteNumber, isKnownCost, roundCost, roundQuantity } from "@/lib/inventory/stock-math";
import type { ApplyStockOptions, StockLineInput, StockSource } from "@/lib/inventory/stock-types";

/**
 * A call to the stock ledger, checked before any database is touched: the
 * shape of every line, its sign against its kind, and the keys the movements
 * will be stored under. Pure, so the rules are unit-tested without a server.
 */

export const MAX_STOCK_LINES = 500;
const MAX_KEY_LENGTH = 160;
const MAX_REF_LENGTH = 60;
const KEY_PATTERN = /^[\w.:#@/+=-]+$/;

export interface PreparedStockLine {
  /** Position in the call. */
  index: number;
  /** `<call key>:<ref>`: unique across the ledger. */
  movementKey: string;
  productId: string;
  variantId: string | null;
  locationId: string;
  qty: number;
  kind: StockMovementKind;
  unitCost?: number;
  source?: StockSource;
  reason?: string;
  allowOversell: boolean;
  at: Date;
  /** G11: the named batches, normalized (number upper case, quantities positive, adding up to at most the line's). */
  batches?: Array<{ number: string; expiry: string | null; manufactured?: string; qty: number; unitCost?: number }>;
  /** G11: units the named batches do not cover come from "no batch", never FEFO. */
  batchesOnly: boolean;
  allowExpired: boolean;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export { normalizeBatchNumber };

function prepareBatches(line: StockLineInput, qty: number, field: string): PreparedStockLine["batches"] {
  if (!line.batches || line.batches.length === 0) return undefined;
  const merged = new Map<string, { number: string; expiry: string | null; manufactured?: string; qty: number; unitCost?: number }>();
  line.batches.forEach((portion, at) => {
    const expiry = portion.expiry ? String(portion.expiry).trim() : null;
    if (expiry && !DAY.test(expiry)) invalid(`${field}.batches.${at}.expiry`, "The expiry is a date");
    const manufactured = portion.manufactured ? String(portion.manufactured).trim() : "";
    if (manufactured && !DAY.test(manufactured)) invalid(`${field}.batches.${at}.manufactured`, "The manufacture date is a date");
    const datesProblem = batchDatesProblem({ expiry, manufactured });
    if (datesProblem) invalid(`${field}.batches.${at}.manufactured`, datesProblem);
    // A batch known only by its expiry is kept under a number made from the day.
    const number = batchNumberOf(portion.number, expiry);
    if (!number) invalid(`${field}.batches.${at}.number`, "Type the batch number or its expiry date");
    const portionQty = isFiniteNumber(portion.qty) ? roundQuantity(portion.qty) : Number.NaN;
    if (!Number.isFinite(portionQty) || portionQty <= 0) invalid(`${field}.batches.${at}.qty`, "A batch quantity is more than 0");
    if (portion.unitCost !== undefined && !isKnownCost(portion.unitCost)) invalid(`${field}.batches.${at}.unitCost`, "A batch cost is 0 or more");
    const existing = merged.get(number);
    const total = roundQuantity((existing?.qty ?? 0) + portionQty);
    // Two portions of one batch at two costs: the batch takes their weighted cost.
    const unitCost =
      portion.unitCost === undefined
        ? existing?.unitCost
        : existing?.unitCost === undefined
          ? roundCost(portion.unitCost)
          : roundCost((existing.unitCost * existing.qty + portion.unitCost * portionQty) / total);
    const made = existing?.manufactured ?? (manufactured || undefined);
    merged.set(number, {
      number,
      expiry: existing?.expiry ?? expiry,
      ...(made ? { manufactured: made } : {}),
      qty: total,
      ...(unitCost !== undefined ? { unitCost } : {}),
    });
  });
  const portions = [...merged.values()];
  const named = roundQuantity(portions.reduce((sum, portion) => sum + portion.qty, 0));
  if (named > Math.abs(qty)) invalid(`${field}.batches`, "The batches hold more units than the line");
  return portions;
}

function invalid(field: string, message: string): never {
  throw new ValidationError({ [field]: [message] });
}

export function levelKey(line: { productId: string; variantId: string | null; locationId: string }): string {
  return `${line.productId}|${line.variantId ?? ""}|${line.locationId}`;
}

export function prepareStockLines(lines: readonly StockLineInput[], options: ApplyStockOptions): PreparedStockLine[] {
  const key = typeof options.key === "string" ? options.key.trim() : "";
  if (!key) invalid("key", "A stock request needs an idempotency key");
  if (key.length > MAX_KEY_LENGTH || !KEY_PATTERN.test(key)) {
    invalid("key", "The key may hold letters, digits and . : # @ / + = - _ up to 160 characters");
  }
  if (!Array.isArray(lines) || lines.length === 0) invalid("lines", "A stock request needs at least one line");
  if (lines.length > MAX_STOCK_LINES) invalid("lines", `A stock request holds up to ${MAX_STOCK_LINES} lines`);

  const refs = new Set<string>();
  const now = options.at ?? new Date();

  return lines.map((line, index) => {
    const field = `lines.${index}`;
    if (!isValidId(String(line.productId ?? ""))) invalid(`${field}.productId`, "Unknown product");
    if (!isValidId(String(line.locationId ?? ""))) invalid(`${field}.locationId`, "Unknown branch");
    const variantId = line.variantId ? String(line.variantId) : null;
    if (variantId && !isValidId(variantId)) invalid(`${field}.variantId`, "Unknown variant");
    if (!isStockMovementKind(line.kind)) invalid(`${field}.kind`, "Unknown movement kind");

    const qty = isFiniteNumber(line.qty) ? roundQuantity(line.qty) : Number.NaN;
    if (!Number.isFinite(qty) || qty === 0) invalid(`${field}.qty`, "The quantity must be a number other than 0");
    if (!quantityMatchesKind(line.kind, qty)) {
      invalid(`${field}.qty`, `A ${line.kind.replace("_", " ")} moves stock ${qty > 0 ? "out, not in" : "in, not out"}`);
    }

    if (line.unitCost !== undefined && line.unitCost !== null && !isKnownCost(line.unitCost)) {
      invalid(`${field}.unitCost`, "The cost must be a number, not negative");
    }
    const reason = typeof line.reason === "string" ? line.reason.trim().slice(0, 300) : options.reason?.trim().slice(0, 300);

    const ref = String(line.ref ?? index).trim();
    if (!ref || ref.length > MAX_REF_LENGTH || !KEY_PATTERN.test(ref)) invalid(`${field}.ref`, "Unusable line reference");
    if (refs.has(ref)) invalid(`${field}.ref`, "Two lines share a reference");
    refs.add(ref);

    const source = line.source ?? options.source;
    const batches = prepareBatches(line, qty, field);
    return {
      index,
      movementKey: `${key}:${ref}`,
      productId: String(line.productId).toLowerCase(),
      variantId: variantId ? variantId.toLowerCase() : null,
      locationId: String(line.locationId).toLowerCase(),
      qty,
      kind: line.kind,
      ...(isKnownCost(line.unitCost) ? { unitCost: roundCost(line.unitCost) } : {}),
      ...(source ? { source } : {}),
      ...(reason ? { reason } : {}),
      allowOversell: line.allowOversell === true,
      at: line.at ?? now,
      ...(batches ? { batches } : {}),
      batchesOnly: line.batchesOnly === true,
      allowExpired: line.allowExpired === true || options.allowExpired === true,
    };
  });
}
