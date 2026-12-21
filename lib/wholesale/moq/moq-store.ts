import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customerMoqs, customers, moqFlags, moqOverrides, products, productUnits, sales, type MoqDocument } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { hasPermission } from "../../access/permissions";
import { AuthorizationError, NotFoundError, ValidationError } from "../../api/errors";
import { audit, type AuditContext } from "../../audit";
import { tradeTypeLabel } from "../../customers/trade-types";
import { isValidId, newId } from "../../ids";
import { normalizeInventorySettings } from "../../settings/sections/inventory";
import { getSettingsLean } from "../../settings/settings-store";
import { moqBreaches, type MoqBreach, type MoqLine, type MoqRule } from "./moq-rules";

/**
 * BT W1 Wholesale (D-763; 00-shared-foundations.md `moq`, 04-wholesale.md "Customer MOQ"): the shared switch Settings →
 * Inventory "Customer minimum order" (off for a new shop; wholesale starts with it on), the rules (a product's minimum
 * and pack, for everyone, a trade type or a customer), the overrides and the offline flags.
 *
 * - Rules are read always and saved only while the switch is on; a change voids the old row and adds a new one.
 * - An override (`grantMoqOverride`) needs `sales.moq_override` and a reason; it is audited and lasts two hours, for one
 *   document kind, customer and product; the next document that needs it uses it (`moq-enforce.ts`).
 * - An offline till sale replayed under the minimum is accepted (the goods left) and flagged here for review.
 */

export const MOQ_OFF_MESSAGE = "Customer minimum orders are switched off in Settings → Inventory";
export const MOQ_OVERRIDE_PERMISSION = "sales.moq_override";
export const MOQ_OVERRIDE_HOURS = 2;

export interface MoqActor {
  userId: string | null;
  permissions: readonly string[];
  audit: AuditContext;
  isOwner?: boolean;
}

/** The switch, from settings the caller read (`inventory`) or read here. */
export async function moqOn(inventory?: unknown): Promise<boolean> {
  const section = inventory === undefined ? (await getSettingsLean() as { inventory?: unknown }).inventory : inventory;
  return normalizeInventorySettings(section).customerMoq === true;
}

async function assertOn(): Promise<void> {
  if (!(await moqOn())) throw new ValidationError(MOQ_OFF_MESSAGE);
}

export interface MoqRuleView extends MoqRule {
  id: string;
  productName: string;
  customerName: string | null;
  tradeLabel: string | null;
  note: string | null;
  updatedAt: string;
}

