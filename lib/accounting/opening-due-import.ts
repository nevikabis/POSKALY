import "server-only";

import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation } from "@/lib/access/scope";
import { getDb } from "@/lib/pg/client";
import { customers, locations, openingDues, suppliers } from "@/lib/pg/schema";
import { businessDay, isDay } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { createOpeningDue, type OpeningDueActor } from "@/lib/accounting/opening-dues";
import {
  checkOpeningDueHeaders,
  normalizeOpeningDueRow,
  readOpeningDueCells,
  type ImportMessage,
  type OpeningDueImportParty,
  type OpeningDueRowValue,
} from "@/lib/accounting/opening-due-import-format";
import { normalizeEmail } from "@/lib/parties/contact";
import { readPartyDefaults } from "@/lib/parties/party-settings";
import { normalizePhoneNumber } from "@/lib/sms/phone";

/**
 * Opening dues from a file (owner, 2026-10-13): the dialog sends the file a
 * chunk at a time, first as a dry run that writes nothing (the preview), then
 * for real. Each row is judged on its own — the party found by email, phone
 * (a supplier's code first) or a name only one party has; the branch by its
 * code or name, among the person's branches; the day not in the future — and
 * a row with an error is never written. A row that is written is an opening
 * due like one entered by hand (`createOpeningDue`: its journal, the party's
 * balance cache, its audit row), keyed by the run and the row, so sending a
 * chunk again writes nothing twice.
 */

export interface OpeningDueImportOptions {
  /** The day a row without one stood on. */
  day: string;
  /** The branch a row without one belongs to. */
  locationId: string;
}

export interface OpeningDueImportProblem {
  row: number;
  status: "create" | "error";
  /** Who the row was matched to, or what it named. */
  key?: string;
  reason?: ImportMessage;
  warnings?: ImportMessage[];
}

export interface OpeningDueImportResult {
  counts: { create: number; error: number };
  amount: number;
  problems: OpeningDueImportProblem[];
}

interface PartyDoc {
  _id: string;
  name: string;
  code?: string | null;
  phone?: string | null;
  email?: string | null;
}

/** Every party a chunk may name, looked up once: by email, phone, code and exact name. */
async function partiesFor(party: OpeningDueImportParty, values: readonly OpeningDueRowValue[], defaultCountry: string | undefined) {
  const emails = [...new Set(values.flatMap((value) => (value.email ? [normalizeEmail(value.email)] : [])).filter((email): email is string => Boolean(email)))];
  const phones = [
    ...new Set(values.flatMap((value) => (value.phone ? [normalizePhoneNumber(value.phone, { defaultCountry })] : [])).filter((phone): phone is string => Boolean(phone))),
  ];
  const codes = party === "supplier" ? [...new Set(values.flatMap((value) => (value.code ? [value.code] : [])))] : [];
  const names = [...new Set(values.flatMap((value) => (value.name ? [value.name.trim()] : [])))];
  const table = party === "customer" ? customers : suppliers;
  const keys: SQL[] = [
    ...(emails.length ? [inArray(table.email, emails)] : []),
    ...(phones.length ? [inArray(table.phone, phones)] : []),
    ...(codes.length ? [inArray(suppliers.code, codes)] : []),
    // A name matched whole, case aside (MongoDB's `^name$` with "i").
    ...(names.length ? [inArray(sql`lower(${table.name})`, names.map((name) => name.toLowerCase()))] : []),
  ];
  const docs: PartyDoc[] = !keys.length
    ? []
    : party === "customer"
      ? await getDb().select({ _id: customers._id, name: customers.name, phone: customers.phone, email: customers.email }).from(customers).where(or(...keys))
      : await getDb()
          .select({ _id: suppliers._id, name: suppliers.name, code: suppliers.code, phone: suppliers.phone, email: suppliers.email })
          .from(suppliers)
          .where(or(...keys));
  // A supplier's phone and email are not unique (a customer's are): keep every party a key names.
  const byEmail = new Map<string, PartyDoc[]>();
  const byPhone = new Map<string, PartyDoc[]>();
  const byCode = new Map<string, PartyDoc>();
  const byName = new Map<string, PartyDoc[]>();
  for (const doc of docs) {
    if (doc.email) byEmail.set(doc.email.toLowerCase(), [...(byEmail.get(doc.email.toLowerCase()) ?? []), doc]);
    if (doc.phone) byPhone.set(doc.phone, [...(byPhone.get(doc.phone) ?? []), doc]);
    if (doc.code) byCode.set(doc.code.toUpperCase(), doc);
    const name = doc.name.trim().toLowerCase();
    byName.set(name, [...(byName.get(name) ?? []), doc]);
  }
  return { byEmail, byPhone, byCode, byName };
}

