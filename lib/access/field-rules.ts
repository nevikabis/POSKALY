import { ValidationError } from "@/lib/api/errors";

/**
 * What the MongoDB schemas of branches, registers, roles and staff accounts
 * did to a value on its way in, for the services that write those tables:
 * the string setters (`trim`, upper and lower case) and the validators
 * (`required`, `maxlength`, `match`, `min`, `max`, `enum`), with the same
 * messages. A refusal is the 400 a Mongoose `ValidationError` was: every
 * failing path named, each with its message.
 *
 * The routes check the same bounds first (zod), so these only answer a
 * caller that skipped them, as the schemas did.
 */

export interface FieldRule {
  trim?: boolean;
  uppercase?: boolean;
  lowercase?: boolean;
  /** The message of `required: [true, message]`; `true` for Mongoose's own. */
  required?: string | true;
  maxlength?: number | [number, string];
  match?: RegExp | [RegExp, string];
  min?: number | [number, string];
  max?: number | [number, string];
  enum?: readonly unknown[];
}

const bound = <T>(rule: T | [T, string] | undefined): [T, string | undefined] | null =>
  rule === undefined ? null : Array.isArray(rule) ? [rule[0], rule[1]] : [rule, undefined];

/** The problem with one value under its rule, in Mongoose's words; null when it passes. */
function problemOf(name: string, value: unknown, rule: FieldRule): string | null {
  const empty = value === undefined || value === null || value === "";
  if (rule.required && empty) return rule.required === true ? `Path \`${name}\` is required.` : rule.required;
  if (value === undefined || value === null) return null;
  if (rule.enum && !rule.enum.includes(value)) return `\`${String(value)}\` is not a valid enum value for path \`${name}\`.`;
  if (typeof value === "string") {
    const max = bound(rule.maxlength);
    if (max && value.length > max[0]) {
      return max[1] ?? `Path \`${name}\` (\`${value}\`, length ${value.length}) is longer than the maximum allowed length (${max[0]}).`;
    }
    const match = bound(rule.match);
    if (match && value !== "" && !match[0].test(value)) return match[1] ?? `Path \`${name}\` is invalid (${value}).`;
  }
  if (typeof value === "number") {
    const min = bound(rule.min);
    if (min && value < min[0]) return min[1] ?? `Path \`${name}\` (${value}) is less than minimum allowed value (${min[0]}).`;
    const max = bound(rule.max);
    if (max && value > max[0]) return max[1] ?? `Path \`${name}\` (${value}) is more than maximum allowed value (${max[0]}).`;
  }
  return null;
}

/** A string value with the schema's setters applied. */
function setValue(value: unknown, rule: FieldRule): unknown {
  if (typeof value !== "string") return value;
  let text = value;
  if (rule.trim) text = text.trim();
  if (rule.lowercase) text = text.toLowerCase();
  if (rule.uppercase) text = text.toUpperCase();
  return text;
}

/**
 * Applies the setters to every field of `values` that has a rule, in place,
 * then checks them. `requireAll` also checks the required fields `values`
 * leaves out (a new record); an update checks only what it writes, as
 * `runValidators` did.
 */
export function applyFieldRules(
  values: Record<string, unknown>,
  rules: Readonly<Record<string, FieldRule>>,
  options: { requireAll?: boolean } = {},
): void {
  const problems: Record<string, string[]> = {};
  for (const [field, rule] of Object.entries(rules)) {
    const present = Object.prototype.hasOwnProperty.call(values, field) && values[field] !== undefined;
    if (!present && !options.requireAll) continue;
    if (present) values[field] = setValue(values[field], rule);
    const problem = problemOf(field.split(".").pop()!, values[field], rule);
    if (problem) problems[field] = [problem];
  }
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
}
