import { and, desc, eq, gt, ne, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { creditHoldOverrides, customerCreditBlocks, customers, openingDues, sales, type CreditHoldDocument } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { withTransaction } from "@/lib/pg/transaction";
import { hasPermission } from "../../access/permissions";
import { accountingContextOf } from "../../accounting/accounting-context";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit, type AuditContext } from "../../audit";
import { addDays, businessDay } from "../../dates/business-time";
import { isValidId, newId } from "../../ids";
import { quantizeToCurrency } from "../../intl/money";
import { normalizePosSettings, POS_CREDIT_HOLD_DAYS } from "../../settings/sections/pos";
import { getSettingsLean, updateSettings } from "../../settings/settings-store";
import { CREDIT_HOLD_OVERRIDE_PERMISSION, creditHoldVerdict, creditOverrideProblem, oldestDay, type CreditHoldKind, type CreditHoldVerdict } from "./credit-hold-rules";

/**
 * BT W2 Wholesale (D-764; docs/business-types/04-wholesale.md "Credit hold" and "Blacklist"): the credit hold, read and
 * applied. The rules are credit-hold-rules.ts; this reads the facts (Settings → POS "Credit hold", the customer's oldest
 * open due, their active credit block) and is called, inside the document's own transaction, by:
 *
 *   the till's credit sale   sales/create-sale.ts, before the customer's due is reserved (an offline replay is not asked:
 *                            the goods left);
 *   a sales order's confirm  sales-orders/order-store.ts `confirmSalesOrder`, after the credit limit;
 *   a B2B portal order       through the confirm above (the portal confirms as the system): a held order stays a draft for
 *                            the business, as one over the credit limit does (b2b/b2b-orders.ts `makeOrder`).
 *
 * A held document goes through only for a member holding `customers.credit_hold_override` who gives a reason: a
 * `credit_hold_overrides` row and an APPROVAL in the Activity log, in the same transaction. Cash sales are never held; the
 * till reads `tillCreditView` to warn about a blacklisted customer before pay.
 */

export interface CreditHoldActor {
  userId: string | null;
  permissions: readonly string[];
  isOwner?: boolean;
  audit: AuditContext;
}

export interface CreditStanding {
  customerId: string;
  /** Settings → POS "Credit hold" (the overdue rule) and its days. */
  enabled: boolean;
  holdDays: number;
  oldestDueDay: string | null;
  blacklist: { reason: string; since: string } | null;
  verdict: CreditHoldVerdict;
}

/** A refused credit document: 409 with `details.creditHold` the till and the forms read. */
export class CreditHoldError extends ConflictError {
  constructor(message: string, details: { kind: CreditHoldKind | null; daysOverdue: number; problem: string }) {
    super(message, { creditHold: details });
    this.name = "CreditHoldError";
  }
}

export function isCreditHoldError(error: unknown): error is CreditHoldError {
  return error instanceof ConflictError && Boolean((error.details as { creditHold?: unknown } | undefined)?.creditHold);
}

async function holdSettings(): Promise<{ enabled: boolean; holdDays: number; timezone: string; currency: string }> {
  const settings = await getSettingsLean();
  const pos = normalizePosSettings((settings as { pos?: unknown }).pos);
  const { timezone, currency } = accountingContextOf(settings);
  return { enabled: pos.creditHold === true, holdDays: pos.creditHoldDays, timezone, currency };
}

function customerIdOf(customerId: string | null | undefined): string {
  const id = String(customerId ?? "").trim().toLowerCase();
  if (!isValidId(id)) throw new NotFoundError("Customer");
  return id;
}

const dateOf = (value: unknown): Date | null => (value === null || value === undefined ? null : value instanceof Date ? value : new Date(Number(value) * 1000));

/**
 * The due day of the customer's oldest open due: a credit or deposit sale not voided with something still owed (its
 * business day plus the customer's payment terms, as the receivables aging dates it), or a posted opening due's own due
 * day. A debit note raises its invoice's due (D-764), so it ages from that invoice's day.
 */
export async function oldestOpenDueDay(customerId: string, timezone: string, executor: Executor = db): Promise<string | null> {
  const [customer] = await executor.select({ terms: customers.paymentTermsDays }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!customer) throw new NotFoundError("Customer");
  const [sale] = await executor
    .select({ epoch: sql<number | null>`extract(epoch from min(${sales.soldAt}))::float8` })
    .from(sales)
    .where(and(eq(sales.customerId, customerId), ne(sales.status, "voided"), gt(sales.due, 0)));
  const [opening] = await executor
    .select({ day: sql<string | null>`min(${openingDues.dueDay})::text` })
    .from(openingDues)
    .where(and(eq(openingDues.partyType, "customer"), eq(openingDues.partyId, customerId), eq(openingDues.status, "posted"), gt(openingDues.due, 0)));
  const soldAt = dateOf(sale?.epoch ?? null);
  const saleDueDay = soldAt ? addDays(businessDay(soldAt, timezone), Number(customer.terms ?? 0)) : null;
  return oldestDay([saleDueDay, opening?.day ?? null]);
}

