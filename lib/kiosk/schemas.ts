import * as z from "zod";
import { locales } from "@/config/i18n.config";
import { KIOSK_KINDS } from "./contracts";

const recordId = z.string().trim().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const categoryIds = z.array(recordId).max(100).transform((ids) => [...new Set(ids)]);

export const KioskCreateSchema = z.object({
  locationId: recordId,
  name: z.string().trim().min(1, "Kiosk name is required").max(100),
  kind: z.enum(KIOSK_KINDS).default("order"),
  categoryIds: categoryIds.default([]),
  defaultLocale: z.enum(locales),
  active: z.boolean().optional(),
});

/** A kiosk never moves branches; past orders and a paired physical device stay meaningful there. */
export const KioskPatchSchema = KioskCreateSchema.omit({ locationId: true }).partial();

const kioskLine = z.object({
  productId: recordId,
  variantId: recordId.optional(),
  qty: z.number().int().min(1).max(99),
}).strict();

/** Public device input: no branch, kiosk, price, discount, tax or customer ID is accepted. */
export const KioskQuoteSchema = z.object({
  lines: z.array(kioskLine).min(1).max(50),
}).strict();

export const KioskOrderSchema = KioskQuoteSchema.extend({
  clientRequestId: z.string().trim().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/, "Not a valid request id"),
  customerName: z.string().trim().min(1).max(40).optional(),
}).strict();

export const KioskPairSchema = z.object({
  code: z.string().trim().min(1).max(32),
}).strict();
