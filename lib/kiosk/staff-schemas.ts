import * as z from "zod";

const id = z.string().trim().min(1).max(64);
const cartSessionId = z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/);
const claimToken = z.string().trim().min(32).max(128);

export const KioskClaimBodySchema = z.object({
  registerId: id,
  cartSessionId,
  takeover: z.boolean().optional(),
  takeoverConfirmed: z.boolean().optional(),
}).strict();

export const KioskClaimMutationBodySchema = z.object({
  registerId: id,
  cartSessionId,
  claimToken,
}).strict();

export const KioskCancelBodySchema = KioskClaimMutationBodySchema.extend({
  reason: z.string().trim().min(1).max(500),
}).strict();

/** Fulfilment is a fresh till action, not a continuation of a checkout claim. */
export const KioskFulfillmentBodySchema = z.object({
  registerId: id,
}).strict();
