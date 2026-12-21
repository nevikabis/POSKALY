import "server-only";

import type { PosOperator } from "@/lib/pos/operator";
import type { Tx } from "@/lib/pg/transaction";
import type { SaleRecord, SaleReturnRecord } from "@/lib/sales/sale-record";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * Hooks other modules attach to the sale's lifecycle (L1: loyalty points
 * accrue on every sale, POS and back office; a gift card sold as a line is
 * issued; a return reverses the points).
 *
 * `inTransaction` runs inside the sale's own transaction (`tx`) after the
 * sale's rows are written and before it commits: what it writes through `tx`
 * commits with the sale or not at all, and the rows it writes may name the
 * sale, its lines and its return (their keys are already there).
 * `afterCommit` runs after, never throws into the caller, and is for work
 * that cannot be rolled back (a notification).
 *
 * The sale and the return are records (lib/sales/sale-record.ts): ids are
 * strings.
 *
 * Register from your module and add its import to lib/sales/tender-modules.ts.
 */
export interface SaleHookContext {
  sale: SaleRecord;
  operator: PosOperator;
  /** The sale's unit of work. */
  tx: Tx;
  now: Date;
  /** A sale replayed from the offline outbox. */
  offlineReplay: boolean;
  /** BT port: the request as checked (its lines in cart order), for a hook that reads a field of its own (a line's `weight`). */
  input?: unknown;
  /** BT port wave 3: the sale's channel and replay (posmic SaleContext), for a hook that skips back-office sales. */
  context?: SaleContext;
}

export interface SaleReturnHookContext {
  sale: SaleRecord;
  saleReturn: SaleReturnRecord;
  operator: PosOperator;
  /** The return's unit of work. */
  tx: Tx;
  now: Date;
  /** BT port: the return request as checked, for a hook that reads a field of its own (`giftReceipt`). */
  input?: unknown;
}

export interface SaleVoidHookContext {
  sale: SaleRecord;
  operator: PosOperator;
  /** The void's unit of work. */
  tx: Tx;
  now: Date;
}

/** A sale's due moved: a balance taken at the till, a customer receipt paid toward it or reversed. */
export interface SaleBalanceHookContext {
  /** The sale as the payment left it. */
  sale: SaleRecord;
  /** The payment's unit of work. */
  tx: Tx;
  now: Date;
  /** Names the payment: what a hook writes is keyed by it. */
  key: string;
  /** The cashier at the till; null for a receipt. */
  operator: PosOperator | null;
}

/**
 * BT port wave 3 (posmic posify-cloud §3.5): `validateSaleInput`. A module checks a sale before anything is written and
 * after the server priced its lines: the input as sent, the lines as priced, the context and who is taking it. It throws
 * `ValidationError` (or any ApiError) to refuse the sale; it writes nothing. `context.channel` is `back_office` for a
 * sale made from a document that was checked already (a quotation, a sales order's invoice, a restaurant tab).
 */
export interface SaleValidateContext {
  input: {
    lines: ReadonlyArray<{ productId: string; variantId?: string | null; qty: number; price?: number | null }>;
    tenders: ReadonlyArray<{ kind: string; amount: number }>;
    customerId?: string | null;
    onCredit?: boolean;
    deposit?: boolean;
  };
  lines: ReadonlyArray<{ productId: string; variantId: string | null; kind: string; name: string; qty: number; unitPrice: number }>;
  context: SaleContext;
  operator: PosOperator;
  now: Date;
  /** The settings the sale was read with. */
  settings?: Partial<ISettingsData>;
  /** Where the sale is taken, for a module that asks a colleague's PIN (`requireManagerApproval`). */
  place?: { locationId: string; registerId: string | null };
  /** The PIN approval the request carried, if any. */
  approval?: unknown;
  /** The sale's customer as the sale read it (null: a walk-in). */
  buyer?: { id: string; name: string; company?: string | null; taxId?: string | null } | null;
}

/** posmic's SaleContext, cut to what the ported hooks read. */
export interface SaleContext {
  channel: "pos" | "back_office";
  offlineReplay: boolean;
}

export async function runSaleValidators(context: SaleValidateContext): Promise<void> {
  for (const hook of listSaleHooks()) await hook.validateSaleInput?.(context);
}

export interface SaleHooks {
  /** A name for the log line when `afterCommit` fails. */
  name: string;
  /** BT port wave 3: before anything is written, refuse the sale by throwing (posmic `validateSaleInput`). */
  validateSaleInput?: (context: SaleValidateContext) => void | Promise<void>;
  onSale?: {
    inTransaction?: (context: SaleHookContext) => Promise<void>;
    afterCommit?: (context: Omit<SaleHookContext, "tx">) => Promise<void>;
  };
  onReturn?: {
    inTransaction?: (context: SaleReturnHookContext) => Promise<void>;
    afterCommit?: (context: Omit<SaleReturnHookContext, "tx">) => Promise<void>;
  };
  onVoid?: {
    inTransaction?: (context: SaleVoidHookContext) => Promise<void>;
    afterCommit?: (context: Omit<SaleVoidHookContext, "tx">) => Promise<void>;
  };
  onBalance?: {
    inTransaction?: (context: SaleBalanceHookContext) => Promise<void>;
  };
}

const HOOKS_KEY = "__posifySaleHooks";

function hooks(): Map<string, SaleHooks> {
  const holder = globalThis as unknown as Record<string, Map<string, SaleHooks> | undefined>;
  return (holder[HOOKS_KEY] ??= new Map());
}

export function registerSaleHooks(definition: SaleHooks): void {
  hooks().set(definition.name, definition);
}

export function listSaleHooks(): SaleHooks[] {
  return [...hooks().values()];
}