type Lookup = Awaited<ReturnType<typeof partiesFor>>;

/** The party a row names, or why not. Keys naming two different parties (or one key two) is an error, not a choice. */
function findParty(value: OpeningDueRowValue, lookup: Lookup, defaultCountry: string | undefined): { party: PartyDoc } | { error: ImportMessage } {
  const found: PartyDoc[] = [];
  const email = value.email ? normalizeEmail(value.email) : null;
  if (value.email && !email) return { error: { code: "email_invalid", params: { email: value.email } } };
  const phone = value.phone ? normalizePhoneNumber(value.phone, { defaultCountry }) : undefined;
  if (value.phone && !phone && !email && !value.code) return { error: { code: "phone_invalid", params: { phone: value.phone } } };
  if (value.code) {
    const byCode = lookup.byCode.get(value.code);
    if (!byCode) return { error: { code: "code_unknown", params: { code: value.code } } };
    found.push(byCode);
  }
  if (email) {
    found.push(...(lookup.byEmail.get(email) ?? []));
  }
  if (phone) {
    found.push(...(lookup.byPhone.get(phone) ?? []));
  }
  const distinct = [...new Map(found.map((doc) => [String(doc._id), doc])).values()];
  if (distinct.length > 1) return { error: { code: "keys_two_parties" } };
  if (distinct.length === 1) return { party: distinct[0]! };
  if (email || phone) return { error: { code: "party_not_found", params: { key: value.email ?? value.phone ?? "" } } };
  const named = value.name ? (lookup.byName.get(value.name.trim().toLowerCase()) ?? []) : [];
  if (named.length > 1) return { error: { code: "name_ambiguous", params: { name: value.name ?? "", count: named.length } } };
  if (named.length === 1) return { party: named[0]! };
  return { error: { code: "party_not_found", params: { key: value.name ?? "" } } };
}

