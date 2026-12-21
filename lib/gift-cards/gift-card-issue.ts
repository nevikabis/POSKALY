import { parseCsv } from "@/lib/catalog/csv";
import { addDays, isDay } from "@/lib/dates/business-time";
import { normalizeGiftCardCode } from "@/lib/gift-cards/gift-card-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import { normalizeEmail } from "@/lib/parties/contact";
import { normalizePhoneNumber } from "@/lib/sms/phone";

/**
 * Gift cards with no sale behind them (gift card audit R6, G4), the rules
 * with no database in sight. Client-safe: the issue dialog and the import
 * page check with the same functions the server checks with.
 *
 * - **Issued** from the back office (`gift_cards.issue`): a card given away
 *   for a promotion, as compensation, or for another reason — nothing paid,
 *   so its value is an expense.
 * - **Imported** (`gift_cards.import`): cards the business already owed
 *   before it used posify, from a CSV — their value is an opening balance.
 *
 * Both are issued cards (an `issue` row, `source` on the card and the row)
 * and behave as any card after. An imported code is a bearer secret like any
 * other: a problem names its row, never the code.
 */

export const GIFT_CARD_SOURCES = ["sale", "backoffice", "import"] as const;
export type GiftCardSource = (typeof GIFT_CARD_SOURCES)[number];

export const GIFT_CARD_ISSUE_PURPOSES = ["promotion", "compensation", "other"] as const;
export type GiftCardIssuePurpose = (typeof GIFT_CARD_ISSUE_PURPOSES)[number];

/** A card's (and an issue's) note, as the model keeps it. */
export const GIFT_CARD_NOTE_MAX = 500;

export const GIFT_CARD_IMPORT_LIMITS = {
  /** Rows in one file. */
  rows: 5000,
  /** Rows the page sends in one request: one transaction and one journal each. */
  batch: 100,
  /** An imported code's length once normalised (a lookup reads 8 at least; the model keeps 40). */
  code: { min: 8, max: 40 },
} as const;

/** A batch's id: the import's run and the batch's place in it, chosen by the page. No ":" (the row keys split on it). */
export const GIFT_CARD_IMPORT_BATCH_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;

/** The CSV's columns: header names in any case, spaces, dashes and underscores ignored. */
const COLUMN_ALIASES: Record<string, "code" | "balance" | "expiresAt" | "customer" | "phone" | "email" | "note"> = {
  code: "code",
  cardcode: "code",
  giftcardcode: "code",
  cardnumber: "code",
  balance: "balance",
  amount: "balance",
  value: "balance",
  remaining: "balance",
  remainingbalance: "balance",
  expiresat: "expiresAt",
  expires: "expiresAt",
  expireson: "expiresAt",
  expiry: "expiresAt",
  expirydate: "expiresAt",
  validuntil: "expiresAt",
  customer: "customer",
  customerphoneoremail: "customer",
  customerphone: "phone",
  phone: "phone",
  customeremail: "email",
  email: "email",
  note: "note",
  notes: "note",
};

export const GIFT_CARD_IMPORT_COLUMNS = ["code", "balance", "expires_at", "customer", "note"] as const;

/** One row of the file as typed (trimmed), with the row number the spreadsheet shows. */
export interface GiftCardImportRow {
  row: number;
  code: string;
  balance: string;
  expiresAt: string;
  /** A phone number or an email address, or empty. */
  customer: string;
  note: string;
}

export type GiftCardImportFileProblem = "empty" | "no_balance_column" | "too_many_rows";

/** Reads the file into rows (`parseCsv`, as the product import). Nothing is checked but the file's shape. */
export function readGiftCardImportFile(text: string): { rows: GiftCardImportRow[]; problem: GiftCardImportFileProblem | null } {
  const { headers, records } = parseCsv(text);
  const columns = new Map<string, string>();
  for (const header of headers) {
    const field = COLUMN_ALIASES[header.toLowerCase().replace(/[\s_\-./]/g, "")];
    if (field && !columns.has(field)) columns.set(field, header);
  }
  if (records.length === 0) return { rows: [], problem: "empty" };
  if (!columns.has("balance")) return { rows: [], problem: "no_balance_column" };
  if (records.length > GIFT_CARD_IMPORT_LIMITS.rows) return { rows: [], problem: "too_many_rows" };
  const cell = (values: Record<string, string>, field: string) => {
    const header = columns.get(field);
    return header ? (values[header] ?? "").trim() : "";
  };
  return {
    rows: records.map(({ row, values }) => ({
      row,
      code: cell(values, "code"),
      balance: cell(values, "balance"),
      expiresAt: cell(values, "expiresAt"),
      customer: cell(values, "customer") || cell(values, "phone") || cell(values, "email"),
      note: cell(values, "note"),
    })),
    problem: null,
  };
}

export const GIFT_CARD_IMPORT_PROBLEMS = [
  "code_short",
  "code_long",
  "code_repeated",
  "code_taken",
  "balance_missing",
  "balance_invalid",
  "balance_high",
  "expiry_invalid",
  "expiry_past",
  "customer_invalid",
  "customer_unknown",
  "note_long",
] as const;
export type GiftCardImportProblem = (typeof GIFT_CARD_IMPORT_PROBLEMS)[number];

