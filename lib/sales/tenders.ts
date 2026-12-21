import "server-only";

import { ValidationError } from "@/lib/api/errors";
import type { CustomerSaleView } from "@/lib/customers/customer-types";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { Tx } from "@/lib/pg/transaction";
import type { PosOperator } from "@/lib/pos/operator";
import { MAX_SALE_TENDERS, type SaleChannel, type SaleTender, type TenderInput, type TenderPhase } from "@/lib/sales/sale-types";
import type { TenderKindMeta } from "@/lib/sales/tender-kinds";
import type { SaleRecord, SaleTenderRecord } from "@/lib/sales/sale-record";
import { isTenderKind, TENDER_KINDS, type TenderKind, type TenderSettings } from "@/lib/settings/sections/tenders";

/**
 * The tender-kind registry (PLAN §4.6, D-E21): how each way of paying is
 * checked, taken and given back. T1 registers cash, card, bank and manual
 * (lib/sales/builtin-tenders.ts); L1 registers `store_credit`, `loyalty` and
 * `gift_card` through `registerTenderKind` and never edits this file.
 *
 * The sale service (lib/sales/create-sale.ts) runs every tender through the
 * kind's `validate` before anything is written, checks that the tenders' sum
 * plus the due equals the total, and runs `settle` INSIDE the sale's
 * transaction once the sale document exists: a gift card is redeemed, or
 * points spent, exactly when the sale commits, and not at all when it does
 * not. `voidSale` runs `reverse` the same way.
 *
 * A kind whose `offline` is false is refused on an offline replay with a
 * clear message: the balance it draws on lives on the server.
 */

export interface TenderValidateContext {
  /** The sale's total after rounding, in the business currency. */
  total: number;
  currency: string;
  channel: SaleChannel;
  phase: TenderPhase;
  /** The customer on the sale, or null for a walk-in. */
  customer: CustomerSaleView | null;
  operator: PosOperator;
  /** A sale queued offline and replayed now. */
  offlineReplay: boolean;
  /** The till's idempotency key, when it sent one (a hold's fingerprint). */
  clientRequestId?: string;
  settings: { tenders: TenderSettings };
  /** BT port wave 9: the sale's branch and the module that made it (posmic's tender context). */
  context?: { locationId?: string; source?: string | null };
}

export interface TenderSettleContext {
  /** The sale as written (lib/sales/sale-record.ts), its rows already there. */
  sale: SaleRecord;
  /** The tender's position in `sale.tenders`. */
  index: number;
  /** The sale's unit of work: what the kind writes commits with the sale. */
  tx: Tx;
  operator: PosOperator;
  currency: string;
  now: Date;
}

export interface TenderReverseContext {
  sale: SaleRecord;
  index: number;
  /** The void's unit of work. */
  tx: Tx;
  operator: PosOperator;
  currency: string;
  now: Date;
  /** Why the money goes back. */
  reason: "void";
}

export interface TenderKindDefinition extends TenderKindMeta {
  /** BT port wave 9: a module tender that is on by its own rule (a hotel's room charge), not by Settings → Payments. */
  enabledBy?: () => Promise<boolean>;
  /**
   * Check one tender in the sale's context and return it normalised. Throws
   * `ValidationError` with the message the cashier sees. Runs before any
   * write; a kind that holds a balance checks it here.
   */
  validate?: (tender: TenderInput, context: TenderValidateContext) => TenderInput | Promise<TenderInput>;
  /**
   * Take the money, inside the sale's transaction, once the sale document is
   * written. What it returns is stored on the tender as `settlement`.
   */
  settle?: (tender: SaleTender, context: TenderSettleContext) => Promise<Record<string, unknown> | void>;
  /** Give the money back when the sale is voided, inside that transaction. */
  reverse?: (tender: SaleTender, context: TenderReverseContext) => Promise<void>;
}

/**
 * Kept on `globalThis`: Next's dev server evaluates a module once per
 * bundle, and L1's registration must be the same map the sale service reads.
 */
const REGISTRY_KEY = "__posifyTenderKinds";
type Registry = Map<TenderKind, TenderKindDefinition>;

function registry(): Registry {
  const holder = globalThis as unknown as Record<string, Registry | undefined>;
  return (holder[REGISTRY_KEY] ??= new Map());
}

