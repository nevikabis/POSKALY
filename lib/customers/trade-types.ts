import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, priceLists, tradeTypeTerms } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "../api/errors";
import { audit, type AuditContext } from "../audit";
import { isValidId, newId } from "../ids";
import { normalizePosSettings } from "../settings/sections/pos";
import { getSettingsLean } from "../settings/settings-store";

/**
 * BT A shared (D-774; docs/business-types/00-shared-foundations.md F3): a customer's trade type, apart from the group (a
 * Dealer may be in the Gold group or the Silver one). A shared feature behind Settings → POS "Customer trade type"
 * (wholesale, hardware and auto parts start with it on).
 *
 * - The vocabulary is the type's (`TRADE_TYPE_VOCABULARY`): wholesale Retailer, Dealer, Sub-dealer, Distributor; hardware
 *   Contractor, Builder, Engineer; auto parts Garage, Fleet, Taxi, Insurance. Any of them may be used by any shop (a hardware
 *   shop that also sells to dealers), and a shop may add its own key through its terms.
 * - A trade type's terms (`trade_type_terms`): the price list, credit limit and payment terms a customer of that trade
 *   starts with. Setting a customer's trade type may apply them (`applyTerms`): the credit limit and the payment terms are
 *   written on the customer; the price list is read by wave 2's price resolver through `tradeTypeOf`.
 * - The reads wave 2 and the reports key off: `tradeTypeOf` (a customer's trade and its terms), `customerHasTradeType`
 *   (promotion eligibility), `customersByTradeType` (the customer report's summary).
 *
 * Reads always answer; a write while the switch is off is refused.
 */

export const TRADE_TYPES_OFF_MESSAGE = "Customer trade types are switched off in Settings → POS";

export interface TradeTypeWord {
  key: string;
  label: string;
}

const word = (key: string, label: string): TradeTypeWord => ({ key, label });

export const TRADE_TYPE_VOCABULARY: Readonly<Record<string, readonly TradeTypeWord[]>> = Object.freeze({
  wholesale: Object.freeze([word("retailer", "Retailer"), word("dealer", "Dealer"), word("sub_dealer", "Sub-dealer"), word("distributor", "Distributor")]),
  hardware: Object.freeze([word("contractor", "Contractor"), word("builder", "Builder"), word("engineer", "Engineer")]),
  auto_parts: Object.freeze([word("garage", "Garage"), word("fleet", "Fleet"), word("taxi", "Taxi"), word("insurance", "Insurance")]),
});

/** Every word of every type's vocabulary, by key (the first label wins). */
export const TRADE_TYPE_WORDS: ReadonlyMap<string, string> = new Map(Object.values(TRADE_TYPE_VOCABULARY).flatMap((list) => list.map((each) => [each.key, each.label] as const)));

const KEY = /^[a-z][a-z0-9_]{0,39}$/;

/** The vocabulary a business type starts from (empty: none of its own; the shop may still use any word). */
export function tradeTypesForIndustry(industry: string | null | undefined): readonly TradeTypeWord[] {
  return industry && Object.hasOwn(TRADE_TYPE_VOCABULARY, industry) ? TRADE_TYPE_VOCABULARY[industry]! : [];
}