export async function runSaleHooksInTransaction(context: SaleHookContext): Promise<void> {
  for (const hook of listSaleHooks()) await hook.onSale?.inTransaction?.(context);
}

export async function runSaleHooksAfterCommit(context: Omit<SaleHookContext, "tx">): Promise<void> {
  for (const hook of listSaleHooks()) {
    try {
      await hook.onSale?.afterCommit?.(context);
    } catch (error) {
      console.error(`[sales] ${hook.name} afterCommit failed on sale ${context.sale.number}:`, error);
    }
  }
}

export async function runReturnHooksInTransaction(context: SaleReturnHookContext): Promise<void> {
  for (const hook of listSaleHooks()) await hook.onReturn?.inTransaction?.(context);
}

export async function runReturnHooksAfterCommit(context: Omit<SaleReturnHookContext, "tx">): Promise<void> {
  for (const hook of listSaleHooks()) {
    try {
      await hook.onReturn?.afterCommit?.(context);
    } catch (error) {
      console.error(`[sales] ${hook.name} afterCommit failed on return ${context.saleReturn.number}:`, error);
    }
  }
}

export async function runVoidHooksInTransaction(context: SaleVoidHookContext): Promise<void> {
  for (const hook of listSaleHooks()) await hook.onVoid?.inTransaction?.(context);
}

export async function runBalanceHooksInTransaction(context: SaleBalanceHookContext): Promise<void> {
  for (const hook of listSaleHooks()) await hook.onBalance?.inTransaction?.(context);
}

export async function runVoidHooksAfterCommit(context: Omit<SaleVoidHookContext, "tx">): Promise<void> {
  for (const hook of listSaleHooks()) {
    try {
      await hook.onVoid?.afterCommit?.(context);
    } catch (error) {
      console.error(`[sales] ${hook.name} afterCommit failed on void of ${context.sale.number}:`, error);
    }
  }
}

// ── BT port wave 2: line pricing (posmic create-sale's `documentPriceLists` and `priceFloorNeeds` steps) ──

/** One cart line as `priceSaleLines` read it, for a module that prices it. */
export interface LinePricingLine {
  index: number;
  productId: string;
  variantId: string | null;
  qty: number;
  kind: string;
  /** The item's own price (the catalogue's, before the customer's group). */
  basePrice: number;
  /** The price the till or form sent; null: none. */
  sentPrice: number | null;
  groupPrices?: ReadonlyArray<{ groupId: string; price: number }> | null;
  /** BT port wave 6: the package the till marked this line to use (memberships). */
  packageUse?: { packageId: string } | null;
  /**
   * Posmic CG-37 (D-490): the line is sold in this pack: `qty` is the base units, `packQty` the packs. A module's price is per
   * base unit (a pack's price ÷ factor).
   */
  pack?: { id: string; factor: number; price: number | null } | null;
  packQty?: number;
}

export interface LinePricingContext {
  channel: string;
  locationId: string;
  customerId: string | null;
  groupId: string | null;
  currency: string;
  now: Date;
  timeZone: string;
  preview: boolean;
  offlineReplay: boolean;
  lines: readonly LinePricingLine[];
}

/** A line as priced, for a module that asks for an approval (a price floor). */
export interface LinePricedForNeeds {
  cartIndex: number;
  productId: string;
  name: string;
  qty: number;
  price: number;
  lineDiscount: { type: "percent" | "amount"; value: number } | null;
  combo: boolean;
}

export interface ResolvedLinePrice {
  price: number;
  priceListId?: string;
}

export interface LinePricingHooks {
  name: string;
  /** Prices a module sets for some lines, by cart index: each takes the catalogue price's place (no override). */
  prices?: (context: LinePricingContext) => Promise<ReadonlyMap<number, number | ResolvedLinePrice> | null>;
  /** What the seat may not do alone over the lines as priced (the till asks for a colleague's PIN). */
  needs?: (
    context: LinePricingContext & { seat: { isOwner: boolean; permissions: readonly string[] }; priced: readonly LinePricedForNeeds[] },
  ) => Promise<Array<{ action: string; permission: string; overLimit: boolean; status: number; message: string }>>;
}

const linePricingHooks: LinePricingHooks[] = [];

export function registerLinePricing(definition: LinePricingHooks): void {
  const at = linePricingHooks.findIndex((entry) => entry.name === definition.name);
  if (at >= 0) linePricingHooks[at] = definition;
  else linePricingHooks.push(definition);
}

async function loadedLinePricing(): Promise<LinePricingHooks[]> {
  // The quote paths do not load the sale modules; the hooks register on import.
  await import("@/lib/sales/tender-modules");
  return linePricingHooks;
}

/** The modules' prices by cart index; the first module to price a line wins. */
export async function resolveLinePrices(context: LinePricingContext): Promise<Map<number, ResolvedLinePrice>> {
  const out = new Map<number, ResolvedLinePrice>();
  for (const hook of await loadedLinePricing()) {
    if (!hook.prices) continue;
    const prices = await hook.prices(context);
    for (const [index, value] of prices ?? []) {
      const priced = typeof value === "number" ? { price: value } : value;
      if (!out.has(index) && Number.isFinite(priced.price) && priced.price >= 0) out.set(index, priced);
    }
  }
  return out;
}

export async function lineApprovalNeeds(
  context: Parameters<NonNullable<LinePricingHooks["needs"]>>[0],
): Promise<Array<{ action: string; permission: string; overLimit: boolean; status: number; message: string }>> {
  const out: Array<{ action: string; permission: string; overLimit: boolean; status: number; message: string }> = [];
  for (const hook of await loadedLinePricing()) if (hook.needs) out.push(...(await hook.needs(context)));
  return out;
}
