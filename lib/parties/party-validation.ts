import { applyFieldRules, type FieldRule } from "@/lib/access/field-rules";
import { ValidationError } from "@/lib/api/errors";
import { isGroupDiscountPercent } from "@/lib/customers/group-pricing";
import { MAX_PAYMENT_TERMS_DAYS, NOTE_BODY_MAX } from "@/lib/parties/contact";

/**
 * What the MongoDB schemas of the parties did to a value on its way in
 * (models/customer.model.ts, supplier.model.ts, customer-group.model.ts,
 * note-schema.ts, party-address.ts, store-credit.model.ts), for the services
 * that write their tables: the setters (trim, lower and upper case) and the
 * validators, with the same messages. A refusal is the 400 a Mongoose
 * `ValidationError` was, every failing path named.
 *
 * The routes check the same bounds first (zod) and the services normalize
 * before they write, so these only answer a caller that skipped both, as the
 * schemas did. A new record checks every rule (`requireAll`); an edit checks
 * what it writes, as `runValidators` did.
 */

const INTERNATIONAL_PHONE: [RegExp, string] = [/^\+[1-9]\d{6,14}$/, "Phone must be in international form"];
const TERMS: FieldRule = {
  min: [0, "Payment terms cannot be negative"],
  max: [MAX_PAYMENT_TERMS_DAYS, `Payment terms cannot exceed ${MAX_PAYMENT_TERMS_DAYS} days`],
};

export const CUSTOMER_FIELD_RULES: Readonly<Record<string, FieldRule>> = {
  name: { required: "Customer name is required", trim: true, maxlength: [120, "Customer name cannot exceed 120 characters"] },
  phone: { trim: true, match: INTERNATIONAL_PHONE },
  email: { trim: true, lowercase: true, maxlength: 254 },
  company: { trim: true, maxlength: 120 },
  taxId: { trim: true, maxlength: 50 },
  creditLimit: { min: [0, "Credit limit cannot be negative"] },
  paymentTermsDays: TERMS,
  source: { enum: ["pos", "backoffice", "import"] },
  clientRequestId: { trim: true, maxlength: 128 },
};

export const SUPPLIER_FIELD_RULES: Readonly<Record<string, FieldRule>> = {
  name: { required: "Supplier name is required", trim: true, maxlength: [120, "Supplier name cannot exceed 120 characters"] },
  code: {
    trim: true,
    uppercase: true,
    maxlength: [20, "Supplier code cannot exceed 20 characters"],
    match: [/^[A-Z0-9-]*$/, "Supplier code may hold letters, digits and dashes only"],
  },
  contactName: { trim: true, maxlength: 120 },
  phone: { trim: true, match: INTERNATIONAL_PHONE },
  email: { trim: true, lowercase: true, maxlength: 254 },
  website: { trim: true, maxlength: 300 },
  taxId: { trim: true, maxlength: 50 },
  paymentTermsDays: TERMS,
};

export const GROUP_FIELD_RULES: Readonly<Record<string, FieldRule>> = {
  name: { required: "Group name is required", trim: true, maxlength: [60, "Group name cannot exceed 60 characters"] },
  description: { trim: true, maxlength: 300 },
  discountPercent: { min: [0, "The group discount cannot be below 0%"], max: [100, "The group discount cannot be above 100%"] },
};

export const NOTE_FIELD_RULES: Readonly<Record<string, FieldRule>> = {
  body: { required: true, trim: true, maxlength: NOTE_BODY_MAX },
  authorName: { required: true, trim: true, maxlength: 120 },
  clientKey: { trim: true, maxlength: 200 },
};

/** The embedded address's paths (`address.street` …), as the schema named them. */
const ADDRESS_FIELD_RULES: Readonly<Record<string, FieldRule>> = {
  street: { trim: true, maxlength: 200 },
  apartment: { trim: true, maxlength: 200 },
  city: { trim: true, maxlength: 100 },
  state: { trim: true, maxlength: 100 },
  postalCode: { trim: true, maxlength: 20 },
  country: { trim: true, uppercase: true, match: [/^([A-Z]{2})?$/, "Country must be a two-letter code"] },
};

export const STORE_CREDIT_FIELD_RULES: Readonly<Record<string, FieldRule>> = {
  currency: { required: true, trim: true, uppercase: true },
  note: { trim: true, maxlength: 500 },
  createdBy: { trim: true },
  createdByName: { trim: true, maxlength: 120 },
  idempotencyKey: { required: true, trim: true },
};

/** Problems one rule set finds, path → messages (none: empty). */
function problemsOf(
  values: Record<string, unknown>,
  rules: Readonly<Record<string, FieldRule>>,
  options: { requireAll?: boolean; prefix?: string },
): Record<string, string[]> {
  try {
    applyFieldRules(values, rules, options);
    return {};
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    if (!options.prefix) return error.errors;
    return Object.fromEntries(Object.entries(error.errors).map(([path, messages]) => [`${options.prefix}.${path}`, messages]));
  }
}

/** Mongoose's integer validator on a payment-terms path. */
function wholeDays(values: Record<string, unknown>, problems: Record<string, string[]>): void {
  const terms = values.paymentTermsDays;
  if (typeof terms === "number" && !problems.paymentTermsDays && !Number.isInteger(terms)) {
    problems.paymentTermsDays = ["Payment terms are whole days"];
  }
}

function addressProblems(values: Record<string, unknown>, requireAll: boolean): Record<string, string[]> {
  const address = values.address;
  if (!address || typeof address !== "object") return {};
  return problemsOf(address as Record<string, unknown>, ADDRESS_FIELD_RULES, { requireAll, prefix: "address" });
}

function refuse(problems: Record<string, string[]>): void {
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
}

/**
 * A customer's fields as the schema took them: setters applied in place,
 * then every validator. `requireAll` for a new customer.
 */
export function checkCustomerFields(values: Record<string, unknown>, options: { requireAll?: boolean } = {}): void {
  const problems = problemsOf(values, CUSTOMER_FIELD_RULES, options);
  wholeDays(values, problems);
  Object.assign(problems, addressProblems(values, options.requireAll === true));
  refuse(problems);
}

/** A supplier's fields, as `checkCustomerFields`. */
export function checkSupplierFields(values: Record<string, unknown>, options: { requireAll?: boolean } = {}): void {
  const problems = problemsOf(values, SUPPLIER_FIELD_RULES, options);
  wholeDays(values, problems);
  Object.assign(problems, addressProblems(values, options.requireAll === true));
  refuse(problems);
}

/** A customer group's fields, with its two-decimal discount rule. */
export function checkGroupFields(values: Record<string, unknown>, options: { requireAll?: boolean } = {}): void {
  const problems = problemsOf(values, GROUP_FIELD_RULES, options);
  const discount = values.discountPercent;
  if (discount !== undefined && discount !== null && !problems.discountPercent && !isGroupDiscountPercent(discount)) {
    problems.discountPercent = ["The group discount takes at most 2 decimals"];
  }
  refuse(problems);
}

/** A note's fields (always a new record). */
export function checkNoteFields(values: Record<string, unknown>): void {
  refuse(problemsOf(values, NOTE_FIELD_RULES, { requireAll: true }));
}

/** A store credit row's text fields (always a new row). */
export function checkStoreCreditFields(values: Record<string, unknown>): void {
  refuse(problemsOf(values, STORE_CREDIT_FIELD_RULES, { requireAll: true }));
}
