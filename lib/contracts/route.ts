import type * as z from "zod";

/**
 * BT port shim for posmic's contracts/route: a route contract as data. Posify serves it from
 * `app/api/<area>/[[...path]]/route.ts` through `contractRouter` (./next-router.ts); posmic's `/api/v1/` prefix is
 * served at `/api/`.
 */

export type ContractMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface RouteSpec {
  id: string;
  method: ContractMethod;
  path: string;
  auth?: readonly string[];
  permission?: string | readonly string[];
  rateLimit?: { action: string; preset: string };
  tags?: readonly string[];
  params?: z.ZodType;
  querystring?: z.ZodType;
  body?: z.ZodType;
  response?: z.ZodType;
  summary?: string;
  description?: string;
  [key: string]: unknown;
}

export type RouteContract<S extends RouteSpec = RouteSpec> = S;
export type AnyRouteContract = RouteSpec;

/** A create that may be a replay: 201 the first time, 200 with the first answer for the same key (BT port wave 4). */
export const CREATED_OR_REPLAYED = [201, 200] as const;

export function defineRoute<const S extends RouteSpec>(spec: S): RouteContract<S> {
  return spec;
}