/** A key's label: the vocabulary's, else the key in words ("site_agent" → "Site agent"). */
export function tradeTypeLabel(key: string): string {
  const known = TRADE_TYPE_WORDS.get(key);
  if (known) return known;
  const words = key.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export async function tradeTypesOn(): Promise<boolean> {
  const settings = await getSettingsLean();
  return normalizePosSettings((settings as { pos?: unknown }).pos).tradeTypes === true;
}

async function assertOn(): Promise<void> {
  if (!(await tradeTypesOn())) throw new ValidationError(TRADE_TYPES_OFF_MESSAGE);
}

export interface TradeTypeTermsView {
  tradeType: string;
  label: string;
  priceListId: string | null;
  priceListName: string | null;
  creditLimit: number | null;
  paymentTermsDays: number | null;
}

export interface TradeTypesView {
  on: boolean;
  vocabulary: Record<string, TradeTypeWord[]>;
  terms: TradeTypeTermsView[];
}

async function termsRows(tradeType?: string): Promise<TradeTypeTermsView[]> {
  const rows = await db
    .select({ tradeType: tradeTypeTerms.tradeType, priceListId: tradeTypeTerms.priceListId, priceListName: priceLists.name, creditLimit: tradeTypeTerms.creditLimit, paymentTermsDays: tradeTypeTerms.paymentTermsDays })
    .from(tradeTypeTerms)
    .leftJoin(priceLists, eq(priceLists._id, tradeTypeTerms.priceListId))
    .where(tradeType ? eq(tradeTypeTerms.tradeType, tradeType) : undefined)
    .orderBy(asc(tradeTypeTerms.tradeType));
  return rows.map((row) => ({
    tradeType: row.tradeType,
    label: tradeTypeLabel(row.tradeType),
    priceListId: row.priceListId ? String(row.priceListId) : null,
    priceListName: row.priceListName ?? null,
    creditLimit: row.creditLimit === null ? null : Number(row.creditLimit),
    paymentTermsDays: row.paymentTermsDays ?? null,
  }));
}

/** The vocabularies and the shop's terms by trade type. */
export async function listTradeTypes(): Promise<TradeTypesView> {
  return {
    on: await tradeTypesOn(),
    vocabulary: Object.fromEntries(Object.entries(TRADE_TYPE_VOCABULARY).map(([type, list]) => [type, [...list]])),
    terms: await termsRows(),
  };
}

/** Whether a key may be given to a customer: a vocabulary word or one the shop made terms for. */
async function knownTradeType(key: string): Promise<boolean> {
  if (TRADE_TYPE_WORDS.has(key)) return true;
  const [row] = await db.select({ id: tradeTypeTerms._id }).from(tradeTypeTerms).where(eq(tradeTypeTerms.tradeType, key)).limit(1);
  return Boolean(row);
}

export interface TradeTypeTermsInput {
  priceListId?: string | null;
  creditLimit?: number | null;
  paymentTermsDays?: number | null;
}

/** Saves a trade type's terms whole (a new key of the shop's own too); null clears each. */
export async function saveTradeTypeTerms(tradeType: string, input: TradeTypeTermsInput, actor: { audit: AuditContext }): Promise<TradeTypeTermsView> {
  await assertOn();
  const errors: Record<string, string[]> = {};
  const key = String(tradeType ?? "").trim().toLowerCase();
  if (!KEY.test(key)) (errors.tradeType ??= []).push("Small letters, digits and _, starting with a letter, at most 40");
  let priceListId: string | null = null;
  if (input.priceListId) {
    if (!isValidId(input.priceListId)) (errors.priceListId ??= []).push("Unknown price list");
    else {
      const [list] = await db.select({ id: priceLists._id }).from(priceLists).where(eq(priceLists._id, input.priceListId.toLowerCase())).limit(1);
      if (!list) (errors.priceListId ??= []).push("Unknown price list");
      else priceListId = String(list.id);
    }
  }
  const creditLimit = input.creditLimit === null || input.creditLimit === undefined ? null : Number(input.creditLimit);
  if (creditLimit !== null && (!Number.isFinite(creditLimit) || creditLimit < 0)) (errors.creditLimit ??= []).push("An amount of 0 or more");
  const days = input.paymentTermsDays === null || input.paymentTermsDays === undefined ? null : Number(input.paymentTermsDays);
  if (days !== null && (!Number.isInteger(days) || days < 0 || days > 3650)) (errors.paymentTermsDays ??= []).push("Whole days, 0 to 3650");
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const now = new Date();
  await db
    .insert(tradeTypeTerms)
    .values({ _id: newId(), tradeType: key, priceListId, creditLimit: creditLimit === null ? null : Number(creditLimit.toFixed(4)), paymentTermsDays: days, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [tradeTypeTerms.tradeType],
      set: { priceListId, creditLimit: creditLimit === null ? null : Number(creditLimit.toFixed(4)), paymentTermsDays: days, updatedAt: now },
    });
  await audit(actor.audit, {
    action: "SETTINGS_CHANGE",
    resource: "customer",
    resourceName: tradeTypeLabel(key),
    changes: { summary: `Saved the terms of the trade type ${tradeTypeLabel(key)}`, after: { priceListId, creditLimit, paymentTermsDays: days } },
  });
  return (await termsRows(key))[0]!;
}

export interface CustomerTradeTypeView {
  customerId: string;
  tradeType: string | null;
  label: string | null;
  terms: TradeTypeTermsView | null;
}

/** A customer's trade type and its terms: what wave 2's price, credit and promotion rules read. */
export async function tradeTypeOf(customerId: string): Promise<CustomerTradeTypeView> {
  if (!isValidId(customerId)) throw new NotFoundError("Customer not found");
  const [row] = await db.select({ id: customers._id, tradeType: customers.tradeType }).from(customers).where(eq(customers._id, customerId.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Customer not found");
  const tradeType = row.tradeType ?? null;
  const terms = tradeType ? ((await termsRows(tradeType))[0] ?? null) : null;
  return { customerId: String(row.id), tradeType, label: tradeType ? tradeTypeLabel(tradeType) : null, terms };
}

/** Promotion eligibility and the like: whether the customer's trade type is one of these (none asked: any customer). */
export async function customerHasTradeType(customerId: string | null | undefined, tradeTypes: readonly string[]): Promise<boolean> {
  if (tradeTypes.length === 0) return true;
  if (!customerId || !isValidId(customerId)) return false;
  const [row] = await db.select({ tradeType: customers.tradeType }).from(customers).where(eq(customers._id, customerId.toLowerCase())).limit(1);
  return Boolean(row?.tradeType && tradeTypes.includes(row.tradeType));
}

/**
 * Gives a customer a trade type (null: none). With `applyTerms`, the trade's credit limit and payment terms are written on
 * the customer too (those the terms say). Audited.
 */
export async function setCustomerTradeType(customerId: string, input: { tradeType: string | null; applyTerms?: boolean }, actor: { audit: AuditContext }): Promise<CustomerTradeTypeView> {
  await assertOn();
  if (!isValidId(customerId)) throw new NotFoundError("Customer not found");
  const tradeType = input.tradeType ? String(input.tradeType).trim().toLowerCase() : null;
  if (tradeType && (!KEY.test(tradeType) || !(await knownTradeType(tradeType)))) throw new ValidationError({ tradeType: ["Unknown trade type"] });
  const terms = tradeType && input.applyTerms ? ((await termsRows(tradeType))[0] ?? null) : null;
  await withTransaction("customer.tradeType", async (tx) => {
    const [before] = await tx.select({ id: customers._id, name: customers.name, tradeType: customers.tradeType }).from(customers).where(eq(customers._id, customerId.toLowerCase())).limit(1).for("update");
    if (!before) throw new NotFoundError("Customer not found");
    const set: Partial<typeof customers.$inferInsert> = { tradeType, updatedAt: new Date() };
    if (terms?.creditLimit !== null && terms?.creditLimit !== undefined) set.creditLimit = Number(terms.creditLimit.toFixed(4));
    if (terms?.paymentTermsDays !== null && terms?.paymentTermsDays !== undefined) set.paymentTermsDays = terms.paymentTermsDays;
    await tx.update(customers).set(set).where(eq(customers._id, before.id));
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "customer",
        resourceId: String(before.id),
        resourceName: before.name,
        changes: {
          before: { tradeType: before.tradeType ?? null },
          after: { tradeType, ...(terms ? { creditLimit: terms.creditLimit, paymentTermsDays: terms.paymentTermsDays } : {}) },
          fields: ["tradeType"],
          summary: tradeType ? `Set the trade type of ${before.name} to ${tradeTypeLabel(tradeType)}` : `Cleared the trade type of ${before.name}`,
        },
      },
    );
  });
  return tradeTypeOf(customerId);
}

export interface TradeTypeSummaryRow {
  tradeType: string;
  label: string;
  customers: number;
  /** What they owe on credit sales together. */
  balanceDue: number;
}

/** The customer report's summary by trade type (the customers with one). */
export async function customersByTradeType(): Promise<{ rows: TradeTypeSummaryRow[] }> {
  const rows = await db
    .select({ tradeType: customers.tradeType, count: sql<number>`count(*)::int`, due: sql<string>`coalesce(sum(${customers.balanceDue}), 0)` })
    .from(customers)
    .where(and(isNotNull(customers.tradeType)))
    .groupBy(customers.tradeType)
    .orderBy(asc(customers.tradeType));
  return {
    rows: rows.map((row) => ({ tradeType: String(row.tradeType), label: tradeTypeLabel(String(row.tradeType)), customers: Number(row.count), balanceDue: Number(row.due) })),
  };
}
