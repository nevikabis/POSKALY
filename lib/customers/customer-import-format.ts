import { normalizePhoneNumber } from "@/lib/sms/phone";
import { countryCodeFor } from "@/lib/parties/countries";
import { MAX_TAG_LENGTH, MAX_TAGS, NOTE_BODY_MAX, normalizeEmail } from "@/lib/parties/contact";
import { hasUnsafeAddressText } from "@/lib/customers/address-text";
import { birthdayText, readBirthdayText, type CustomerBirthday } from "@/lib/customers/customer-marketing-fields";
import { locales } from "@/config/i18n.config";
import type { PartyAddressInput } from "@/lib/parties/contact";

/**
 * The customer file (main-app's customer-import-format, on the ERP's
 * customer): which columns it has, what each one means, and what a row of it
 * says once read.
 *
 * Shared by the import dialog, which reads the file in the browser, and by the
 * import route, which reads every row again on its own — so nothing here may
 * reach the database or a server-only module. The route decides; the dialog
 * only uses this to say early what the route will say anyway.
 *
 * Read as they come: this app's own template (and its export), Shopify's
 * customer export, and the billing columns of a WooCommerce customer export.
 * Case, spaces, `_` and `-` never matter: "First Name", "first_name" and
 * "firstName" are one column.
 *
 * Marketing consent ("Accepts SMS Marketing", "Accepts Email Marketing",
 * Shopify's older "Accepts Marketing" for both) is read only when whoever
 * imports ticks that these customers really agreed (docs/CRM_PLAN.md P4);
 * otherwise those columns are left out with the other unread ones. Yes makes
 * a customer `subscribed` (source `import`); no leaves them as they are,
 * never `unsubscribed`. A birthday and a language are read as well (P5).
 *
 * Blank = keep: an empty cell never clears what a customer has; a value that
 * does not parse (a credit limit of "1,299") is an error for that row, never a
 * silent default.
 */

/** The largest file the dialog reads. */
export const CUSTOMER_IMPORT_MAX_FILE_BYTES = 15 * 1024 * 1024;
export const CUSTOMER_IMPORT_MAX_ROWS = 50_000;
/** Rows per request: small enough to answer well inside a request's time. */
export const CUSTOMER_IMPORT_CHUNK_ROWS = 250;
export const CUSTOMER_IMPORT_MAX_COLUMNS = 100;
export const CUSTOMER_IMPORT_MAX_CELL_LENGTH = 5000;

const MAX_NAME_LENGTH = 120;

export const CUSTOMER_IMPORT_FIELDS = [
  "name",
  "firstName",
  "lastName",
  "phone",
  "email",
  "company",
  "taxId",
  "group",
  "taxExempt",
  "creditLimit",
  "address1",
  "address2",
  "city",
  "province",
  "country",
  "zip",
  "addressPhone",
  "tags",
  "note",
  "acceptsSms",
  "acceptsEmail",
  "acceptsMarketing",
  "birthday",
  "language",
] as const;

export type CustomerImportField = (typeof CUSTOMER_IMPORT_FIELDS)[number];

/** The template's columns, in the order the sample and the export write them. */
export const CUSTOMER_TEMPLATE_COLUMNS: ReadonlyArray<{ field: CustomerImportField; header: string }> = [
  { field: "name", header: "Name" },
  { field: "phone", header: "Phone" },
  { field: "email", header: "Email" },
  { field: "company", header: "Company" },
  { field: "taxId", header: "Tax ID" },
  { field: "group", header: "Group" },
  { field: "taxExempt", header: "Tax Exempt" },
  { field: "creditLimit", header: "Credit Limit" },
  { field: "address1", header: "Address 1" },
  { field: "address2", header: "Address 2" },
  { field: "city", header: "City" },
  { field: "province", header: "Province" },
  { field: "country", header: "Country Code" },
  { field: "zip", header: "Zip" },
  { field: "tags", header: "Tags" },
  { field: "note", header: "Note" },
  { field: "acceptsSms", header: "Accepts SMS Marketing" },
  { field: "acceptsEmail", header: "Accepts Email Marketing" },
  { field: "birthday", header: "Birthday" },
  { field: "language", header: "Language" },
];

