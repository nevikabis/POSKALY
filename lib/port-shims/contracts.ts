import * as z from "zod";

/**
 * BT port wave 5: posmic's `@posify/contracts` route contracts, reduced to what Posify needs to serve them. A contract
 * is kept as written (id, method, path, auth, permission, feature, params, querystring, body); `defineRoute` returns it
 * typed, and `lib/port-shims/contract-routes.ts` serves it from a Next.js catch-all route. Response schemas and the
 * OpenAPI fields stay as documentation: nothing reads them.
 */

export type ContractMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface RouteSpec {
  id: string;
  method: ContractMethod;
  path: string;
  auth?: readonly string[];
  permission?: string | readonly string[];
  feature?: string;
  params?: z.ZodType;
  querystring?: z.ZodType;
  body?: z.ZodType;
  [key: string]: unknown;
}

export function defineRoute<const S extends RouteSpec>(spec: S): S {
  return spec;
}

export const CREATED_OR_REPLAYED = [201, 200] as const;

export function component<T extends z.ZodType>(_id: string, schema: T, _description?: string): T {
  return schema;
}

export const IdSchema = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
export const InstantSchema = z.iso.datetime({ offset: true });
export const LooseRecord = z.looseObject({});

/** Decimal fields: numbers in and out (Posify's money columns read as numbers). */
const decimal = z.union([z.number(), z.string()]).transform((value) => Number(value));
export const Money = decimal;
export const Rate = decimal;
export const Quantity = decimal;
export const Cost = decimal;
export const MoneyIn = z.coerce.number();
export const RateIn = z.coerce.number();
export const QuantityIn = z.coerce.number();
export const CostIn = z.coerce.number();

export const LIST_LIMIT_DEFAULT = 50;
export const LIST_LIMIT_MAX = 200;
export const CursorSchema = z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/, "Not a cursor");
export const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(LIST_LIMIT_MAX).default(LIST_LIMIT_DEFAULT),
  cursor: CursorSchema.optional(),
});

export function listQuery<S extends z.ZodRawShape>(filters: S) {
  return ListQuery.extend(filters);
}

export function listPage<T extends z.ZodType, E extends z.ZodRawShape = Record<never, never>>(item: T, extra?: E) {
  return z.object({ items: z.array(item), nextCursor: z.string().nullable(), ...((extra ?? {}) as E) });
}

/** BT port wave 6: posmic's `decimalIn(kind, bounds)`, a request number within bounds (the scale is not checked). */
export function decimalIn(_kind: "money" | "rate" | "quantity" | "cost" | "fraction", bounds: { min?: number; gt?: number; max?: number } = {}) {
  let target = z.coerce.number();
  if (bounds.min !== undefined) target = target.min(bounds.min);
  if (bounds.gt !== undefined) target = target.gt(bounds.gt);
  if (bounds.max !== undefined) target = target.max(bounds.max);
  return target;
}
