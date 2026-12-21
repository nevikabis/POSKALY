import * as z from "zod";

/**
 * Shared pieces of the native route contracts, and the wire conventions
 * every native route follows (R2.3, D-101). Browser-safe: zod only.
 *
 * - Numbers the database keeps as numeric (money, quantities, costs, rates)
 *   travel as decimal strings: no exponent, no grouping, at most the
 *   column's scale (money and rates 4 places, quantities and costs 6). A
 *   request may send a decimal string or a JSON number within that scale.
 *   Services keep JavaScript numbers: the request schemas below turn the wire
 *   form into a number (`MoneyIn`, …) and the response schemas turn a number
 *   into the wire form (`Money`, …), so the conversion is the contract's.
 * - Instants: `InstantSchema`, ISO-8601 with an offset in, UTC (`Z`) out.
 * - Lists: `?limit=&cursor=` (`ListQuery`) answering `{ items, nextCursor }`
 *   (`listPage`); `nextCursor` is null on the last page. Delta sync keeps its
 *   own `next`/`hasMore`/`serverTime` protocol.
 */

/**
 * A product's kind (packages/db/src/vocab/products/product-kinds.ts, repeated: the contracts import no package; an
 * API test ties the two). Every route that answers a product's kind names all of them: one it left out is a 500.
 */
export const PRODUCT_KINDS = ["stock", "service", "gift_card", "combo", "digital", "subscription", "rental"] as const;

/** Posify's 24-hex, time-sortable id. */
export const IdSchema = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id").describe("A 24-hex id.");
/** Posify's outbox key (lib/sales/sale-types.ts CLIENT_REQUEST_ID_PATTERN). */
export const ClientRequestIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "Not a request key");

/** A record whose fields the route documents elsewhere (a Posify DTO served as it is). */
export const LooseRecord = z.looseObject({});
export type LooseRecord = z.infer<typeof LooseRecord>;

// ── Instants ─────────────────────────────────────────────────────────────────

/**
 * An instant. In: ISO-8601 with an offset (`Z` or `±HH:MM`). Out: the same
 * instant in UTC with milliseconds (`2026-10-31T10:00:00.000Z`). A handler
 * returns any ISO-8601 instant with an offset (usually `toISOString()`).
 */
export const InstantSchema = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString())
  .pipe(z.iso.datetime())
  .describe("An instant: ISO-8601 with an offset in, UTC (`Z`) out.");

/** Whether `schema` is InstantSchema (or a copy `.describe()`/`.meta()` made of it). */
export function isInstantSchema(schema: z.ZodType): boolean {
  for (let current: unknown = schema, depth = 0; current && depth < 16; depth += 1) {
    if (current === InstantSchema) return true;
    current = (current as { _zod?: { parent?: unknown } })._zod?.parent;
  }
  return false;
}

// ── Decimal strings ──────────────────────────────────────────────────────────

/**
 * The scale of each kind of number the database keeps (CLAUDE.md "Columns":
 * numeric(19,4), (9,4), (20,6), (21,6)), plus `fraction`: a rate as the tax
 * engine and the shared vectors carry it, a percent column divided by 100
 * (12.3456% is 0.123456), so two places more than the column.
 */
export const DECIMAL_SCALES = { money: 4, rate: 4, quantity: 6, cost: 6, fraction: 6 } as const;
export type DecimalKind = keyof typeof DECIMAL_SCALES;

/**
 * Services and Drizzle's numeric columns use JS numbers. Keep 14 significant
 * decimal places at the wire boundary: at scale 4 the limit is 10^10, and at
 * scale 6 it is 10^8. Below those limits every representable scaled decimal
 * round-trips through Number and toFixed(scale) without losing its last place.
 * The database columns can hold more, but converting those larger values to
 * JS numbers cannot preserve their declared scale (D-322).
 */
export const DECIMAL_MAX = 1e10;
const maxForScale = (scale: number) => 10 ** (14 - scale);

const PLAIN_DECIMAL = /^-?\d+(?:\.\d+)?$/;
const patternFor = (scale: number) => new RegExp(`^-?\\d+(?:\\.\\d{1,${scale}})?$`);

/** "007.500" → "7.5"; "-0.0" → "0". Assumes a plain decimal. */
function canonical(text: string): string {
  let negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const [rawInt = "0", rawFrac = ""] = unsigned.split(".");
  const int = rawInt.replace(/^0+(?=\d)/, "");
  const frac = rawFrac.replace(/0+$/, "");
  if (/^0+$/.test(int) && frac === "") negative = false;
  return `${negative ? "-" : ""}${int}${frac ? `.${frac}` : ""}`;
}

/** Decimal places of a number as JavaScript prints it; Infinity in exponent form (below 10^-6 or above 10^21). */
function placesOf(value: number): number {
  const text = String(value);
  if (/e/i.test(text)) return Number.POSITIVE_INFINITY;
  const dot = text.indexOf(".");
  return dot === -1 ? 0 : text.length - dot - 1;
}

/**
 * A number or a decimal string as the canonical decimal string at most
 * `scale` places: a number is rounded to the scale (clearing float residue),
 * a string must already fit it. Throws a RangeError otherwise.
 */
export function toDecimalString(value: number | string, scale: number): string {
  const max = maxForScale(scale);
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Math.abs(value) >= max) throw new RangeError(`Not a storable amount: ${value}`);
    const result = canonical(value.toFixed(scale));
    if (Math.abs(Number(result)) >= max) throw new RangeError(`Not a storable amount: ${value}`);
    return result;
  }
  const text = value.trim();
  if (!PLAIN_DECIMAL.test(text)) throw new RangeError(`Not a decimal string: ${JSON.stringify(value)}`);
  const result = canonical(text);
  const dot = result.indexOf(".");
  if (dot !== -1 && result.length - dot - 1 > scale) throw new RangeError(`${value} has more than ${scale} decimal places`);
  if (Math.abs(Number(result)) >= max) throw new RangeError(`Not a storable amount: ${value}`);
  return result;
}