export async function importOpeningDueRows(
  params: {
    partyType: OpeningDueImportParty;
    headers: readonly string[];
    rows: ReadonlyArray<{ row: number; cells: readonly string[] }>;
    options: OpeningDueImportOptions;
    /** One per run of the dialog: a row's opening due is keyed by it and the row. */
    importKey: string;
    dryRun: boolean;
  },
  actor: OpeningDueActor,
): Promise<OpeningDueImportResult> {
  if (!hasPermission(actor.permissions, "accounting.journal")) throw new AuthorizationError("You cannot enter opening dues");
  const checked = checkOpeningDueHeaders(params.headers, params.partyType);
  if (!checked.ok) throw new ValidationError({ headers: [checked.error.code] });
  const [ctx, { defaultCountry }, branches] = await Promise.all([
    accountingContext(),
    readPartyDefaults(),
    getDb().select({ _id: locations._id, name: locations.name, code: locations.code, isActive: locations.isActive }).from(locations),
  ]);
  const today = businessDay(new Date(), ctx.timezone);
  if (!isDay(params.options.day) || params.options.day > today) throw new ValidationError({ day: ["Choose a day, today or before"] });
  const country = defaultCountry ?? undefined;

  // The branch a row names: its code, else its name; one the person works at and is switched on.
  const branchOf = (named: string | undefined): { id: string } | { error: ImportMessage } => {
    const wanted = named?.trim().toLowerCase();
    const branch = wanted
      ? branches.find((row) => row.code?.toLowerCase() === wanted) ?? branches.find((row) => row.name.trim().toLowerCase() === wanted)
      : branches.find((row) => String(row._id) === params.options.locationId);
    if (!branch) return { error: { code: "branch_unknown", params: { branch: named ?? "" } } };
    if (branch.isActive === false) return { error: { code: "branch_off", params: { branch: branch.name } } };
    if (!canAccessLocation(actor.scope, String(branch._id))) return { error: { code: "branch_not_yours", params: { branch: branch.name } } };
    return { id: String(branch._id) };
  };

  const read = params.rows.map((entry) => ({ row: entry.row, reading: normalizeOpeningDueRow(readOpeningDueCells(checked.map, entry.cells), params.partyType) }));
  const lookup = await partiesFor(
    params.partyType,
    read.flatMap((entry) => (entry.reading.ok ? [entry.reading.value] : [])),
    country,
  );
  const matched = read.flatMap((entry) => {
    if (!entry.reading.ok) return [];
    const found = findParty(entry.reading.value, lookup, country);
    return "party" in found ? [found.party._id] : [];
  });
  // Already carried over: worth a warning (a second one adds to it), not a refusal.
  const existing = matched.length
    ? await getDb()
        .select({ partyId: openingDues.partyId, number: openingDues.number, requestKey: openingDues.requestKey })
        .from(openingDues)
        .where(and(eq(openingDues.partyType, params.partyType), inArray(openingDues.partyId, [...new Set(matched)]), eq(openingDues.status, "posted")))
    : [];
  const runPrefix = `${actor.userId}:opening-due-import:${params.importKey}:`;

  const problems: OpeningDueImportProblem[] = [];
  let created = 0;
  let errors = 0;
  let amount = 0;
  for (const entry of read) {
    if (!entry.reading.ok) {
      errors += 1;
      problems.push({ row: entry.row, status: "error", reason: entry.reading.error });
      continue;
    }
    const value = entry.reading.value;
    const found = findParty(value, lookup, country);
    if ("error" in found) {
      errors += 1;
      problems.push({ row: entry.row, status: "error", key: value.name ?? value.code ?? value.email ?? value.phone, reason: found.error });
      continue;
    }
    const branch = branchOf(value.branch);
    if ("error" in branch) {
      errors += 1;
      problems.push({ row: entry.row, status: "error", key: found.party.name, reason: branch.error });
      continue;
    }
    const day = value.day ?? params.options.day;
    if (day > today) {
      errors += 1;
      problems.push({ row: entry.row, status: "error", key: found.party.name, reason: { code: "day_future", params: { day } } });
      continue;
    }
    if (value.dueDay && value.dueDay < day) {
      errors += 1;
      problems.push({ row: entry.row, status: "error", key: found.party.name, reason: { code: "due_before_day", params: { day, dueDay: value.dueDay } } });
      continue;
    }
    const requestKey = `${runPrefix}${entry.row}`.slice(0, 200);
    const warnings = [...entry.reading.warnings];
    const before = existing.filter((row) => String(row.partyId) === String(found.party._id) && row.requestKey !== requestKey);
    if (before.length) warnings.push({ code: "already_has_opening", params: { numbers: before.map((row) => row.number).join(", ") } });
    if (!params.dryRun) {
      try {
        await createOpeningDue(
          {
            partyType: params.partyType,
            partyId: String(found.party._id),
            locationId: branch.id,
            day,
            dueDay: value.dueDay ?? null,
            amount: value.amount,
            reference: value.reference ?? null,
            note: value.note ?? null,
            requestKey,
          },
          actor,
        );
      } catch (error) {
        // One row the service refused (a branch switched off meanwhile, say): the rest still go in. A closed
        // period refuses nothing here: the journal moves into the open month, as every document's does.
        errors += 1;
        problems.push({ row: entry.row, status: "error", key: found.party.name, reason: { code: "write_failed", params: { message: (error as Error).message.slice(0, 200) } } });
        continue;
      }
    }
    created += 1;
    amount = quantizeToCurrency(amount + value.amount, ctx.currency);
    if (warnings.length) problems.push({ row: entry.row, status: "create", key: found.party.name, warnings });
  }
  return { counts: { create: created, error: errors }, amount, problems };
}
