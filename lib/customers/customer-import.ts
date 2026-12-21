import "server-only";

import { and, eq, inArray, ne } from "drizzle-orm";
import { isUniqueViolation } from "@/lib/access/pg-helpers";
import { isValidId } from "@/lib/ids";
import { mergeTags, normalizePartyAddress } from "@/lib/parties/contact";
import { readPartyDefaults } from "@/lib/parties/party-settings";
import { writeSearchKeys, type SearchKeysUpdate } from "@/lib/parties/party-store";
import { checkCustomerFields } from "@/lib/parties/party-validation";
import { nameSearchKeys, phoneSearchKeys } from "@/lib/parties/search-keys";
import type { NoteAuthor } from "@/lib/parties/party-notes";
import { getDb } from "@/lib/pg/client";
import { customerNotes, customers } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { addCustomerNote } from "@/lib/customers/customers";
import { applySaveConsent, birthdayColumns, businessLanguages } from "@/lib/customers/customer-marketing";
import type { ConsentChannel } from "@/lib/marketing/marketing-values";
import { resolveGroupsByName } from "@/lib/customers/customer-groups";
import { sameNameKey } from "@/lib/customers/customer-duplicates";
import { existingSameNameKeys } from "@/lib/customers/customer-same-name";
import {
  checkCustomerHeaders,
  normalizeCustomerRow,
  readCustomerCells,
  type ImportMessage,
  type NormalizedCustomerRow,
} from "@/lib/customers/customer-import-format";

/**
 * The customer import, a few hundred rows at a time (main-app's
 * customer-import, on one Customer collection).
 *
 * The browser reads the file and sends its rows in order — first all of them
 * with `dryRun` for the preview, then the same rows for real — and every row
 * is read again here from its raw cells: the browser's reading is only ever a
 * preview of this one. A preview writes nothing at all.
 *
 * A customer is found by email, then by phone, so a file imported twice
 * matches its own customers the second time: they are skipped, or updated
 * when "Update existing customers" is on, and nothing is created twice.
 * Inside one file the last row for a customer wins.
 *
 * An update never clears anything (blank = keep), only ever adds tags, and
 * adds a row's note as a signed note unless the customer already has that
 * very note. Balances never come from a file.
 *
 * Marketing consent comes from a file only with `consentAgreed` (P4), through
 * `setMarketingConsent` with source `import`, in the row's own transaction:
 * yes subscribes, no leaves the customer as they are, and someone who asked
 * for no more offers is not subscribed again by a file.
 */

export interface CustomerImportOptions {
  updateExisting: boolean;
  /** Given to every customer the run creates or updates. */
  tag: string;
  /** P4: whoever imports ticked that these customers really agreed; without it the consent columns are left out. */
  consentAgreed?: boolean;
}

export interface CustomerImportRowInput {
  /** The row number a spreadsheet shows; the header is row 1. */
  row: number;
  cells: string[];
}

export type CustomerImportRowStatus = "create" | "update" | "skip" | "error";

export interface CustomerImportRowResult {
  row: number;
  status: CustomerImportRowStatus;
  key?: string;
  reason?: ImportMessage;
  warnings?: ImportMessage[];
}

export interface CustomerImportCounts {
  create: number;
  update: number;
  skip: number;
  error: number;
}

export interface CustomerImportChunkResult {
  counts: CustomerImportCounts;
  /** Rows worth a look: refused, skipped for a reason other than existing, or imported with something left out. */
  problems: CustomerImportRowResult[];
}

export class CustomerImportFileError extends Error {
  constructor(public readonly reason: ImportMessage) {
    super(reason.code);
  }
}

/** What a row is matched against: the customer's id, contact and tags. */
type Doc = { _id: string; name: string; phone: string | null; email: string | null; tags: string[] };

const WRITE_CONCURRENCY = 8;
const EXISTS: ImportMessage = { code: "exists" };

async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

type Plan =
  | { kind: "error"; reason: ImportMessage }
  | { kind: "skip"; reason: ImportMessage }
  | { kind: "create"; value: NormalizedCustomerRow }
  | { kind: "update"; value: NormalizedCustomerRow; customer: Doc };