/** The columns read only with the "they really agreed" tick (P4). */
const CONSENT_FIELDS: ReadonlySet<CustomerImportField> = new Set(["acceptsSms", "acceptsEmail", "acceptsMarketing"]);

/**
 * Columns the export adds after the template's, for whoever reads the file.
 * An import passes over them: balances move with sales, receipts and credit,
 * never from a spreadsheet.
 */
export const CUSTOMER_EXPORT_ONLY_HEADERS = [
  "Added At",
  "Balance Due",
  "Store Credit",
  "Loyalty Points",
  "Status",
  "Created",
] as const;

export function columnKey(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

const FIELD_BY_KEY = new Map<string, CustomerImportField>([
  ...CUSTOMER_IMPORT_FIELDS.map((field): [string, CustomerImportField] => [columnKey(field), field]),
  ...CUSTOMER_TEMPLATE_COLUMNS.map(({ field, header }): [string, CustomerImportField] => [columnKey(header), field]),
  // Shopify's export: the address columns carry a "Default Address" prefix.
  ["defaultaddressaddress1", "address1"],
  ["defaultaddressaddress2", "address2"],
  ["defaultaddresscity", "city"],
  ["defaultaddressprovincecode", "province"],
  ["provincecode", "province"],
  ["defaultaddresscountrycode", "country"],
  ["countrycode", "country"],
  ["defaultaddresszip", "zip"],
  ["defaultaddressphone", "addressPhone"],
  ["defaultaddresscompany", "company"],
  // WooCommerce's customer export: the billing address is the customer's own.
  ["billingfirstname", "firstName"],
  ["billinglastname", "lastName"],
  ["billingemail", "email"],
  ["billingphone", "phone"],
  ["billingcompany", "company"],
  ["billingaddress1", "address1"],
  ["billingaddress2", "address2"],
  ["billingcity", "city"],
  ["billingstate", "province"],
  ["billingpostcode", "zip"],
  ["billingcountry", "country"],
  ["useremail", "email"],
  // The names everyone else uses.
  ["fullname", "name"],
  ["customername", "name"],
  ["emailaddress", "email"],
  ["mobile", "phone"],
  ["mobilephone", "phone"],
  ["phonenumber", "phone"],
  ["companyname", "company"],
  ["business", "company"],
  ["vatnumber", "taxId"],
  ["taxnumber", "taxId"],
  ["bin", "taxId"],
  ["gstin", "taxId"],
  ["customergroup", "group"],
  ["street", "address1"],
  ["address", "address1"],
  ["addressline1", "address1"],
  ["addressline2", "address2"],
  ["apartment", "address2"],
  ["state", "province"],
  ["region", "province"],
  ["postcode", "zip"],
  ["postalcode", "zip"],
  ["zipcode", "zip"],
  ["notes", "note"],
  ["tag", "tags"],
  // Marketing consent, the birthday and the language (P4, P5).
  ["smsmarketing", "acceptsSms"],
  ["smsconsent", "acceptsSms"],
  ["emailmarketing", "acceptsEmail"],
  ["emailconsent", "acceptsEmail"],
  ["marketingconsent", "acceptsMarketing"],
  ["birthdate", "birthday"],
  ["dateofbirth", "birthday"],
  ["dob", "birthday"],
  ["locale", "language"],
  ["preferredlanguage", "language"],
]);

/**
 * Columns other platforms export that have no place here. Named once, in one
 * warning, so the business knows they were seen and left out on purpose.
 */
const NOT_IMPORTED_KEYS = new Set(
  [
    "Customer ID",
    // WhatsApp comes later (docs/CRM_PLAN.md D3).
    "Accepts WhatsApp Marketing",
    "Total Spent",
    "Total Orders",
    ...CUSTOMER_EXPORT_ONLY_HEADERS,
  ].map(columnKey),
);

/** A message the dialog words in the reader's language: a code and its values. */
export interface ImportMessage {
  code: string;
  params?: Record<string, string | number>;
}

export interface CustomerColumnMap {
  /** The field each header column is read into, or null when it is not read. */
  columns: Array<CustomerImportField | null>;
  /** Headers of columns seen and deliberately not imported. */
  notImported: string[];
  /** Headers nothing here knows. */
  unknown: string[];
}

/** How a file is read: consent columns only with the "they really agreed" tick (P4). */
export interface CustomerHeaderOptions {
  consent?: boolean;
}

/** The file's marketing consent columns, read only with the tick: the dialog asks for it when there are any. */
export function consentColumnsOf(headers: readonly string[]): string[] {
  return headers.filter((header) => {
    const field = FIELD_BY_KEY.get(columnKey(header));
    return field !== undefined && CONSENT_FIELDS.has(field);
  });
}

export function mapCustomerHeaders(headers: readonly string[], options: CustomerHeaderOptions = {}): CustomerColumnMap {
  const columns: Array<CustomerImportField | null> = [];
  const notImported: string[] = [];
  const unknown: string[] = [];
  for (const header of headers) {
    const key = columnKey(header);
    const known = key ? FIELD_BY_KEY.get(key) : undefined;
    // Without the tick a consent column is one more left out on purpose, as before.
    const field = known && CONSENT_FIELDS.has(known) && !options.consent ? undefined : known;
    columns.push(field ?? null);
    if (field || !key) continue;
    if (known || NOT_IMPORTED_KEYS.has(key)) notImported.push(header.trim());
    else unknown.push(header.trim());
  }
  return { columns, notImported, unknown };
}

/**
 * Whether the file can be imported at all — a customer is found by email or
 * phone, so a file with neither column has no key to match a row by — plus
 * the file-wide warnings.
 */
export function checkCustomerHeaders(
  headers: readonly string[],
  options: CustomerHeaderOptions = {},
): { ok: true; map: CustomerColumnMap; warnings: ImportMessage[] } | { ok: false; error: ImportMessage } {
  if (headers.length > CUSTOMER_IMPORT_MAX_COLUMNS) {
    return { ok: false, error: { code: "file_too_many_columns", params: { max: CUSTOMER_IMPORT_MAX_COLUMNS } } };
  }
  const map = mapCustomerHeaders(headers, options);
  if (!map.columns.includes("email") && !map.columns.includes("phone")) {
    return { ok: false, error: { code: "file_no_key_column", params: { headers: headers.slice(0, 4).join(", ") } } };
  }
  const warnings: ImportMessage[] = [];
  if (map.notImported.length > 0) {
    warnings.push({ code: "file_columns_not_imported", params: { columns: map.notImported.join(", ") } });
  }
  if (map.unknown.length > 0) {
    warnings.push({ code: "file_columns_unknown", params: { columns: map.unknown.join(", ") } });
  }
  return { ok: true, map, warnings };
}

export type CustomerCells = Partial<Record<CustomerImportField, string>>;

/** One row's cells by field. Two spellings of one field in a file: the first one filled in wins. */
export function readCustomerCells(map: CustomerColumnMap, cells: readonly string[]): CustomerCells {
  const values: CustomerCells = {};
  map.columns.forEach((field, index) => {
    if (!field) return;
    const value = String(cells[index] ?? "").trim().slice(0, CUSTOMER_IMPORT_MAX_CELL_LENGTH);
    if (value && !values[field]) values[field] = value;
  });
  return values;
}

const YES = new Set(["yes", "y", "true", "1", "on", "exempt"]);
const NO = new Set(["no", "n", "false", "0", "off"]);

export interface NormalizedCustomerRow {
  email?: string;
  /** E.164. */
  phone?: string;
  name?: string;
  company?: string;
  taxId?: string;
  /** The group's name as written; the route finds or makes it. */
  group?: string;
  /** null: blank, keep what the customer has. */
  taxExempt: boolean | null;
  creditLimit: number | null;
  address?: PartyAddressInput;
  tags: string[];
  note?: string;
  /**
   * P4: true when the row says they agreed to offers on that channel (only
   * read with the tick); false (no) or absent leaves the customer as they are.
   */
  smsConsent?: boolean;
  emailConsent?: boolean;
  /** P5. */
  birthday?: CustomerBirthday;
  language?: string;
}

export interface CustomerRowContext {
  /** The business's country, for a number written the national way. */
  defaultCountry?: string | null;
  /** May set credit limits and tax exemption (`customers.manage_credit`). */
  canSetCredit: boolean;
  /** The languages the business serves; absent (the browser's preview), every language the app has. */
  languages?: readonly string[];
}

export type CustomerRowReading =
  | { ok: true; value: NormalizedCustomerRow; warnings: ImportMessage[] }
  | { ok: false; error: ImportMessage };

function clip(value: string | undefined, max: number): string | undefined {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, max) : undefined;
}