/** The English words for a problem; the page shows `giftCards.import.problems.<problem>` in the user's language. */
export const GIFT_CARD_IMPORT_PROBLEM_TEXT: Record<GiftCardImportProblem, string> = {
  code_short: `The code is shorter than ${GIFT_CARD_IMPORT_LIMITS.code.min} letters and digits`,
  code_long: `The code is longer than ${GIFT_CARD_IMPORT_LIMITS.code.max} letters and digits`,
  code_repeated: "Another row of the file has the same code",
  code_taken: "A gift card with this code already exists",
  balance_missing: "Enter the balance",
  balance_invalid: "The balance is not an amount above zero in the currency",
  balance_high: "The balance is more than a gift card may hold (Settings → Gift cards)",
  expiry_invalid: "The expiry is not a date (YYYY-MM-DD)",
  expiry_past: "The expiry date has passed",
  customer_invalid: "The customer is not a phone number or an email address",
  customer_unknown: "No customer has this phone number or email address",
  note_long: `The note is longer than ${GIFT_CARD_NOTE_MAX} characters`,
};

/** A row as it will be written, once it has no problem. */
export interface CheckedGiftCardImportRow {
  row: number;
  /** Normalised; empty: a new code is made. */
  code: string;
  balance: number;
  /** A business day (the card lapses at its end), or null: never. */
  expiresOn: string | null;
  customer: { kind: "phone" | "email"; value: string } | null;
  note: string;
  problems: GiftCardImportProblem[];
}

/** "1234.5", "1,234.50", or "12,50" from a spreadsheet whose decimal mark is a comma. */
export function readImportAmount(text: string): number {
  const value = text.replace(/\s/g, "");
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value);
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(value)) return Number(value.replace(/,/g, ""));
  if (/^\d+,\d+$/.test(value)) return Number(value.replace(",", "."));
  return Number.NaN;
}

/** "2027-03-31", or an ISO date and time (its day is taken). Null when it is not a day. */
export function readImportDay(text: string): string | null {
  const day = /^\d{4}-\d{2}-\d{2}T/.test(text) ? text.slice(0, 10) : text;
  return isDay(day) ? day : null;
}

/**
 * Checks every row on its own and against the others (a code twice in the
 * file is refused on every row that has it). What only the database knows —
 * a code already on a card, a customer who does not exist — the server adds
 * (`code_taken`, `customer_unknown`).
 *
 * `today` is the business day the import runs on: a card may lapse at the
 * end of today, not before.
 */
export function checkGiftCardImportRows(
  rows: readonly GiftCardImportRow[],
  context: { currency: string; maxValue: number; today: string; defaultCountry?: string | null },
): CheckedGiftCardImportRow[] {
  const checked = rows.map((input): CheckedGiftCardImportRow => {
    const problems: GiftCardImportProblem[] = [];
    // The whole code, before the model's 40-character cap would cut it.
    const code = String(input.code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (code && code.length < GIFT_CARD_IMPORT_LIMITS.code.min) problems.push("code_short");
    if (code.length > GIFT_CARD_IMPORT_LIMITS.code.max) problems.push("code_long");

    let balance = 0;
    if (!input.balance) problems.push("balance_missing");
    else {
      const amount = readImportAmount(input.balance);
      balance = Number.isFinite(amount) ? quantizeToCurrency(amount, context.currency) : Number.NaN;
      if (!Number.isFinite(amount) || !(balance > 0) || Math.abs(balance - amount) > 1e-9) problems.push("balance_invalid");
      else if (balance > context.maxValue) problems.push("balance_high");
    }

    let expiresOn: string | null = null;
    if (input.expiresAt) {
      expiresOn = readImportDay(input.expiresAt);
      if (!expiresOn) problems.push("expiry_invalid");
      else if (expiresOn < context.today) problems.push("expiry_past");
    }

    let customer: CheckedGiftCardImportRow["customer"] = null;
    if (input.customer) {
      if (input.customer.includes("@")) {
        const email = normalizeEmail(input.customer);
        if (email) customer = { kind: "email", value: email };
      } else {
        const phone = normalizePhoneNumber(input.customer, { defaultCountry: context.defaultCountry ?? undefined });
        if (phone) customer = { kind: "phone", value: phone };
      }
      if (!customer) problems.push("customer_invalid");
    }

    const note = String(input.note ?? "").trim();
    if (note.length > GIFT_CARD_NOTE_MAX) problems.push("note_long");

    return { row: input.row, code: normalizeGiftCardCode(code), balance, expiresOn, customer, note, problems };
  });
  const seen = new Map<string, number>();
  for (const row of checked) if (row.code) seen.set(row.code, (seen.get(row.code) ?? 0) + 1);
  for (const row of checked) if (row.code && (seen.get(row.code) ?? 0) > 1) row.problems.push("code_repeated");
  return checked;
}

/** The rows split into the batches the page sends, in file order. */
export function giftCardImportBatches<T>(rows: readonly T[], size: number = GIFT_CARD_IMPORT_LIMITS.batch): T[][] {
  const batches: T[][] = [];
  for (let start = 0; start < rows.length; start += size) batches.push(rows.slice(start, start + size));
  return batches;
}

/** The last day an expiry may fall on for a card issued today, as the settings' longest default. */
export function latestGiftCardExpiryDay(today: string): string {
  return addDays(today, 3650);
}