function planRow(
  value: NormalizedCustomerRow,
  byEmail: Map<string, Doc>,
  byPhone: Map<string, Doc>,
  options: CustomerImportOptions,
): Plan {
  const emailMatch = value.email ? byEmail.get(value.email) : undefined;
  const phoneMatch = value.phone ? byPhone.get(value.phone) : undefined;
  if (emailMatch && phoneMatch && emailMatch._id !== phoneMatch._id) {
    return { kind: "error", reason: { code: "email_phone_two_customers" } };
  }
  const customer = emailMatch ?? phoneMatch;
  if (!customer) return { kind: "create", value };
  if (!options.updateExisting) return { kind: "skip", reason: EXISTS };
  return { kind: "update", value, customer };
}

type CustomerValues = Partial<typeof customers.$inferInsert>;

/** The columns a row writes, and the search keys that follow its name and phone. */
function writableFields(
  value: NormalizedCustomerRow,
  groupIds: Map<string, string | null>,
  warnings: ImportMessage[],
): { set: CustomerValues; keys: SearchKeysUpdate } {
  const set: CustomerValues = {};
  const keys: SearchKeysUpdate = {};
  if (value.name) {
    set.name = value.name;
    keys.name = nameSearchKeys(value.name);
  }
  if (value.phone) {
    set.phone = value.phone;
    keys.phone = phoneSearchKeys(value.phone);
  }
  if (value.email) set.email = value.email;
  if (value.company) set.company = value.company;
  if (value.taxId) set.taxId = value.taxId;
  if (value.group) {
    const id = groupIds.get(value.group.toLocaleLowerCase("en"));
    if (id) set.groupId = id;
  }
  if (value.taxExempt !== null) set.taxExempt = value.taxExempt;
  if (value.creditLimit !== null) set.creditLimit = value.creditLimit;
  if (value.address) {
    try {
      const address = normalizePartyAddress(value.address);
      if (address) set.address = address;
    } catch {
      warnings.push({ code: "address_unsafe" });
    }
  }
  if (value.birthday) Object.assign(set, birthdayColumns(value.birthday));
  if (value.language) set.language = value.language;
  return { set, keys };
}

/**
 * A row's consent, in its transaction (P4). Someone the rules will not
 * subscribe again (they asked for no more offers) is kept as they are, and
 * the row says so.
 */
async function writeRowConsent(
  tx: Tx,
  customerId: string,
  value: NormalizedCustomerRow,
  author: NoteAuthor,
  warnings: ImportMessage[],
): Promise<void> {
  if (!value.smsConsent && !value.emailConsent) return;
  const refused: ConsentChannel[] = [];
  await applySaveConsent(tx, {
    customerId,
    wanted: {
      ...(value.smsConsent ? { sms: "subscribed" as const } : {}),
      ...(value.emailConsent ? { email: "subscribed" as const } : {}),
    },
    source: "import",
    actor: author,
    lenient: true,
    onRefused: (channel) => refused.push(channel),
  });
  for (const channel of refused) warnings.push({ code: "consent_kept", params: { channel } });
}