/**
 * Register a kind. A kind registered twice replaces its earlier definition
 * (a hot reload re-runs the module); the catalogue of kinds itself is M2's
 * `TENDER_KINDS`, so an unknown kind is a bug and refused.
 */
export function registerTenderKind(definition: TenderKindDefinition): void {
  if (!isTenderKind(definition.kind)) {
    throw new Error(`Unknown tender kind: ${String(definition.kind)}`);
  }
  if (definition.kind === "credit") {
    throw new Error("`credit` is a due on the customer's account, not a tender kind");
  }
  registry().set(definition.kind, definition);
}

export function getTenderKind(kind: TenderKind): TenderKindDefinition | undefined {
  return registry().get(kind);
}

export function isTenderKindRegistered(kind: unknown): kind is TenderKind {
  return isTenderKind(kind) && registry().has(kind);
}

/** The registered kinds' public face, for the till (in the catalogue's order). */
export function listTenderKinds(): TenderKindMeta[] {
  return [...registry().values()]
    .map(({ kind, offline, requiresCustomer, cash, reference }) => ({ kind, offline, requiresCustomer, cash, reference }))
    .sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind));
}

/** A kind's place in the settings' own list, so a kind added there (bKash, Nagad) never sorts before cash. */
function kindOrder(kind: TenderKind): number {
  return TENDER_KINDS.indexOf(kind);
}

/** Test seam: forget every kind (the built-ins re-register on import). */
export function resetTenderKindsForTests(): void {
  registry().clear();
}

export interface CheckedTenders {
  tenders: Array<Omit<SaleTender, "collectedAt" | "collectedBy" | "sessionId">>;
  /** Σ amount. */
  paid: number;
  /** `total − paid`, never below zero. */
  due: number;
  /** Σ change on cash tenders. */
  change: number;
}

/** A `tendered` given for an amount, and not that amount. */
function handedOverInExcess(tendered: unknown, amount: number): boolean {
  return tendered !== undefined && tendered !== null && Number(tendered) !== amount;
}

export function sumTenders(tenders: ReadonlyArray<{ amount: number }>, currency: string): number {
  return quantizeToCurrency(
    tenders.reduce((sum, tender) => sum + (Number(tender.amount) || 0), 0),
    currency,
  );
}

/**
 * The server's check of a sale's tenders, main-app's `checkPOSTenders` on
 * the registry:
 *
 * - every tender is a registered kind enabled for this payment, for an amount
 *   above zero; on an offline replay, a kind that cannot be taken offline is
 *   refused by name;
 * - a cash tender may be handed over in excess (the excess is change), nothing else;
 * - a kind that needs a customer refuses a walk-in;
 * - the kind's own `validate` runs last, and may normalise the tender;
 * - the tenders pay the sale exactly, or (`allowPartial`) less, leaving a due.
 */