/** The active rules (for one product, a customer or a trade type when asked), the product's name order. */
export async function listMoqRules(filter: { productId?: string | null; customerId?: string | null; tradeType?: string | null } = {}): Promise<{ on: boolean; rules: MoqRuleView[] }> {
  const where = [eq(customerMoqs.status, "active")];
  if (filter.productId) {
    if (!isValidId(filter.productId)) return { on: await moqOn(), rules: [] };
    where.push(eq(customerMoqs.productId, filter.productId.toLowerCase()));
  }
  if (filter.customerId) {
    if (!isValidId(filter.customerId)) return { on: await moqOn(), rules: [] };
    where.push(eq(customerMoqs.customerId, filter.customerId.toLowerCase()));
  }
  if (filter.tradeType) where.push(eq(customerMoqs.tradeType, String(filter.tradeType).toLowerCase()));
  const rows = await db
    .select({ id: customerMoqs._id, productId: customerMoqs.productId, productName: products.name, tradeType: customerMoqs.tradeType, customerId: customerMoqs.customerId, customerName: customers.name, minQty: customerMoqs.minQty, packQty: customerMoqs.packQty, note: customerMoqs.note, updatedAt: customerMoqs.updatedAt })
    .from(customerMoqs)
    .innerJoin(products, eq(products._id, customerMoqs.productId))
    .leftJoin(customers, eq(customers._id, customerMoqs.customerId))
    .where(and(...where))
    .orderBy(asc(products.name), asc(customerMoqs.createdAt))
    .limit(2000);
  return {
    on: await moqOn(),
    rules: rows.map((row) => ({
      id: String(row.id),
      productId: String(row.productId),
      productName: row.productName,
      tradeType: row.tradeType ?? null,
      tradeLabel: row.tradeType ? tradeTypeLabel(row.tradeType) : null,
      customerId: row.customerId ? String(row.customerId) : null,
      customerName: row.customerName ?? null,
      minQty: Number(row.minQty),
      packQty: row.packQty === null ? null : Number(row.packQty),
      note: row.note ?? null,
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

export interface MoqRuleInput {
  productId: string;
  tradeType?: string | null;
  customerId?: string | null;
  minQty: number;
  packQty?: number | null;
  note?: string | null;
}

const KEY = /^[a-z][a-z0-9_]{0,39}$/;

/** Saves a rule for its scope (replacing the active one of the same product and scope). Audited. */
export async function saveMoqRule(input: MoqRuleInput, actor: MoqActor): Promise<MoqRuleView> {
  await assertOn();
  const errors: Record<string, string[]> = {};
  if (!isValidId(input.productId)) (errors.productId ??= []).push("Unknown product");
  const tradeType = input.tradeType ? String(input.tradeType).trim().toLowerCase() : null;
  const customerId = input.customerId ? String(input.customerId).trim().toLowerCase() : null;
  if (tradeType && customerId) (errors.customerId ??= []).push("For a trade type or a customer, not both");
  if (tradeType && !KEY.test(tradeType)) (errors.tradeType ??= []).push("Unknown trade type");
  if (customerId && !isValidId(customerId)) (errors.customerId ??= []).push("Unknown customer");
  const minQty = Number(input.minQty);
  if (!Number.isFinite(minQty) || minQty <= 0 || minQty > 1e9) (errors.minQty ??= []).push("A quantity over 0");
  const packQty = input.packQty === null || input.packQty === undefined ? null : Number(input.packQty);
  if (packQty !== null && (!Number.isFinite(packQty) || packQty <= 0 || packQty > 1e9)) (errors.packQty ??= []).push("A quantity over 0, or none");
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const productId = input.productId.toLowerCase();
  const [product] = await db.select({ id: products._id, name: products.name }).from(products).where(eq(products._id, productId)).limit(1);
  if (!product) throw new ValidationError({ productId: ["Unknown product"] });
  if (customerId) {
    const [customer] = await db.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) throw new ValidationError({ customerId: ["Unknown customer"] });
  }
  const note = input.note ? String(input.note).trim().slice(0, 200) || null : null;
  const round6 = (value: number) => Math.round(value * 1e6) / 1e6;
  const id = newId();
  await withTransaction("moq.save", async (tx) => {
    const scope = and(eq(customerMoqs.productId, productId), eq(customerMoqs.status, "active"), tradeType ? eq(customerMoqs.tradeType, tradeType) : isNull(customerMoqs.tradeType), customerId ? eq(customerMoqs.customerId, customerId) : isNull(customerMoqs.customerId));
    const before = await tx.update(customerMoqs).set({ status: "void", voidedBy: actor.userId }).where(scope).returning({ minQty: customerMoqs.minQty, packQty: customerMoqs.packQty });
    await tx.insert(customerMoqs).values({ _id: id, productId, tradeType, customerId, minQty: round6(minQty), packQty: packQty === null ? null : round6(packQty), note, setBy: actor.userId });
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "product",
        resourceId: productId,
        resourceName: product.name,
        changes: { summary: `Set the minimum order of ${product.name}${tradeType ? ` for ${tradeTypeLabel(tradeType)}` : customerId ? " for one customer" : ""} to ${minQty}${packQty ? ` in packs of ${packQty}` : ""}`, before: before[0] ?? null, after: { tradeType, customerId, minQty, packQty } },
      },
      { tx },
    );
  });
  return (await listMoqRules({ productId })).rules.find((rule) => rule.id === id)!;
}

/** Voids a rule (the product then follows the next scope's, or none). Audited. */
export async function voidMoqRule(id: string, actor: MoqActor): Promise<{ id: string; status: "void" }> {
  await assertOn();
  if (!isValidId(id)) throw new NotFoundError("Minimum order not found");
  const [row] = await db.update(customerMoqs).set({ status: "void", voidedBy: actor.userId }).where(and(eq(customerMoqs._id, id.toLowerCase()), eq(customerMoqs.status, "active"))).returning({ id: customerMoqs._id, productId: customerMoqs.productId, minQty: customerMoqs.minQty });
  if (!row) throw new NotFoundError("Minimum order not found");
  await audit(actor.audit, { action: "UPDATE", resource: "product", resourceId: row.productId, changes: { summary: `Removed a minimum order of ${Number(row.minQty)}`, before: { minQty: Number(row.minQty) } } });
  return { id: String(row.id), status: "void" };
}

/** The active rules of some products (enforcement's read). */
export async function moqRulesFor(productIds: readonly string[], executor: Executor = db): Promise<MoqRule[]> {
  const ids = [...new Set(productIds.map((id) => String(id).toLowerCase()).filter(isValidId))];
  if (ids.length === 0) return [];
  const rows = await executor
    .select({ productId: customerMoqs.productId, tradeType: customerMoqs.tradeType, customerId: customerMoqs.customerId, minQty: customerMoqs.minQty, packQty: customerMoqs.packQty })
    .from(customerMoqs)
    .where(and(eq(customerMoqs.status, "active"), inArray(customerMoqs.productId, ids)));
  return rows.map((row) => ({ productId: String(row.productId), tradeType: row.tradeType ?? null, customerId: row.customerId ? String(row.customerId) : null, minQty: Number(row.minQty), packQty: row.packQty === null ? null : Number(row.packQty) }));
}

/** Who buys: the customer and their trade type (a walk-in: none). */
export async function buyerOf(customerId: string | null | undefined, executor: Executor = db): Promise<{ customerId: string | null; tradeType: string | null }> {
  if (!customerId || !isValidId(customerId)) return { customerId: null, tradeType: null };
  const [row] = await executor.select({ id: customers._id, tradeType: customers.tradeType }).from(customers).where(eq(customers._id, customerId.toLowerCase())).limit(1);
  return row ? { customerId: String(row.id), tradeType: row.tradeType ?? null } : { customerId: null, tradeType: null };
}

/** A document's lines in base units: a line in a pack (posmic CG-37, D-490) counts packs × factor. */
export async function baseLinesOf(lines: ReadonlyArray<{ productId?: string | null; qty: number | string; packUnitId?: string | null }>, executor: Executor = db): Promise<MoqLine[]> {
  const packIds = [...new Set(lines.map((line) => line.packUnitId).filter((id): id is string => Boolean(id && isValidId(id))).map((id) => id.toLowerCase()))];
  const factors = packIds.length ? await executor.select({ id: productUnits._id, factor: productUnits.factor }).from(productUnits).where(inArray(productUnits._id, packIds)) : [];
  const factorOf = new Map(factors.map((row) => [String(row.id), Number(row.factor)]));
  return lines
    .filter((line) => line.productId)
    .map((line) => ({ productId: String(line.productId).toLowerCase(), qty: Number(line.qty) * (line.packUnitId ? (factorOf.get(line.packUnitId.toLowerCase()) ?? 1) : 1) }));
}

/** The breaches of some lines for a customer (none while the switch is off). */
export async function breachesFor(customerId: string | null | undefined, lines: readonly MoqLine[], executor: Executor = db): Promise<MoqBreach[]> {
  if (lines.length === 0) return [];
  const rules = await moqRulesFor(lines.map((line) => line.productId), executor);
  if (rules.length === 0) return [];
  return moqBreaches(lines, rules, await buyerOf(customerId, executor));
}

export async function productNames(ids: readonly string[], executor: Executor = db): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await executor.select({ id: products._id, name: products.name }).from(products).where(inArray(products._id, [...ids]));
  return new Map(rows.map((row) => [String(row.id), row.name]));
}

export interface MoqCheckView {
  on: boolean;
  breaches: Array<MoqBreach & { name: string; overridden: boolean }>;
}

/** The screens' check before sending (`POST /api/v1/moq/check`): which lines fall short, and which an open override covers. */
export async function checkMoq(input: { document: MoqDocument; customerId?: string | null; lines: ReadonlyArray<{ productId: string; qty: number; packUnitId?: string | null }> }): Promise<MoqCheckView> {
  if (!(await moqOn())) return { on: false, breaches: [] };
  const breaches = await breachesFor(input.customerId, await baseLinesOf(input.lines));
  if (breaches.length === 0) return { on: true, breaches: [] };
  const [names, open] = await Promise.all([productNames(breaches.map((each) => each.productId)), openOverrides(input.document, input.customerId ?? null, breaches.map((each) => each.productId))]);
  return { on: true, breaches: breaches.map((each) => ({ ...each, name: names.get(each.productId) ?? each.productId, overridden: open.has(each.productId) })) };
}

/** The open, unexpired overrides for a document kind and customer, by product (the oldest first). */
export async function openOverrides(document: MoqDocument, customerId: string | null, productIds: readonly string[], executor: Executor = db): Promise<Map<string, { id: string; reason: string }>> {
  const ids = [...new Set(productIds)].filter(isValidId);
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({ id: moqOverrides._id, productId: moqOverrides.productId, reason: moqOverrides.reason })
    .from(moqOverrides)
    .where(and(eq(moqOverrides.status, "open"), eq(moqOverrides.document, document), inArray(moqOverrides.productId, ids), gt(moqOverrides.expiresAt, sql`now()`), customerId ? eq(moqOverrides.customerId, customerId.toLowerCase()) : isNull(moqOverrides.customerId)))
    .orderBy(asc(moqOverrides.createdAt));
  const out = new Map<string, { id: string; reason: string }>();
  for (const row of rows) if (!out.has(String(row.productId))) out.set(String(row.productId), { id: String(row.id), reason: row.reason });
  return out;
}

/**
 * Lets the next `document` of this customer (null: a walk-in at the till) go under the minimum of these products: needs
 * `sales.moq_override` and a reason of 3 to 300 characters; lasts two hours; audited (APPROVAL).
 */
export async function grantMoqOverride(input: { document: MoqDocument; customerId?: string | null; productIds: readonly string[]; reason: string }, actor: MoqActor): Promise<{ overrides: Array<{ id: string; productId: string; expiresAt: string }> }> {
  await assertOn();
  if (!actor.isOwner && !hasPermission(actor.permissions, MOQ_OVERRIDE_PERMISSION)) throw new AuthorizationError("You may not override a minimum order");
  const reason = String(input.reason ?? "").trim().replace(/\s+/g, " ");
  if (reason.length < 3 || reason.length > 300) throw new ValidationError({ reason: ["Say why, in 3 to 300 characters"] });
  const productIds = [...new Set((input.productIds ?? []).map((id) => String(id).toLowerCase()))];
  if (productIds.length === 0 || productIds.length > 200 || productIds.some((id) => !isValidId(id))) throw new ValidationError({ productIds: ["Choose the products"] });
  const names = await productNames(productIds);
  if (names.size !== productIds.length) throw new ValidationError({ productIds: ["Unknown product"] });
  const customer = input.customerId ? await buyerOf(input.customerId) : { customerId: null };
  if (input.customerId && !customer.customerId) throw new ValidationError({ customerId: ["Unknown customer"] });
  const expiresAt = new Date(Date.now() + MOQ_OVERRIDE_HOURS * 3_600_000);
  const rows = productIds.map((productId) => ({ _id: newId(), document: input.document, customerId: customer.customerId, productId, reason, grantedBy: actor.userId, expiresAt }));
  await withTransaction("moq.override", async (tx) => {
    await tx.insert(moqOverrides).values(rows);
    await audit(
      actor.audit,
      {
        action: "APPROVAL",
        resource: input.document === "sale" ? "sale" : input.document === "quotation" ? "quotation" : "customer",
        resourceId: customer.customerId ?? undefined,
        changes: { summary: `Allowed under the minimum order on the next ${input.document.replace("_", " ")}: ${[...names.values()].join(", ")}. Reason: ${reason}` },
        metadata: { moqOverride: { document: input.document, customerId: customer.customerId, productIds, reason } },
      },
      { tx },
    );
  });
  return { overrides: rows.map((row) => ({ id: row._id, productId: row.productId, expiresAt: expiresAt.toISOString() })) };
}

/** Marks overrides used by a document (inside its transaction when given). */
export async function consumeOverrides(ids: readonly string[], usedRef: string | null, executor: Executor = db): Promise<void> {
  if (ids.length === 0) return;
  await executor.update(moqOverrides).set({ status: "used", usedRef: usedRef ? usedRef.slice(0, 60) : null, usedAt: new Date() }).where(and(inArray(moqOverrides._id, [...ids]), eq(moqOverrides.status, "open")));
}

/** An offline sale's breaches written for review (once per sale and product). */
export async function flagOfflineSale(input: { saleId: string; customerId: string | null; breaches: readonly MoqBreach[] }, executor: Executor): Promise<number> {
  if (input.breaches.length === 0) return 0;
  const written = await executor
    .insert(moqFlags)
    .values(input.breaches.map((breach) => ({ _id: newId(), saleId: input.saleId, productId: breach.productId, customerId: input.customerId, qty: breach.qty, minQty: breach.minQty, packQty: breach.packQty })))
    .onConflictDoNothing({ target: [moqFlags.saleId, moqFlags.productId] })
    .returning({ id: moqFlags._id });
  return written.length;
}

export interface MoqFlagView {
  id: string;
  saleId: string;
  saleNumber: string;
  productId: string;
  productName: string;
  customerId: string | null;
  customerName: string | null;
  qty: number;
  minQty: number;
  packQty: number | null;
  status: "open" | "cleared";
  note: string | null;
  createdAt: string;
}

/** The offline sales flagged under the minimum (open first, newest first). */
export async function listMoqFlags(filter: { status?: "open" | "cleared" | null } = {}): Promise<{ flags: MoqFlagView[] }> {
  const rows = await db
    .select({ id: moqFlags._id, saleId: moqFlags.saleId, saleNumber: sales.number, productId: moqFlags.productId, productName: products.name, customerId: moqFlags.customerId, customerName: customers.name, qty: moqFlags.qty, minQty: moqFlags.minQty, packQty: moqFlags.packQty, status: moqFlags.status, note: moqFlags.note, createdAt: moqFlags.createdAt })
    .from(moqFlags)
    .innerJoin(sales, eq(sales._id, moqFlags.saleId))
    .innerJoin(products, eq(products._id, moqFlags.productId))
    .leftJoin(customers, eq(customers._id, moqFlags.customerId))
    .where(filter.status ? eq(moqFlags.status, filter.status) : undefined)
    .orderBy(desc(moqFlags.createdAt))
    .limit(500);
  return {
    flags: rows.map((row) => ({
      id: String(row.id),
      saleId: String(row.saleId),
      saleNumber: row.saleNumber,
      productId: String(row.productId),
      productName: row.productName,
      customerId: row.customerId ? String(row.customerId) : null,
      customerName: row.customerName ?? null,
      qty: Number(row.qty),
      minQty: Number(row.minQty),
      packQty: row.packQty === null ? null : Number(row.packQty),
      status: row.status,
      note: row.note ?? null,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

/** Clears a flag after review, with a note. Audited. */
export async function clearMoqFlag(id: string, input: { note?: string | null }, actor: MoqActor): Promise<{ id: string; status: "cleared" }> {
  if (!isValidId(id)) throw new NotFoundError("Flag not found");
  const note = input.note ? String(input.note).trim().slice(0, 300) || null : null;
  const [row] = await db.update(moqFlags).set({ status: "cleared", clearedBy: actor.userId, note }).where(and(eq(moqFlags._id, id.toLowerCase()), eq(moqFlags.status, "open"))).returning({ id: moqFlags._id, saleId: moqFlags.saleId });
  if (!row) throw new NotFoundError("Flag not found");
  await audit(actor.audit, { action: "UPDATE", resource: "sale", resourceId: row.saleId, changes: { summary: `Reviewed an offline sale under the minimum order${note ? `: ${note}` : ""}` } });
  return { id: String(row.id), status: "cleared" };
}
