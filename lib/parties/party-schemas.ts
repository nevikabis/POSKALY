import * as z from "zod";
import { isSafeAddressText } from "@/lib/customers/address-text";

/** The request shapes customers and suppliers share. */

const addressText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((value) => isSafeAddressText(value), "This field holds characters it cannot");

/** An address as a form sends it; the services read `country` to its code. */
export const PartyAddressBodySchema = z.object({
  street: addressText(200).optional(),
  apartment: addressText(200).optional(),
  city: addressText(100).optional(),
  state: addressText(100).optional(),
  postalCode: addressText(20).optional(),
  country: z.string().trim().max(60).optional(),
});