export async function checkSaleTenders(params: {
  tenders: ReadonlyArray<TenderInput>;
  allowPartial: boolean;
  context: TenderValidateContext;
}): Promise<CheckedTenders> {
  const { context } = params;
  const { currency } = context;
  const total = quantizeToCurrency(Math.max(0, Number(context.total) || 0), currency);
  if (params.tenders.length > MAX_SALE_TENDERS) {
    throw new ValidationError(`A sale can be paid in at most ${MAX_SALE_TENDERS} parts`);
  }
  const enabled = new Set(context.settings.tenders.enabled);

  const out: CheckedTenders["tenders"] = [];
  for (const raw of params.tenders) {
    const definition = isTenderKind(raw.kind) ? getTenderKind(raw.kind) : undefined;
    if (!definition) throw new ValidationError("Payment method is required");
    const hasExchangeCredit = typeof raw.meta?.exchangeReturnId === "string";
    // Only sale creation validates and claims the return backing this credit.
    if (hasExchangeCredit && context.phase !== "sale") {
      throw new ValidationError("Exchange credit can only be used on a new sale");
    }
    const exchangeCredit = definition.kind === "manual" && hasExchangeCredit;
    if (!enabled.has(definition.kind) && !exchangeCredit && !(definition.enabledBy && (await definition.enabledBy()))) {
      throw new ValidationError(`${labelOf(definition.kind)} is not switched on in Settings → Payments`);
    }
    if (context.offlineReplay && !definition.offline) {
      throw new ValidationError(`${labelOf(definition.kind)} cannot be taken while the register is offline`);
    }
    if (definition.requiresCustomer && !context.customer) {
      throw new ValidationError(`${labelOf(definition.kind)} needs a customer on the sale`);
    }
    const amount = quantizeToCurrency(Number(raw.amount), currency);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new ValidationError("Each payment must be more than zero");
    }
    const normalised = definition.validate
      ? await definition.validate({ ...raw, amount }, context)
      : { ...raw, amount };
    const tender: CheckedTenders["tenders"][number] = {
      method: definition.kind,
      amount: quantizeToCurrency(Number(normalised.amount), currency),
      kind: context.phase,
    };
    if (definition.cash) {
      const tendered =
        normalised.tendered === undefined || normalised.tendered === null
          ? tender.amount
          : quantizeToCurrency(Number(normalised.tendered), currency);
      if (!Number.isFinite(tendered) || tendered < tender.amount) {
        throw new ValidationError("Cash tendered must cover the amount paid in cash");
      }
      tender.tendered = tendered;
      tender.change = quantizeToCurrency(tendered - tender.amount, currency);
    } else if (handedOverInExcess(raw.tendered, amount) || handedOverInExcess(normalised.tendered, tender.amount)) {
      // What was sent counts too: a kind's `validate` may rebuild the tender without it (gift_card does).
      throw new ValidationError("Only cash can be handed over in excess");
    }
    const reference = String(normalised.reference || "").trim();
    if (reference) tender.reference = reference.slice(0, 120);
    if (normalised.meta && typeof normalised.meta === "object") tender.meta = normalised.meta;
    out.push(tender);
  }

  const paid = sumTenders(out, currency);
  if (paid > total) throw new ValidationError("The payments come to more than the sale");
  const due = quantizeToCurrency(total - paid, currency);
  if (due > 0 && !params.allowPartial) {
    throw new ValidationError(out.length === 0 ? "Payment method is required" : "The payments do not cover the sale");
  }
  const change = quantizeToCurrency(
    out.reduce((sum, tender) => sum + (tender.change || 0), 0),
    currency,
  );
  return { tenders: out, paid, due, change };
}

/** How a kind is named in a refusal (the till translates its own labels). */
export function labelOf(kind: TenderKind): string {
  switch (kind) {
    case "cash":
      return "Cash";
    case "card":
      return "Card";
    case "bank":
      return "Bank transfer";
    case "manual":
      return "Other payment";
    case "store_credit":
      return "Store credit";
    case "loyalty":
      return "Loyalty points";
    case "gift_card":
      return "Gift card";
    case "credit":
      return "On account";
    default:
      return "Payment";
  }
}

/** Run every tender's `settle` inside the sale's transaction; returns the settlements by index. */
export async function settleSaleTenders(
  sale: SaleRecord,
  context: Omit<TenderSettleContext, "sale" | "index">,
): Promise<Map<number, Record<string, unknown>>> {
  const settlements = new Map<number, Record<string, unknown>>();
  for (const [index, tender] of sale.tenders.entries()) {
    const definition = getTenderKind(tender.method);
    if (!definition?.settle) continue;
    const result = await definition.settle(toSaleTender(tender), { ...context, sale, index });
    if (result) settlements.set(index, result);
  }
  return settlements;
}

/** Run every tender's `reverse` inside the void's transaction. */
export async function reverseSaleTenders(
  sale: SaleRecord,
  context: Omit<TenderReverseContext, "sale" | "index">,
): Promise<void> {
  for (const [index, tender] of sale.tenders.entries()) {
    const definition = getTenderKind(tender.method);
    if (!definition?.reverse) continue;
    await definition.reverse(toSaleTender(tender), { ...context, sale, index });
  }
}

function toSaleTender(tender: SaleTenderRecord): SaleTender {
  return {
    method: tender.method,
    amount: tender.amount,
    tendered: tender.tendered,
    change: tender.change,
    reference: tender.reference,
    kind: tender.kind,
    collectedAt: tender.collectedAt,
    collectedBy: tender.collectedBy,
    requestId: tender.requestId,
    sessionId: tender.sessionId,
    meta: tender.meta,
    settlement: tender.settlement,
  };
}