async function activeBlock(customerId: string, executor: Executor = db) {
  const [row] = await executor
    .select({ id: customerCreditBlocks._id, reason: customerCreditBlocks.reason, blockedAt: customerCreditBlocks.blockedAt })
    .from(customerCreditBlocks)
    .where(and(eq(customerCreditBlocks.customerId, customerId), eq(customerCreditBlocks.status, "active")))
    .limit(1);
  return row ?? null;
}

/** The customer's credit standing now: the hold's settings, their oldest due, their block and the verdict. */
export async function readCreditStanding(customerIdRaw: string, executor: Executor = db, now: Date = new Date()): Promise<CreditStanding> {
  const customerId = customerIdOf(customerIdRaw);
  const config = await holdSettings();
  const [oldestDueDay, block] = await Promise.all([oldestOpenDueDay(customerId, config.timezone, executor), activeBlock(customerId, executor)]);
  const verdict = creditHoldVerdict({ enabled: config.enabled, holdDays: config.holdDays, oldestDueDay, today: businessDay(now, config.timezone), blacklistReason: block?.reason ?? null });
  return {
    customerId,
    enabled: config.enabled,
    holdDays: config.holdDays,
    oldestDueDay,
    blacklist: block ? { reason: block.reason, since: block.blockedAt.toISOString() } : null,
    verdict,
  };
}

export interface CreditHoldCheck {
  customerId: string;
  document: CreditHoldDocument;
  /** The document's id, or the request's key (a till sale's `clientRequestId`). */
  documentRef?: string | null;
  /** What goes on the account (a credit sale's due, an order's total). */
  amount: number;
  override?: { reason?: string | null } | null;
}

/**
 * Inside the document's transaction: refuses a held customer's credit document (409 `CreditHoldError`) unless the actor
 * may override and gave a reason, in which case the override is recorded and audited in `tx`. Not held: nothing happens.
 */
export async function assertCreditHold(check: CreditHoldCheck, actor: CreditHoldActor, tx: Executor): Promise<{ held: boolean; overridden: boolean; verdict: CreditHoldVerdict }> {
  const standing = await readCreditStanding(check.customerId, tx);
  const { verdict } = standing;
  if (!verdict.held) return { held: false, overridden: false, verdict };
  const mayOverride = actor.isOwner === true || hasPermission([...actor.permissions], CREDIT_HOLD_OVERRIDE_PERMISSION);
  const problem = creditOverrideProblem(verdict, mayOverride, check.override ?? null);
  if (problem) {
    const message =
      problem === "no_reason"
        ? "Give a reason (3 to 500 characters) to lift the credit hold"
        : problem === "no_permission"
          ? `${verdict.message}. Only someone allowed to lift a credit hold can sell on credit to them`
          : String(verdict.message);
    throw new CreditHoldError(message, { kind: verdict.kind, daysOverdue: verdict.daysOverdue, problem });
  }
  const reason = String(check.override?.reason ?? "").trim();
  const { currency } = await holdSettings();
  const amount = quantizeToCurrency(Number(check.amount) || 0, currency);
  await tx.insert(creditHoldOverrides).values({
    _id: newId(),
    customerId: standing.customerId,
    holdKind: verdict.kind!,
    document: check.document,
    documentRef: check.documentRef ? String(check.documentRef).slice(0, 200) : null,
    daysOverdue: verdict.kind === "overdue" ? verdict.daysOverdue : null,
    amount,
    reason,
    overriddenBy: actor.userId && isValidId(actor.userId) ? actor.userId.toLowerCase() : null,
  });
  await audit(
    actor.audit,
    {
      action: "APPROVAL",
      resource: "customer",
      resourceId: standing.customerId,
      changes: {
        after: { creditHold: verdict.kind, daysOverdue: verdict.daysOverdue, document: check.document, amount, reason },
        summary: `Credit hold lifted for one ${check.document.replace("_", " ")} (${verdict.kind === "blacklist" ? "blacklisted" : `${verdict.daysOverdue} days overdue`}): ${reason}`,
      },
    },
    { tx },
  );
  return { held: true, overridden: true, verdict };
}