function readTags(value: string | undefined, warnings: ImportMessage[]): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  let tooLong = 0;
  for (const raw of String(value ?? "").split(",")) {
    const tag = raw.trim();
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH) {
      tooLong++;
      continue;
    }
    // Tags are not case sensitive: "VIP" and "vip" are one tag.
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  if (tooLong > 0) warnings.push({ code: "tags_too_long", params: { count: tooLong, max: MAX_TAG_LENGTH } });
  if (tags.length > MAX_TAGS) {
    warnings.push({ code: "tags_too_many", params: { max: MAX_TAGS } });
    return tags.slice(0, MAX_TAGS);
  }
  return tags;
}

/**
 * The address a row describes, or nothing with the reason it was left out.
 * The customer is imported either way: a bad address loses the address only.
 */
function readAddress(cells: CustomerCells, warnings: ImportMessage[]): PartyAddressInput | undefined {
  const parts = {
    street: clip(cells.address1, 200),
    apartment: clip(cells.address2, 200),
    city: clip(cells.city, 100),
    state: clip(cells.province, 100),
    postalCode: clip(cells.zip, 20),
  };
  // A country on its own is not an address: exports fill it in for customers
  // who never gave one.
  if (!parts.street && !parts.apartment && !parts.city && !parts.postalCode) return undefined;
  if (Object.values(parts).some((value) => value !== undefined && hasUnsafeAddressText(value))) {
    warnings.push({ code: "address_unsafe" });
    return undefined;
  }
  let country: string | undefined;
  if (cells.country) {
    const code = countryCodeFor(cells.country);
    if (!code) {
      warnings.push({ code: "address_country_unknown", params: { country: cells.country } });
      return undefined;
    }
    country = code;
  }
  const address: PartyAddressInput = {};
  for (const [key, value] of Object.entries(parts)) if (value) address[key as keyof PartyAddressInput] = value;
  if (country) address.country = country;
  return address;
}

