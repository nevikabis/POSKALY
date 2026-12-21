import * as z from "zod";
import { isValidTimeZone } from "@/lib/dates/business-time";

/**
 * The request bodies of the branch and register routes. The models refuse
 * the same bounds; these answer first, field by field, so the forms can say
 * which field is wrong.
 */

const code = z
  .string()
  .trim()
  .max(10, "A code is at most 10 characters")
  .regex(/^[A-Za-z0-9-]*$/, "A code holds letters, digits and dashes only")
  .transform((value) => value.toUpperCase());

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const text = (max: number) => z.string().trim().max(max);

export const LocationBodySchema = z.object({
  name: z.string().trim().min(1, "Branch name is required").max(100),
  code: code.optional(),
  address: text(500).optional(),
  phone: text(40).optional(),
  email: z.union([z.literal(""), z.string().trim().toLowerCase().email().max(254)]).optional(),
  receiptHeader: text(500).optional(),
  receiptFooter: text(500).optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sellsAtCounter: z.boolean().optional(),
  stocksInventory: z.boolean().optional(),
  /** Kiosk mode: the branch whose stock this one sells (only when it holds none); null clears it. */
  stockFromLocationId: recordId.nullable().optional(),
  acceptsReturns: z.boolean().optional(),
  defaultTaxGroupId: recordId.nullable().optional(),
  /** G1: the branch's own tax registration number (a GSTIN per state); "" prints the business's. */
  taxRegistrationNumber: text(50).optional(),
  /** Roles review 12: this branch's clock for staff sign-in hours; "" is the business's. */
  timezone: z.union([z.literal(""), z.string().trim().max(64).refine(isValidTimeZone, "Pick a time zone from the list")]).optional(),
  notes: text(1000).optional(),
});

export const LocationPatchSchema = LocationBodySchema.partial();

export const RegisterBodySchema = z.object({
  locationId: recordId,
  name: z.string().trim().min(1, "Register name is required").max(100),
  code: code.refine((value) => value.length > 0, "Register code is required"),
  receiptPrefix: code.optional(),
  printerProfile: text(100).optional(),
  drawerKick: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

export const RegisterPatchSchema = RegisterBodySchema.partial();

/** The list query of both routes: one branch, and whether switched-off rows come too. */
export const ListQuerySchema = z.object({
  locationId: recordId.optional(),
  includeInactive: z.enum(["true", "false"]).optional(),
});
