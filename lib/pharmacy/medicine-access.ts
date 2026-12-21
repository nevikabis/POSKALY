import { tenantHasFeature } from "@/lib/port-shims/features";
import { featureRefusal } from "@/lib/port-shims/features";

/**
 * BT T1 Pharmacy (D-757): the plan feature that carries the medicine master. Type-only (F1, D-751): on for a pharmacy's
 * shop and no other, whatever the plan says. The API's gate refuses its routes (`pharmacy.` contracts, 403
 * MODULE_DISABLED); the product searches and the till read medicines only while it is on, so a shop that is no longer a
 * pharmacy neither shows nor matches what it typed as one.
 */

export const PHARMACY_FEATURE = "pharmacy.medicines";

export async function medicinesOn(): Promise<boolean> {
  return tenantHasFeature(PHARMACY_FEATURE);
}

export async function assertMedicinesOn(): Promise<void> {
  if (!(await medicinesOn())) throw featureRefusal(PHARMACY_FEATURE);
}
