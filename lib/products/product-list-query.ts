import * as z from "zod";
import { resolveDateFilter } from "@/lib/dates/date-filter";
import { PRODUCT_KINDS, PRODUCT_STATUSES } from "@/lib/products/product-kinds";
import type { ProductListQuery } from "@/lib/products/product-service";

/**
 * The product list's query string, parsed the same way by the API route and
 * the page's server component (`parsePageQuery`), so the two cannot drift
 * into different answers for one URL. `date` is the period picker's value
 * (lib/dates/date-filter.ts): a preset id or two days joined by `_`.
 */
export const ProductListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  status: z.enum([...PRODUCT_STATUSES, "all"]).optional(),
  kind: z.enum(PRODUCT_KINDS).optional(),
  categoryId: z.string().regex(/^[a-f0-9]{24}$/i).optional(),
  brandId: z.string().regex(/^[a-f0-9]{24}$/i).optional(),
  taxGroupId: z.string().regex(/^[a-f0-9]{24}$/i).optional(),
  stock: z.enum(["in", "out"]).optional(),
  date: z.string().max(40).optional(),
  sortBy: z.string().max(40).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
  // Posmic D-836: a pharmacy's medicine filters.
  prescription: z.enum(["yes", "no"]).optional(),
  dosageForm: z.string().trim().max(40).optional(),
  medicineStorage: z.string().trim().max(40).optional(),
  // Posmic D-835: an electronics shop's filters by its specification (RAM, storage, network).
  ramGb: z.coerce.number().positive().max(100000).optional(),
  storageGb: z.coerce.number().positive().max(1000000).optional(),
  network: z.string().trim().max(40).optional(),
  // Posmic D-835: an auto parts shop's filters by its specification (part condition, viscosity).
  partCondition: z.string().trim().max(40).optional(),
  viscosity: z.string().trim().max(40).optional(),
});

export type ProductListQueryInput = z.infer<typeof ProductListQuerySchema>;

/** The parsed query as the service reads it. */
export function toProductListQuery(input: ProductListQueryInput, now = new Date()): ProductListQuery {
  const range = resolveDateFilter(input.date, now);
  return {
    page: input.page,
    limit: input.limit,
    search: input.search || null,
    status: input.status ?? null,
    kind: input.kind ?? null,
    categoryId: input.categoryId ?? null,
    brandId: input.brandId ?? null,
    taxGroupId: input.taxGroupId ?? null,
    stock: input.stock ?? null,
    from: range?.from ?? null,
    to: range?.to ?? null,
    sortBy: input.sortBy ?? null,
    sortOrder: input.sortOrder,
    prescription: input.prescription ?? null,
    dosageForm: input.dosageForm || null,
    medicineStorage: input.medicineStorage || null,
    ramGb: input.ramGb ?? null,
    storageGb: input.storageGb ?? null,
    network: input.network || null,
    partCondition: input.partCondition || null,
    viscosity: input.viscosity || null,
  };
}
