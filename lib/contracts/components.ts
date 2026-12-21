import type * as z from "zod";

/** BT port shim for posmic's contracts/components: a named schema (the OpenAPI id is not used in Posify). */
export function component<T extends z.ZodType>(_id: string, schema: T, _description?: string): T {
  return schema;
}