// ── The blacklist ────────────────────────────────────────────────────────────

export interface CreditBlockView {
  id: string;
  customerId: string;
  customerName: string;
  status: "active" | "lifted";
  reason: string;
  blockedAt: string;
  liftedAt: string | null;
  liftReason: string | null;
}

function reasonOf(value: unknown, field: string): string {
  const reason = String(value ?? "").trim();
  if (reason.length < 3 || reason.length > 500) throw new ValidationError({ [field]: ["3 to 500 characters"] });
  return reason;
}

function requireManager(actor: CreditHoldActor): void {
  if (actor.isOwner === true) return;
  if (!hasPermission([...actor.permissions], ["customers.manage_credit", CREDIT_HOLD_OVERRIDE_PERMISSION])) throw new AuthorizationError("You cannot change a customer's credit");
}

/** Blacklists a customer for credit (cash still sells). One active block a customer; audited. */
export async function blockCustomerCredit(customerIdRaw: string, input: { reason?: string | null }, actor: CreditHoldActor): Promise<CreditBlockView> {
  requireManager(actor);
  const customerId = customerIdOf(customerIdRaw);
  const reason = reasonOf(input.reason, "reason");
  return withTransaction("wholesale.credit.block", async (tx) => {
    const [customer] = await tx.select({ name: customers.name }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) throw new NotFoundError("Customer");
    if (await activeBlock(customerId, tx)) throw new ConflictError("This customer is blacklisted for credit already");
    const [row] = await tx
      .insert(customerCreditBlocks)
      .values({ _id: newId(), customerId, reason, blockedBy: actor.userId && isValidId(actor.userId) ? actor.userId.toLowerCase() : null })
      .returning();
    await audit(actor.audit, { action: "STATUS_CHANGE", resource: "customer", resourceId: customerId, resourceName: customer.name, changes: { after: { creditBlacklisted: true, reason }, summary: `${customer.name} blacklisted for credit: ${reason}` } }, { tx });
    return blockView(row!, customer.name);
  });
}

/** Lifts the customer's active credit block (kept as history); audited. */
export async function liftCustomerCreditBlock(customerIdRaw: string, input: { reason?: string | null }, actor: CreditHoldActor): Promise<CreditBlockView> {
  requireManager(actor);
  const customerId = customerIdOf(customerIdRaw);
  const reason = reasonOf(input.reason, "reason");
  return withTransaction("wholesale.credit.lift", async (tx) => {
    const [customer] = await tx.select({ name: customers.name }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) throw new NotFoundError("Customer");
    const now = new Date();
    const [row] = await tx
      .update(customerCreditBlocks)
      .set({ status: "lifted", liftedAt: now, liftedBy: actor.userId && isValidId(actor.userId) ? actor.userId.toLowerCase() : null, liftReason: reason, updatedAt: now })
      .where(and(eq(customerCreditBlocks.customerId, customerId), eq(customerCreditBlocks.status, "active")))
      .returning();
    if (!row) throw new ConflictError("This customer is not blacklisted for credit");
    await audit(actor.audit, { action: "STATUS_CHANGE", resource: "customer", resourceId: customerId, resourceName: customer.name, changes: { before: { creditBlacklisted: true }, after: { creditBlacklisted: false, reason }, summary: `${customer.name} taken off the credit blacklist: ${reason}` } }, { tx });
    return blockView(row, customer.name);
  });
}

function blockView(row: typeof customerCreditBlocks.$inferSelect, customerName: string): CreditBlockView {
  return {
    id: row._id,
    customerId: row.customerId,
    customerName,
    status: row.status,
    reason: row.reason,
    blockedAt: row.blockedAt.toISOString(),
    liftedAt: row.liftedAt ? row.liftedAt.toISOString() : null,
    liftReason: row.liftReason ?? null,
  };
}

/** The blacklist: active blocks first, newest first (at most 200). */
export async function listCreditBlocks(options: { includeLifted?: boolean } = {}): Promise<{ items: CreditBlockView[] }> {
  const rows = await db
    .select({ block: customerCreditBlocks, name: customers.name })
    .from(customerCreditBlocks)
    .innerJoin(customers, eq(customers._id, customerCreditBlocks.customerId))
    .where(options.includeLifted ? undefined : eq(customerCreditBlocks.status, "active"))
    .orderBy(customerCreditBlocks.status, desc(customerCreditBlocks.blockedAt))
    .limit(200);
  return { items: rows.map((row) => blockView(row.block, row.name)) };
}

