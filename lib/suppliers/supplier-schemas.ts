import * as z from "zod";
import { MAX_PAYMENT_TERMS_DAYS, MAX_TAG_LENGTH, MAX_TAGS, NOTE_BODY_MAX } from "@/lib/parties/contact";
import { PartyAddressBodySchema } from "@/lib/parties/party-schemas";

/** The request bodies and queries of the supplier routes. */

const text = (max: number) => z.string().trim().max(max);

const code = z
  .string()
  .trim()
  .max(20, "A code is at most 20 characters")
  .regex(/^[A-Za-z0-9-]*$/, "A code holds letters, digits and dashes only")
  .transform((value) => value.toUpperCase());

export const SupplierBodySchema = z.object({
  name: z.string().trim().min(1, "Supplier name is required").max(120),
  code: code.optional(),
  contactName: text(120).optional(),
  phone: text(40).optional(),
  email: z.union([z.literal(""), z.string().trim().toLowerCase().email("Enter a valid email address").max(254)]).optional(),
  website: text(300).optional(),
  address: PartyAddressBodySchema.nullable().optional(),
  taxId: text(50).optional(),
  /** G17: a new bill from them starts as reverse charge. */
  reverseCharge: z.boolean().optional(),
  /** G16: the withholding rate a payment to them starts with; null: none. */
  withholdingRateId: z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id").nullable().optional(),
  paymentTermsDays: z
    .number()
    .int("Payment terms are whole days")
    .min(0)
    .max(MAX_PAYMENT_TERMS_DAYS)
    .optional(),
  tags: z.array(z.string().trim().min(1).max(MAX_TAG_LENGTH)).max(MAX_TAGS).optional(),
  isActive: z.boolean().optional(),
  note: text(NOTE_BODY_MAX).optional(),
});
export type SupplierBody = z.infer<typeof SupplierBodySchema>;

/**
 * An edit. `expectedUpdatedAt` is the `updatedAt` the editor's copy was read
 * at: when someone saved in between, the edit is refused (409
 * SUPPLIER_CHANGED) instead of putting their fields back.
 */
export const SupplierPatchSchema = SupplierBodySchema.omit({ note: true })
  .partial()
  .extend({ expectedUpdatedAt: z.iso.datetime({ offset: true }).optional() });
export type SupplierPatch = z.infer<typeof SupplierPatchSchema>;

export const SupplierListQuerySchema = z.object({
  search: text(100).optional(),
  status: z.enum(["all", "active", "archived", "owed"]).optional(),
  tag: text(MAX_TAG_LENGTH).optional(),
  sortBy: z.enum(["createdAt", "name", "payable"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type SupplierListQuery = z.infer<typeof SupplierListQuerySchema>;

export const SupplierSearchQuerySchema = z.object({
  q: z.string().trim().max(100).default(""),
  limit: z.coerce.number().int().min(1).max(25).optional(),
});
