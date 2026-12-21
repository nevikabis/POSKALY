import type * as z from "zod";
import type * as CC from "@/lib/contracts/wave3/customer-contracts";

/**
 * BT port wave 8: posmic's client was typed by its OpenAPI document, generated from the contracts ported to
 * lib/restaurant/contracts. Here the same contracts type it directly: a call's path (`/api/v1/restaurant/tables/{id}`)
 * finds the contract of that method and path (`/api/v1/restaurant/tables/:id`), and its answer is the response
 * schema's wire shape (`z.output`). A path no contract has reads as `any`.
 */

type Exports = typeof CC;

type Contract = {
  [K in keyof Exports]: Exports[K] extends { readonly method: string; readonly path: string } ? Exports[K] : never;
}[keyof Exports];

/** `/a/:id/b` as the client writes it: `/a/{id}/b`. */
type Braced<P extends string> = P extends `${infer A}:${infer Param}/${infer Rest}`
  ? `${A}{${Param}}/${Braced<Rest>}`
  : P extends `${infer A}:${infer Param}`
    ? `${A}{${Param}}`
    : P;

type Wire<S> = S extends z.ZodType ? z.output<S> : null;

type Found<M extends string, P extends string> = Contract extends infer K
  ? K extends { readonly method: M; readonly path: infer CP extends string }
    ? Braced<CP> extends P
      ? K extends { readonly response: infer S }
        ? Wire<S>
        : null
      : never
    : never
  : never;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type NativeData<M extends string, P extends string> = [Found<M, P>] extends [never] ? any : Found<M, P>;