/** A credit limit as a file writes it: plain digits with an optional decimal point. */
function readAmount(value: string | undefined): number | null | "invalid" {
  const text = String(value ?? "").trim().replace(/\s/g, "");
  if (!text) return null;
  if (!/^\d+(\.\d+)?$/.test(text)) return "invalid";
  const amount = Number(text);
  return Number.isFinite(amount) && amount <= 1_000_000_000 ? amount : "invalid";
}

/**
 * Read one row the way the import writes it. A row the import cannot key —
 * no usable email and no usable phone — is refused; anything else wrong (a
 * bad second number, an address in an unknown country) loses that one value
 * and says so.
 */
export function normalizeCustomerRow(cells: CustomerCells, context: CustomerRowContext): CustomerRowReading {
  const warnings: ImportMessage[] = [];

  const email = normalizeEmail(cells.email) ?? undefined;
  if (cells.email && !email) {
    return { ok: false, error: { code: "email_invalid", params: { email: cells.email } } };
  }

  const countryForPhone = countryCodeFor(cells.country ?? "") ?? undefined;
  const readPhone = (raw: string | undefined) =>
    raw ? normalizePhoneNumber(raw, { country: countryForPhone, defaultCountry: context.defaultCountry ?? undefined }) : undefined;
  let phone = readPhone(cells.phone);
  if (cells.phone && !phone) {
    if (!email) return { ok: false, error: { code: "phone_invalid_no_email", params: { phone: cells.phone } } };
    warnings.push({ code: "phone_invalid", params: { phone: cells.phone } });
  }
  // The address's phone stands in when the customer's own column is blank.
  if (!cells.phone && cells.addressPhone) {
    phone = readPhone(cells.addressPhone);
    if (!phone) warnings.push({ code: "phone_invalid", params: { phone: cells.addressPhone } });
  }
  if (!email && !phone) return { ok: false, error: { code: "no_email_or_phone" } };

  let name = clip(cells.name, MAX_NAME_LENGTH * 2);
  if (!name) {
    const full = [cells.firstName, cells.lastName].map((part) => part?.trim()).filter(Boolean).join(" ");
    name = clip(full, MAX_NAME_LENGTH * 2);
  }
  if (name && name.length > MAX_NAME_LENGTH) {
    warnings.push({ code: "name_too_long", params: { max: MAX_NAME_LENGTH } });
    name = name.slice(0, MAX_NAME_LENGTH);
  }

  let taxExempt: boolean | null = null;
  if (cells.taxExempt) {
    const text = cells.taxExempt.trim().toLowerCase();
    if (YES.has(text)) taxExempt = true;
    else if (NO.has(text)) taxExempt = false;
    else return { ok: false, error: { code: "tax_exempt_invalid", params: { value: cells.taxExempt } } };
  }
  const limit = readAmount(cells.creditLimit);
  if (limit === "invalid") {
    return { ok: false, error: { code: "credit_limit_invalid", params: { value: cells.creditLimit ?? "" } } };
  }
  let creditLimit = limit;
  if ((taxExempt !== null || creditLimit !== null) && !context.canSetCredit) {
    warnings.push({ code: "credit_terms_not_allowed" });
    taxExempt = null;
    creditLimit = null;
  }

  const note = cells.note?.trim();
  if (note && note.length > NOTE_BODY_MAX) warnings.push({ code: "note_too_long", params: { max: NOTE_BODY_MAX } });

  const address = readAddress(cells, warnings);
  const tags = readTags(cells.tags, warnings);

  // P4: yes is consent, no is nothing at all; a channel-specific column wins
  // over the both-channels one. Consent on a channel with no number or
  // address to send to is left out.
  const readConsent = (value: string | undefined, column: string): boolean | null => {
    const text = String(value ?? "").trim().toLowerCase();
    if (!text) return null;
    if (YES.has(text) || text === "subscribed") return true;
    if (NO.has(text) || text === "not_subscribed" || text === "unsubscribed" || text === "not subscribed") return false;
    warnings.push({ code: "consent_value_invalid", params: { column, value: String(value).trim() } });
    return null;
  };
  const both = readConsent(cells.acceptsMarketing, "Accepts Marketing");
  let smsConsent = cells.acceptsSms ? readConsent(cells.acceptsSms, "Accepts SMS Marketing") : both;
  let emailConsent = cells.acceptsEmail ? readConsent(cells.acceptsEmail, "Accepts Email Marketing") : both;
  if (smsConsent && !phone) {
    warnings.push({ code: "consent_no_phone" });
    smsConsent = null;
  }
  if (emailConsent && !email) {
    warnings.push({ code: "consent_no_email" });
    emailConsent = null;
  }

  const birthdayRead = readBirthdayText(cells.birthday);
  if (birthdayRead === "invalid") warnings.push({ code: "birthday_invalid", params: { value: cells.birthday ?? "" } });
  const birthday = birthdayRead && birthdayRead !== "invalid" ? birthdayRead : undefined;

  let language: string | undefined;
  if (cells.language) {
    const code = cells.language.trim().toLowerCase();
    if ((context.languages ?? (locales as readonly string[])).includes(code)) language = code;
    else warnings.push({ code: "language_unknown", params: { value: cells.language.trim() } });
  }

  return {
    ok: true,
    value: {
      ...(email ? { email } : {}),
      ...(phone ? { phone } : {}),
      ...(name ? { name } : {}),
      ...(clip(cells.company, 120) ? { company: clip(cells.company, 120) } : {}),
      ...(clip(cells.taxId, 50) ? { taxId: clip(cells.taxId, 50) } : {}),
      ...(clip(cells.group, 60) ? { group: clip(cells.group, 60) } : {}),
      taxExempt,
      creditLimit,
      ...(address ? { address } : {}),
      tags,
      ...(note ? { note: note.slice(0, NOTE_BODY_MAX) } : {}),
      ...(smsConsent !== null ? { smsConsent } : {}),
      ...(emailConsent !== null ? { emailConsent } : {}),
      ...(birthday ? { birthday } : {}),
      ...(language ? { language } : {}),
    },
    warnings,
  };
}

