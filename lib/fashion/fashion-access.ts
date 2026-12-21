import { tenantHasFeature } from "@/lib/port-shims/features";
import { FASHION_SIZING } from "./size-scale";

/**
 * BT T3 Fashion (D-767): whether the shop is a fashion shop's (the type-only feature `fashion.sizing`, F1): the product
 * and till searches match a style's attributes only then, so a shop that is no longer one neither shows nor finds them.
 */
export function sizingOn(): Promise<boolean> {
  return tenantHasFeature(FASHION_SIZING);
}