export interface CreditOverrideView {
  id: string;
  customerId: string;
  holdKind: CreditHoldKind;
  document: CreditHoldDocument;
  documentRef: string | null;
  daysOverdue: number | null;
  amount: number;
  reason: string;
  overriddenAt: string;
}

/** The overrides of one customer, or of everyone, newest first (at most 200). */
export async function listCreditOverrides(customerIdRaw?: string | null): Promise<{ items: CreditOverrideView[] }> {
  const customerId = customerIdRaw ? customerIdOf(customerIdRaw) : null;
  const rows = await db
    .select()
    .from(creditHoldOverrides)
    .where(customerId ? eq(creditHoldOverrides.customerId, customerId) : undefined)
    .orderBy(desc(creditHoldOverrides.overriddenAt))
    .limit(200);
  return {
    items: rows.map((row) => ({
      id: row._id,
      customerId: row.customerId,
      holdKind: row.holdKind,
      document: row.document,
      documentRef: row.documentRef ?? null,
      daysOverdue: row.daysOverdue ?? null,
      amount: Number(row.amount),
      reason: row.reason,
      overriddenAt: row.overriddenAt.toISOString(),
    })),
  };
}

// ── The till and the forms ───────────────────────────────────────────────────

export interface TillCreditView {
  customerId: string;
  held: boolean;
  kind: CreditHoldKind | null;
  daysOverdue: number;
  oldestDueDay: string | null;
  holdDays: number;
  /** English: what the till shows before pay. */
  message: string | null;
  /** Credit refused, cash still sells (a blacklisted customer). */
  cashOnly: boolean;
}

/** What the till and the order form show on a chosen customer before pay or confirm. */
export async function tillCreditView(customerIdRaw: string): Promise<TillCreditView> {
  const standing = await readCreditStanding(customerIdRaw);
  return {
    customerId: standing.customerId,
    held: standing.verdict.held,
    kind: standing.verdict.kind,
    daysOverdue: standing.verdict.daysOverdue,
    oldestDueDay: standing.oldestDueDay,
    holdDays: standing.holdDays,
    message: standing.verdict.message,
    cashOnly: standing.blacklist !== null,
  };
}

// ── The policy (Settings → POS, saved from the wholesale credit page) ────────

export interface CreditHoldPolicy {
  creditHold: boolean;
  creditHoldDays: number;
  creditNotes: boolean;
}

export async function readCreditHoldPolicy(): Promise<CreditHoldPolicy> {
  const pos = normalizePosSettings(((await getSettingsLean()) as { pos?: unknown }).pos);
  return { creditHold: pos.creditHold, creditHoldDays: pos.creditHoldDays, creditNotes: pos.creditNotes };
}

/** Saves the hold's switch and days and the notes' switch (Settings → POS); `settings.pos` asks it at the route. */
export async function saveCreditHoldPolicy(input: Partial<CreditHoldPolicy>, actor: CreditHoldActor): Promise<CreditHoldPolicy> {
  const updates: Record<string, unknown> = {};
  if (input.creditHold !== undefined) updates["pos.creditHold"] = input.creditHold === true;
  if (input.creditNotes !== undefined) updates["pos.creditNotes"] = input.creditNotes === true;
  if (input.creditHoldDays !== undefined) {
    const days = Number(input.creditHoldDays);
    if (!Number.isInteger(days) || days < POS_CREDIT_HOLD_DAYS.min || days > POS_CREDIT_HOLD_DAYS.max) {
      throw new ValidationError({ creditHoldDays: [`A whole number of days from ${POS_CREDIT_HOLD_DAYS.min} to ${POS_CREDIT_HOLD_DAYS.max}`] });
    }
    updates["pos.creditHoldDays"] = days;
  }
  if (Object.keys(updates).length === 0) return readCreditHoldPolicy();
  const before = await readCreditHoldPolicy();
  // Read from what was saved: the request may hold the settings it read before the save.
  const saved = normalizePosSettings((((await updateSettings(updates)) as unknown) as { pos?: unknown }).pos);
  const after: CreditHoldPolicy = { creditHold: saved.creditHold, creditHoldDays: saved.creditHoldDays, creditNotes: saved.creditNotes };
  await audit(actor.audit, { action: "SETTINGS_CHANGE", resource: "settings", resourceName: "Credit hold", changes: { before: { ...before }, after: { ...after }, fields: Object.keys(updates), summary: "Credit hold and notes settings changed" } });
  return after;
}

/** Whether credit and debit notes are on (Settings → POS "Credit and debit notes"). */
export async function creditNotesOn(): Promise<boolean> {
  return (await readCreditHoldPolicy()).creditNotes === true;
}