/**
 * What identifies a row's customer within one file, for the "last row wins"
 * rule: the email, or for a row without one, the number.
 */
export function customerRowKey(cells: CustomerCells, defaultCountry?: string | null): string | null {
  const email = normalizeEmail(cells.email);
  if (email) return `email:${email}`;
  if (cells.email) return null;
  const raw = cells.phone || cells.addressPhone || "";
  const phone = normalizePhoneNumber(raw, {
    country: countryCodeFor(cells.country ?? "") ?? undefined,
    defaultCountry: defaultCountry ?? undefined,
  });
  return phone ? `phone:${phone}` : null;
}

/** `import-2026-10-11`: the tag a run gives every customer it creates or updates. */
export function defaultImportTag(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `import-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** A run tag: one tag, and nothing a list would split. */
export function normalizeImportTag(value: unknown): string | null {
  const tag = String(value ?? "").trim();
  if (!tag || tag.length > MAX_TAG_LENGTH || tag.includes(",")) return null;
  return tag;
}

/**
 * The sample file: the template's header row and three made-up customers —
 * one with everything, a business on credit, and one known by phone alone.
 */
export function customerImportSampleRows(): string[][] {
  const header = CUSTOMER_TEMPLATE_COLUMNS.map((column) => column.header);
  const rows: CustomerCells[] = [
    {
      name: "Jane Cooper",
      phone: "+14155550134",
      email: "jane.cooper@example.com",
      address1: "742 Market Street",
      address2: "Apt 5",
      city: "San Francisco",
      province: "CA",
      country: "US",
      zip: "94103",
      tags: "VIP, Newsletter",
      note: "Prefers weekend pickup",
      acceptsSms: "yes",
      acceptsEmail: "yes",
      birthday: birthdayText({ year: 1990, month: 4, day: 12 }),
      language: "en",
    },
    {
      name: "Omar Haddad",
      phone: "+447911123456",
      email: "omar@example.com",
      company: "Haddad Traders",
      taxId: "GB123456789",
      group: "Wholesale",
      taxExempt: "no",
      creditLimit: "5000",
      address1: "10 Downing Lane",
      city: "London",
      country: "GB",
      zip: "SW1A 2AA",
      tags: "Wholesale",
      acceptsSms: "no",
      acceptsEmail: "no",
    },
    { name: "Lina Park", phone: "+14155550199", birthday: birthdayText({ month: 2, day: 29 }) },
  ];
  return [header, ...rows.map((row) => CUSTOMER_TEMPLATE_COLUMNS.map((column) => row[column.field] ?? ""))];
}