async function applyPlan(
  plan: Plan,
  context: {
    options: CustomerImportOptions;
    groupIds: Map<string, string | null>;
    author: NoteAuthor;
    dryRun: boolean;
    createdLocationId: string | null;
    /** Folded names some customer already has (`existingSameNameKeys`). */
    sameNames: Set<string>;
  },
): Promise<{ status: CustomerImportRowStatus; reason?: ImportMessage; warnings: ImportMessage[] }> {
  if (plan.kind === "error") return { status: "error", reason: plan.reason, warnings: [] };
  if (plan.kind === "skip") return { status: "skip", reason: plan.reason, warnings: [] };
  const warnings: ImportMessage[] = [];
  const value = plan.value;
  if (value.group && !context.groupIds.get(value.group.toLocaleLowerCase("en"))) {
    warnings.push({ code: "group_new", params: { group: value.group } });
  }
  // Gap A: a new customer named like one the business has, matched by neither
  // phone nor email. A warning only: the file's row is still made.
  if (plan.kind === "create" && value.name && context.sameNames.has(sameNameKey(value.name))) {
    warnings.push({ code: "same_name", params: { name: value.name } });
  }
  if (context.dryRun) return { status: plan.kind, warnings };

  const { set, keys } = writableFields(value, context.groupIds, warnings);
  const db = getDb();
  if (plan.kind === "create") {
    const name = value.name || value.email?.split("@")[0] || value.phone || "";
    let id: string;
    try {
      const fields: CustomerValues & { name: string } = {
        ...set,
        name,
        tags: mergeTags([], [...value.tags, context.options.tag]),
        source: "import",
        createdBy: isValidId(context.author.id) ? context.author.id.toLowerCase() : null,
        createdLocationId: context.createdLocationId ? context.createdLocationId.toLowerCase() : null,
      };
      checkCustomerFields(fields as Record<string, unknown>, { requireAll: true });
      // The customer, their search keys and their consent: all or none.
      id = await withTransaction("customer.import", async (tx) => {
        const now = new Date();
        const [row] = await tx.insert(customers).values({ ...fields, createdAt: now, updatedAt: now }).returning({ _id: customers._id });
        await writeSearchKeys(tx, "customer", row!._id, { name: nameSearchKeys(name), phone: phoneSearchKeys(fields.phone ?? undefined) });
        await writeRowConsent(tx, row!._id, value, context.author, warnings);
        return row!._id;
      });
    } catch (error) {
      // Made by someone else between the lookup and now.
      if (isUniqueViolation(error)) return { status: "skip", reason: EXISTS, warnings: [] };
      throw error;
    }
    if (value.note) await addCustomerNote(id, value.note, context.author);
    return { status: "create", warnings };
  }

  const customer = plan.customer;
  const heldByAnother = async (column: typeof customers.email | typeof customers.phone, contact: string) =>
    (await db.select({ _id: customers._id }).from(customers).where(and(eq(column, contact), ne(customers._id, customer._id))).limit(1))
      .length > 0;
  // A field this row would take from another customer stays as it is.
  if (set.email && set.email !== customer.email && (await heldByAnother(customers.email, set.email))) {
    delete set.email;
    warnings.push({ code: "email_taken" });
  }
  if (set.phone && set.phone !== customer.phone && (await heldByAnother(customers.phone, set.phone))) {
    delete set.phone;
    delete keys.phone;
    warnings.push({ code: "phone_taken" });
  }
  set.tags = mergeTags(customer.tags, [...value.tags, context.options.tag]);
  checkCustomerFields(set as Record<string, unknown>);
  await withTransaction("customer.import", async (tx) => {
    await tx.update(customers).set(set).where(eq(customers._id, customer._id));
    await writeSearchKeys(tx, "customer", customer._id, keys);
    // After the phone and email, and only for the row's own: a number this row
    // could not take from another customer is not the one it agreed on.
    const consentFor = {
      ...value,
      smsConsent: value.phone && (set.phone ?? customer.phone) === value.phone ? value.smsConsent : undefined,
      emailConsent: value.email && (set.email ?? customer.email) === value.email ? value.emailConsent : undefined,
    };
    await writeRowConsent(tx, customer._id, consentFor, context.author, warnings);
  });
  if (value.note) {
    const [same] = await db
      .select({ _id: customerNotes._id })
      .from(customerNotes)
      .where(and(eq(customerNotes.customerId, customer._id), eq(customerNotes.body, value.note)))
      .limit(1);
    if (!same) await addCustomerNote(customer._id, value.note, context.author);
  }
  return { status: "update", warnings };
}

/**
 * Read, match and — unless `dryRun` — write one request's rows. Every row
 * gets an answer; a row that fails on the way in fails alone.
 */