const LABELS: Record<DecimalKind, string> = {
  money: "An amount of money",
  rate: "A rate",
  quantity: "A quantity",
  cost: "A unit cost",
  fraction: "A rate as a fraction (5% is 0.05)",
};

/** What a decimal schema is, for the convention test (tests/conventions.test.ts) and the document. */
export interface DecimalSchemaInfo {
  kind: DecimalKind;
  /** `in`: a request field (wire → number); `out`: a response field (number → wire). */
  direction: "in" | "out";
}

const DECIMAL_SCHEMAS = new WeakMap<object, DecimalSchemaInfo>();

/** The decimal kind of `schema` (or of the schema it was cloned from by `.describe()`/`.meta()`), or null. */
export function decimalSchemaInfo(schema: z.ZodType): DecimalSchemaInfo | null {
  for (let current: unknown = schema, depth = 0; current && depth < 16; depth += 1) {
    const info = DECIMAL_SCHEMAS.get(current as object);
    if (info) return info;
    current = (current as { _zod?: { parent?: unknown } })._zod?.parent;
  }
  return null;
}

/** A response field: a number (or a decimal string) out as the canonical decimal string. */
export function decimalOut(kind: DecimalKind) {
  const scale = DECIMAL_SCALES[kind];
  const schema = z
    .union([z.number(), z.string()])
    .transform((value, ctx) => {
      try {
        return toDecimalString(value, scale);
      } catch (error) {
        ctx.addIssue({ code: "custom", message: error instanceof Error ? error.message : String(error) });
        return z.NEVER;
      }
    })
    .pipe(z.string().regex(patternFor(scale)))
    .describe(`${LABELS[kind]} as a decimal string, at most ${scale} places (\`"1155.5"\`).`);
  DECIMAL_SCHEMAS.set(schema, { kind, direction: "out" });
  return schema;
}

export interface DecimalBounds {
  /** At least this. */
  min?: number;
  /** Greater than this. */
  gt?: number;
  /** At most this. */
  max?: number;
}

/** A request field: a decimal string or a JSON number within the scale, handed to the handler as a number. */
export function decimalIn(kind: DecimalKind, bounds: DecimalBounds = {}) {
  const scale = DECIMAL_SCALES[kind];
  const message = `Expected a decimal string or a number with at most ${scale} decimal places`;
  let target = z.number();
  if (bounds.min !== undefined) target = target.min(bounds.min);
  if (bounds.gt !== undefined) target = target.gt(bounds.gt);
  if (bounds.max !== undefined) target = target.max(bounds.max);
  const range = [
    bounds.min !== undefined ? `at least ${bounds.min}` : "",
    bounds.gt !== undefined ? `more than ${bounds.gt}` : "",
    bounds.max !== undefined ? `at most ${bounds.max}` : "",
  ].filter(Boolean);
  const schema = z
    .union(
      [
        z.string().regex(patternFor(scale), message),
        z.number().refine((value) => Math.abs(value) < maxForScale(scale) && placesOf(value) <= scale, message),
      ],
      { error: message },
    )
    .refine((value) => {
      try {
        toDecimalString(value, scale);
        return true;
      } catch {
        return false;
      }
    }, message)
    .transform((value) => (typeof value === "number" ? value : Number(value)))
    .pipe(target)
    .describe(`${LABELS[kind]}: a decimal string or a JSON number, at most ${scale} places${range.length ? `, ${range.join(" and ")}` : ""}.`);
  DECIMAL_SCHEMAS.set(schema, { kind, direction: "in" });
  return schema;
}

/** Response fields. */
export const Money = decimalOut("money");
export const Rate = decimalOut("rate");
export const Quantity = decimalOut("quantity");
export const Cost = decimalOut("cost");
export const Fraction = decimalOut("fraction");

/** Request fields (any sign; use `decimalIn(kind, bounds)` for a range). */
export const MoneyIn = decimalIn("money");
export const RateIn = decimalIn("rate");
export const QuantityIn = decimalIn("quantity");
export const CostIn = decimalIn("cost");

// ── Lists ────────────────────────────────────────────────────────────────────

export const LIST_LIMIT_DEFAULT = 50;
export const LIST_LIMIT_MAX = 200;

/** The opaque cursor a list hands out as `nextCursor`. */
export const CursorSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_-]+$/, "Not a cursor")
  .describe("The `nextCursor` of the previous page, passed back as it came (opaque).");

/** `?limit=&cursor=`: limit 1 to 200 (default 50). */
export const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(LIST_LIMIT_MAX).default(LIST_LIMIT_DEFAULT).describe(`Items per page, 1 to ${LIST_LIMIT_MAX} (default ${LIST_LIMIT_DEFAULT}).`),
  cursor: CursorSchema.optional(),
});

/** The list query with a route's own filters. */
export function listQuery<S extends z.ZodRawShape>(filters: S) {
  return ListQuery.extend(filters);
}

/** `{ items, nextCursor }`; an admin table that shows a total may add `total` (pass it in `extra`). */
export function listPage<T extends z.ZodType, E extends z.ZodRawShape = Record<never, never>>(item: T, extra?: E) {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().nullable().describe("Pass as `cursor` for the next page; null on the last page."),
    ...((extra ?? {}) as E),
  });
}
