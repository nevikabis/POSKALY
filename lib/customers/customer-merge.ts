import "server-only";

import { and, eq, sql, type SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { foreignKeyPlaces, sqlPlace, type ReferencePlace } from "@/lib/locations/references";
import { phoneSearchKeys } from "@/lib/parties/search-keys";
import { readPartyDefaults } from "@/lib/parties/party-settings";
import { writeSearchKeys } from "@/lib/parties/party-store";
import { checkCustomerFields } from "@/lib/parties/party-validation";
import type { NoteAuthor } from "@/lib/parties/party-notes";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import * as schema from "@/lib/pg/schema";
import { customers, storeCreditAccounts, storeCreditTransactions } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { refreshStoreCreditBalance } from "@/lib/store-credit/store-credit";
import { setCustomerBalanceCaches } from "@/lib/customers/customer-balances";
import {
  mergedNoteBody,
  mergeRecordKind,
  mergeRefusal,
  planMergedContact,
  type MergeContactPlan,
} from "@/lib/customers/customer-duplicates";
import { addCustomerNote, getCustomer, readCustomerRecord } from "@/lib/customers/customers";
import { recomputeCustomerStats } from "@/lib/customers/customer-stats";
import { setMarketingConsent } from "@/lib/customers/marketing-consent";
import { refreshLifetimePoints, refreshLoyaltyLastActivity } from "@/lib/loyalty/loyalty";
import type { ConsentState } from "@/lib/marketing/marketing-values";
import type { CustomerRecord } from "@/lib/customers/customer-record";
import type { CustomerDetail } from "@/lib/customers/customer-types";

/**
 * Joining two records of one person (Customers audit, gap A): everything
 * that points at the dropped customer is moved to the kept one, in one
 * transaction, and the dropped customer is deleted.
 *
 * What points at a customer is found the way `countReferences` finds it
 * (lib/locations/references.ts): every foreign key the schema declares on
 * `customers.id`, plus the two party places that name a customer by
 * `party_type` + `party_id`. So a table a later session adds is moved too
 * without editing this file. Each table there today was read by hand
 * (2026-10-25):
 *
 * - sales, sale_returns, customer_receipts, customer_write_offs, gift_cards,
 *   quotations (docs/QUOTATION_PLAN.md, 2026-11-01):
 *   the `customer_id` moves. No unique key involves it. Their `customer_name`
 *   (and an opening due's `party_name`) are snapshots of the name on the
 *   document when it was written and stay as they were: a receipt printed to
 *   "Hasan M." still reads so.
 * - customer_notes, loyalty_transactions, gift_card_transactions
 *   (`store_credit_customer_id`) and journal_lines (`party_id`): append-only.
 *   Their trigger lets an UPDATE through that changes that one column and
 *   nothing else (lib/pg/migrations, the append-only migration): the amounts,
 *   dates and signatures are untouched, only whose they are. A loyalty row's
 *   `balance_after` stays the snapshot it was (the dropped customer's running
 *   balance then).
 * - store_credit_accounts: one per customer and currency (unique). The
 *   dropped customer's account is re-pointed when the kept one has none in
 *   that currency; otherwise its transactions move to the kept account and
 *   it is deleted. A store-credit hold still open (a sale being rung up with
 *   their credit) refuses the merge until it settles.
 * - opening_dues (`party_type` customer): `party_id` moves.
 * - customer_search_keys: the dropped customer's go with them (ON DELETE
 *   CASCADE); the kept one's phone keys follow a phone they take.
 * - customers.client_request_id (an offline till's id for the create): the
 *   dropped customer's is not kept — the kept customer has their own, and a
 *   replay finds them by the phone or email that moved.
 *
 * Every move is a plain UPDATE of that one column: like the MongoDB driver
 * writes it replaced, it leaves the rows' `updated_at` as it was.
 *
 * The kept customer's caches are then rebuilt from their truth, the way the
 * reconcile does (lib/accounting/balance-caches.ts): `due` from the sales'
 * and opening dues' `due`, `loyaltyPoints` from the loyalty rows (the rule of
 * lib/loyalty's `rebuildLoyaltyBalance`, here in this transaction),
 * `storeCredit` from the live lots (`refreshStoreCreditBalance`), and the
 * CRM figures (docs/CRM_PLAN.md P9, P10): the lifetime points from the
 * loyalty rows, the purchase figures of every branch from the sales and
 * returns. The marketing consent: the newer change wins (`mergeConsent`).
 * Two rows of one campaign and channel leave one (`joinCampaignRecipients`).
 */

/** Who merges: the merge note is signed with their name. */
export type MergeActor = NoteAuthor;

/** Handled by hand before the generic pass: one account per customer and currency. */
const BY_HAND = new Set(["store_credit_accounts"]);

/** A column, outside `customers`, that names a customer by its foreign key. */
interface CustomerColumn {
  table: string;
  column: string;
}

let customerColumns: CustomerColumn[] | null = null;

/**
 * Every foreign key on `customers.id`, from the schema. Keys that delete
 * their rows with the customer (the search keys) are the customer's own part
 * and are left to go with them.
 */
function columnsNamingCustomers(): CustomerColumn[] {
  customerColumns ??= (Object.values(schema) as unknown[])
    .filter((value): value is PgTable => value instanceof PgTable)
    .flatMap((table) => {
      const config = getTableConfig(table);
      if (BY_HAND.has(config.name)) return [];
      return config.foreignKeys.flatMap((foreignKey) => {
        const reference = foreignKey.reference();
        if (getTableConfig(reference.foreignTable).name !== "customers" || foreignKey.onDelete === "cascade") return [];
        return [{ table: config.name, column: reference.columns[0]!.name }];
      });
    });
  return customerColumns;
}

/** Where a customer is named as a party: no foreign key can be declared there (lib/locations/references.ts). */
const PARTY_TABLES = ["opening_dues", "journal_lines"] as const;

function partyPlaces(): ReferencePlace[] {
  return [
    sqlPlace("opening_dues", "OpeningDue", (id) => sql`party_type = 'customer' and party_id = ${id}`),
    sqlPlace("journal_lines", "Journal", (id) => sql`party_type = 'customer' and party_id = ${id}`),
  ];
}

/**
 * How many records of each kind (`MERGE_RECORD_KINDS`) name the customer, in
 * `executor`: a merge counts inside its own transaction. A child table's rows
 * (a journal's lines) count their record once, as MongoDB counted documents.
 */
async function countRecords(id: string, executor: Executor = getDb()): Promise<Record<string, number>> {
  const byModel = new Map<string, SQL[]>();
  for (const place of [...foreignKeyPlaces("customers"), ...partyPlaces()]) {
    byModel.set(place.model, [...(byModel.get(place.model) ?? []), place.recordIds(id)]);
  }
  const models = [...byModel.keys()];
  const columns = models.map(
    (model, index) =>
      sql`(select count(*) from (${sql.join(byModel.get(model)!, sql` union `)}) as refs)::int as ${sql.identifier(`m${index}`)}`,
  );
  const result = await executor.execute<Record<string, number>>(sql`select ${sql.join(columns, sql`, `)}`);
  const row = result.rows[0] ?? {};
  const counts: Record<string, number> = {};
  models.forEach((model, index) => {
    const count = Number(row[`m${index}`] ?? 0);
    if (count > 0) counts[mergeRecordKind(model)] = (counts[mergeRecordKind(model)] ?? 0) + count;
  });
  return counts;
}

function idOf(value: string, field: string): string {
  if (!isValidId(value)) throw new ValidationError({ [field]: ["Not a valid customer"] });
  return value.toLowerCase();
}

function contactSide(customer: CustomerRecord) {
  return {
    phone: customer.phone ?? null,
    email: customer.email ?? null,
    company: customer.company ?? null,
    taxId: customer.taxId ?? null,
    address: (customer.address as Record<string, unknown> | undefined) ?? null,
    groupId: customer.groupId ?? null,
    tags: customer.tags ?? [],
  };
}

export interface CustomerMergeSide {
  customer: CustomerDetail;
  /** How many records of each kind name them (`MERGE_RECORD_KINDS`). */
  records: Record<string, number>;
}

export interface CustomerMergePreview {
  keep: CustomerMergeSide;
  drop: CustomerMergeSide;
  /** What the kept customer's details become. */
  contact: MergeContactPlan;
  /** Why it cannot run now, if anything (an open store-credit hold). */
  blocker: string | null;
}

async function openCreditHold(dropId: string, executor: Executor = getDb()): Promise<boolean> {
  const [hold] = await executor
    .select({ _id: storeCreditTransactions._id })
    .from(storeCreditTransactions)
    .where(
      and(
        eq(storeCreditTransactions.customerId, dropId),
        eq(storeCreditTransactions.type, "redeem"),
        eq(storeCreditTransactions.status, "held"),
      ),
    )
    .limit(1);
  return Boolean(hold);
}

const HOLD_MESSAGE = "A sale using this customer's store credit is still being rung up. Try again once it is finished.";

/** Both customers side by side and what a merge would do: the screen's preview. */
export async function previewCustomerMerge(keepId: string, dropId: string): Promise<CustomerMergePreview> {
  const refusal = mergeRefusal(keepId, dropId);
  if (refusal) throw new ValidationError({ dropId: [refusal] });
  const keep = idOf(keepId, "id");
  const drop = idOf(dropId, "dropId");
  const [keepDoc, dropDoc] = await Promise.all([readCustomerRecord(keep), readCustomerRecord(drop)]);
  if (!keepDoc || !dropDoc) throw new NotFoundError("Customer");
  const [keepDetail, dropDetail, keepRecords, dropRecords, held] = await Promise.all([
    getCustomer(keepId),
    getCustomer(dropId),
    countRecords(keep),
    countRecords(drop),
    openCreditHold(drop),
  ]);
  return {
    keep: { customer: keepDetail!, records: keepRecords },
    drop: { customer: dropDetail!, records: dropRecords },
    contact: planMergedContact(contactSide(keepDoc), contactSide(dropDoc)),
    blocker: held ? HOLD_MESSAGE : null,
  };
}

export interface CustomerMergeResult {
  customer: CustomerDetail;
  /** The dropped customer as they were, for the activity log. */
  dropped: Record<string, unknown>;
  /** Records moved, per kind. */
  moved: Record<string, number>;
}

/** `update <table> set <column> = to where <column> = from [and …]`, below the ORM: no `updated_at` moves. */
async function repoint(tx: Tx, table: string, column: string, from: string, to: string, also?: SQL): Promise<void> {
  await tx.execute(
    sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = ${to}
        where ${sql.identifier(column)} = ${from}${also ? sql` and ${also}` : sql``}`,
  );
}

/** The dropped customer's store credit accounts joined to the kept customer's. */
async function moveStoreCredit(from: string, to: string, tx: Tx): Promise<void> {
  const accounts = await tx
    .select({ _id: storeCreditAccounts._id, currency: storeCreditAccounts.currency })
    .from(storeCreditAccounts)
    .where(eq(storeCreditAccounts.customerId, from));
  for (const account of accounts) {
    const [kept] = await tx
      .select({ _id: storeCreditAccounts._id })
      .from(storeCreditAccounts)
      .where(and(eq(storeCreditAccounts.customerId, to), eq(storeCreditAccounts.currency, account.currency)))
      .limit(1);
    if (kept) {
      // Two accounts in one currency cannot stand (unique): the lots join the kept account.
      await tx.execute(
        sql`update ${storeCreditTransactions} set account_id = ${kept._id}, customer_id = ${to} where account_id = ${account._id}`,
      );
      await tx.delete(storeCreditAccounts).where(eq(storeCreditAccounts._id, account._id));
    } else {
      // Its transactions follow in the generic pass (their `customer_id`).
      await repoint(tx, "store_credit_accounts", "customer_id", from, to, sql`id = ${account._id}`);
    }
  }
}

/** `due`: Σ the dues of their sales not voided + Σ what their opening dues still owe (the reconcile's truth). */
async function dueTruth(id: string, currency: string, tx: Tx): Promise<number> {
  const result = await tx.execute<{ sales: string | null; openings: string | null }>(sql`
    select
      (select coalesce(sum(due), 0) from ${schema.sales} where customer_id = ${id} and status is distinct from 'voided' and due > 0) as sales,
      (select coalesce(sum(due), 0) from ${schema.openingDues}
        where party_type = 'customer' and party_id = ${id} and status = 'posted' and due > 0) as openings`);
  const row = result.rows[0];
  return quantizeToCurrency(parseNumeric(row?.sales ?? 0) + parseNumeric(row?.openings ?? 0), currency);
}

/** The loyalty cache set to the sum of the loyalty rows, when it differs (`rebuildLoyaltyBalance`'s rule). */
async function rebuildLoyalty(id: string, tx: Tx): Promise<void> {
  const result = await tx.execute<{ truth: string | null; cache: string | null }>(sql`
    select
      (select coalesce(sum(points), 0) from ${schema.loyaltyTransactions} where customer_id = ${id}) as truth,
      (select balance_loyalty_points from ${customers} where id = ${id}) as cache`);
  const row = result.rows[0];
  if (!row || row.cache === null) throw new NotFoundError("Customer");
  const truth = parseNumeric(row.truth ?? 0);
  if (truth !== parseNumeric(row.cache)) await setCustomerBalanceCaches(id, { loyaltyPoints: truth }, { tx });
}

/** How far a campaign got with a recipient: of two rows for one person, the further one stays. */
const rankOf = (alias: "k" | "d") =>
  sql.raw(`case ${alias}.status when 'delivered' then 5 when 'sent' then 4 when 'queued' then 3 when 'failed' then 2 when 'pending' then 1 else 0 end`);

/**
 * Both customers in one campaign on one channel: `campaign_recipients` holds
 * one row per (campaign, customer, channel), so before the dropped
 * customer's rows move, each pair is left one row, the one the campaign got
 * further with (the kept customer's on a tie). The counts on the campaign
 * stay as they were sent.
 */
async function joinCampaignRecipients(from: string, to: string, tx: Tx): Promise<void> {
  const pair = sql`k.customer_id = ${to} and d.customer_id = ${from} and k.campaign_id = d.campaign_id and k.channel = d.channel`;
  await tx.execute(sql`delete from ${schema.campaignRecipients} k using ${schema.campaignRecipients} d where ${pair} and ${rankOf("d")} > ${rankOf("k")}`);
  await tx.execute(sql`delete from ${schema.campaignRecipients} d using ${schema.campaignRecipients} k where ${pair}`);
}

interface ConsentSide {
  phone: string | null;
  email: string | null;
  smsConsent: ConsentState;
  smsConsentAt: Date | null;
  emailConsent: ConsentState;
  emailConsentAt: Date | null;
}

async function consentSide(id: string, tx: Tx): Promise<ConsentSide> {
  const [row] = await tx
    .select({
      phone: customers.phone,
      email: customers.email,
      smsConsent: customers.smsConsent,
      smsConsentAt: customers.smsConsentAt,
      emailConsent: customers.emailConsent,
      emailConsentAt: customers.emailConsentAt,
    })
    .from(customers)
    .where(eq(customers._id, id))
    .limit(1);
  if (!row) throw new NotFoundError("Customer");
  return row;
}

/**
 * The dropped customer's marketing consent on the kept one (docs/CRM_PLAN.md
 * §4.2): the newer change wins, written through `setMarketingConsent` (both
 * histories have moved to the kept customer already). Consent belongs to a
 * number or an address, so:
 * - when the kept customer takes over the dropped one's number or address,
 *   the dropped customer's state for it comes with it;
 * - otherwise only a newer "no more offers" carries over (it is the same
 *   person), never a yes given for a number the kept customer does not hold,
 *   nor `invalid`, which is about that number.
 */
async function mergeConsent(keep: string, before: { keep: ConsentSide; drop: ConsentSide }, note: string, tx: Tx): Promise<void> {
  const after = await consentSide(keep, tx);
  for (const channel of ["sms", "email"] as const) {
    const address = channel === "sms" ? "phone" : "email";
    const state = `${channel}Consent` as const;
    const at = `${channel}ConsentAt` as const;
    const drop = before.drop;
    const dropAt = drop[at];
    if (!dropAt) continue;
    const keepAt = before.keep[at];
    if (drop[address] && after[address] === drop[address]) {
      // Dated no earlier than the kept customer's last change, which was about no number at all.
      const when = keepAt && keepAt.getTime() > dropAt.getTime() ? keepAt : dropAt;
      await setMarketingConsent(tx, { customerId: keep, channel, to: drop[state], source: "system", note, addressChanged: true, at: when });
    } else if (drop[state] === "unsubscribed" && after[state] === "subscribed" && (!keepAt || dropAt.getTime() > keepAt.getTime())) {
      await setMarketingConsent(tx, { customerId: keep, channel, to: "unsubscribed", source: "system", note, at: dropAt });
    }
  }
}

async function rebuildStoreCredit(id: string, businessCurrency: string, tx: Tx): Promise<void> {
  const currencies = (
    await tx.select({ currency: storeCreditAccounts.currency }).from(storeCreditAccounts).where(eq(storeCreditAccounts.customerId, id))
  ).map((account) => account.currency);
  if (currencies.length === 0) {
    await setCustomerBalanceCaches(id, { storeCredit: 0 }, { tx });
    return;
  }
  // The customer's cache holds one currency: the business's, refreshed last.
  currencies.sort((a, b) => Number(a === businessCurrency) - Number(b === businessCurrency));
  for (const currency of currencies) await refreshStoreCreditBalance(id, currency, { tx });
}

/**
 * Merge `dropId` into `keepId`: the kept customer keeps their own details and
 * terms (credit limit, payment terms, tax exemption), takes the dropped one's
 * where theirs are blank, and every record of the dropped customer; the
 * dropped customer is deleted. One transaction: all of it or none.
 */
export async function mergeCustomers(keepId: string, dropId: string, actor: MergeActor): Promise<CustomerMergeResult> {
  const refusal = mergeRefusal(keepId, dropId);
  if (refusal) throw new ValidationError({ dropId: [refusal] });
  const keep = idOf(keepId, "id");
  const drop = idOf(dropId, "dropId");
  const { currency } = await readPartyDefaults();

  const outcome = await withTransaction("customer.merge", async (tx) => {
    // Read in the merge's snapshot: a sale or a receipt that changes either of
    // them meanwhile fails this unit with a serialization failure, and it runs again.
    const keepDoc = await readCustomerRecord(keep, tx);
    const dropDoc = await readCustomerRecord(drop, tx);
    if (!keepDoc || !dropDoc) throw new NotFoundError("Customer");
    if (await openCreditHold(drop, tx)) throw new ConflictError(HOLD_MESSAGE, { code: "store_credit_hold" });
    const consentBefore = { keep: await consentSide(keep, tx), drop: await consentSide(drop, tx) };

    const plan = planMergedContact(contactSide(keepDoc), contactSide(dropDoc));
    // Phone and email are unique: off the dropped customer before the kept one takes them.
    if (plan.movesUniqueContact) {
      await tx.update(customers).set({ phone: null, email: null }).where(eq(customers._id, drop));
      await writeSearchKeys(tx, "customer", drop, { phone: [] });
    }
    const set: Partial<typeof customers.$inferInsert> = { ...plan.fill, tags: plan.tags };
    if (plan.address) set.address = plan.address;
    if (plan.groupId) set.groupId = plan.groupId;
    checkCustomerFields(set as Record<string, unknown>);
    await tx.update(customers).set(set).where(eq(customers._id, keep));
    if (plan.fill.phone) await writeSearchKeys(tx, "customer", keep, { phone: phoneSearchKeys(plan.fill.phone) });

    // Everything that names them is moved, so what named them before is what moved.
    const moved = await countRecords(drop, tx);
    await moveStoreCredit(drop, keep, tx);
    await joinCampaignRecipients(drop, keep, tx);
    for (const { table, column } of columnsNamingCustomers()) await repoint(tx, table, column, drop, keep);
    for (const table of PARTY_TABLES) await repoint(tx, table, "party_id", drop, keep, sql`party_type = 'customer'`);

    // Nothing may be left pointing at a customer about to be deleted.
    const left = await countRecords(drop, tx);
    const leftKinds = Object.keys(left);
    if (leftKinds.length > 0) throw new Error(`Customer merge left records behind: ${leftKinds.join(", ")}`);

    await addCustomerNote(keep, mergedNoteBody(dropDoc), actor, null, { tx });
    await mergeConsent(keep, consentBefore, mergedNoteBody(dropDoc), tx);

    await setCustomerBalanceCaches(keep, { due: await dueTruth(keep, currency, tx) }, { tx });
    await rebuildLoyalty(keep, tx);
    await refreshLifetimePoints(keep, { tx });
    await refreshLoyaltyLastActivity(keep, { tx });
    await rebuildStoreCredit(keep, currency, tx);
    // The dropped customer's rows go with them (ON DELETE CASCADE); the kept one's are rebuilt from the sales that moved.
    await recomputeCustomerStats(tx, keep);

    // Their search keys go with them (ON DELETE CASCADE).
    await tx.delete(customers).where(eq(customers._id, drop));
    return { dropDoc, moved };
  });

  const { dropDoc, moved } = outcome;
  const { _id, ...snapshot } = dropDoc;
  return {
    customer: (await getCustomer(keepId))!,
    dropped: { id: _id, ...snapshot },
    moved,
  };
}