export async function importCustomerRows(params: {
  headers: string[];
  rows: CustomerImportRowInput[];
  options: CustomerImportOptions;
  dryRun: boolean;
  author: NoteAuthor;
  canSetCredit: boolean;
  /** The branch the run's new customers are recorded at (`resolveCreatedLocation`). */
  createdLocationId?: string | null;
}): Promise<CustomerImportRowResult[]> {
  const header = checkCustomerHeaders(params.headers, { consent: params.options.consentAgreed === true });
  if (!header.ok) throw new CustomerImportFileError(header.error);
  const [{ defaultCountry }, { languages }] = await Promise.all([readPartyDefaults(), businessLanguages()]);
  const context = { defaultCountry, canSetCredit: params.canSetCredit, languages };

  const read = params.rows.map(({ row, cells }) => {
    const reading = normalizeCustomerRow(readCustomerCells(header.map, cells), context);
    const key = reading.ok ? (reading.value.email ?? reading.value.phone) : undefined;
    return { row, key, reading };
  });

  // The last row for a customer wins; the browser holds the earlier ones back,
  // and this catches any that still arrive together.
  const lastRowByKey = new Map<string, number>();
  for (const entry of read) if (entry.key) lastRowByKey.set(entry.key, entry.row);

  const values = read.flatMap((entry) =>
    entry.reading.ok && lastRowByKey.get(entry.key as string) === entry.row ? [entry.reading.value] : [],
  );
  const emails = values.flatMap((value) => (value.email ? [value.email] : []));
  const phones = values.flatMap((value) => (value.phone ? [value.phone] : []));
  const fields = { _id: customers._id, name: customers.name, phone: customers.phone, email: customers.email, tags: customers.tags };
  const [emailRows, phoneRows] = await Promise.all([
    emails.length ? getDb().select(fields).from(customers).where(inArray(customers.email, emails)) : ([] as Doc[]),
    phones.length ? getDb().select(fields).from(customers).where(inArray(customers.phone, phones)) : ([] as Doc[]),
  ]);
  const byEmail = new Map(emailRows.map((row) => [row.email!, row]));
  const byPhone = new Map(phoneRows.map((row) => [row.phone!, row]));
  const [groupIds, sameNames] = await Promise.all([
    resolveGroupsByName(
      values.flatMap((value) => (value.group ? [value.group] : [])),
      { create: !params.dryRun },
    ),
    existingSameNameKeys(
      values.flatMap((value) => (value.name && !byEmail.has(value.email ?? "") && !byPhone.has(value.phone ?? "") ? [value.name] : [])),
    ),
  ]);

  return mapWithConcurrency(read, WRITE_CONCURRENCY, async (entry): Promise<CustomerImportRowResult> => {
    const { row, key, reading } = entry;
    if (!reading.ok) return { row, status: "error", reason: reading.error };
    const winner = lastRowByKey.get(key as string);
    if (winner !== row) {
      return { row, key, status: "skip", reason: { code: "duplicate_in_file", params: { row: winner as number } } };
    }
    const plan = planRow(reading.value, byEmail, byPhone, params.options);
    try {
      const outcome = await applyPlan(plan, {
        options: params.options,
        groupIds,
        author: params.author,
        dryRun: params.dryRun,
        createdLocationId: params.createdLocationId ?? null,
        sameNames,
      });
      const warnings = [...reading.warnings, ...outcome.warnings];
      return {
        row,
        key,
        status: outcome.status,
        ...(outcome.reason ? { reason: outcome.reason } : {}),
        ...(warnings.length > 0 && (outcome.status === "create" || outcome.status === "update") ? { warnings } : {}),
      };
    } catch (error) {
      console.error(`Customer import: row ${row} failed:`, error);
      return { row, key, status: "error", reason: { code: "write_failed" } };
    }
  });
}

export function summarizeRows(results: CustomerImportRowResult[]): CustomerImportChunkResult {
  const counts: CustomerImportCounts = { create: 0, update: 0, skip: 0, error: 0 };
  const problems: CustomerImportRowResult[] = [];
  for (const result of results) {
    counts[result.status]++;
    const quietSkip = result.status === "skip" && result.reason?.code === EXISTS.code;
    if (result.status === "error" || (result.status === "skip" && !quietSkip) || result.warnings?.length) {
      problems.push(result);
    }
  }
  return { counts, problems };
}
