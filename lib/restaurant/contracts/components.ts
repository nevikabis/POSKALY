import * as z from "zod";

/**
 * Schemas named here become `#/components/schemas/<id>` in openapi.json (and
 * named types in the generated clients) instead of being inlined. A schema
 * used as input is emitted as `<id>Input`, as fastify-type-provider-zod
 * names them.
 *
 * This is zod's global registry, the one `.describe()` and `.meta()` write
 * to, so field descriptions reach the document too. An id may be registered
 * once; zod throws on a second schema with the same id.
 */
export const componentRegistry = z.globalRegistry;

/** `schema` registered as the named component `id` (zod's `.meta({ id })`, so a new schema instance). */
export function component<T extends z.ZodType>(id: string, schema: T, description?: string): T {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(id)) {
    throw new Error(`component: "${id}" must be PascalCase letters and digits`);
  }
  return schema.meta(description ? { id, description } : { id }) as T;
}
