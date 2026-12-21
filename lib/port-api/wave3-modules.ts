import "server-only";

import { registerContractFeatures } from "@/lib/restaurant/api/router";

// BT port wave 3: posmic's CONTRACT_FEATURES for these modules (packages/contracts/src/features.ts). Posmic's plan features
// `digital.goods` and `crm.b2b_portal` are shared switches here (lib/port-shims/entitlements.ts maps them); the dealer
// network, supplier schemes and the digital review rule are type-only. Minimum orders, the credit hold, notes and
// requisitions check their own Settings switch in core.
registerContractFeatures({
  "digital.products.": "digital.goods",
  "digital.pools.": "digital.goods",
  "digital.fulfilments.": "digital.goods",
  "digital.public.": "digital.goods",
  "digital.margin.": "digital.goods",
  "digital.review.": "digital.review",
  "b2b.": "crm.b2b_portal",
  "b2bPortal.": "crm.b2b_portal",
  "wholesaleNetwork.": "wholesale.network",
  "wholesaleSchemes.": "wholesale.schemes",
});

// Every wave 3 contract route module, registered on import (lib/restaurant/api/router.ts).
import "./b2b-routes";
import "./digital-routes";
import "./requisitions-routes";
import "./wholesale-credit-routes";
import "./wholesale-network-routes";
import "./wholesale-schemes-routes";
import "./customer-contracts-routes";

export {};

/** The contracts a public catch-all serves (no sign-in): the B2B portal and the digital download link. */
export function isPublicWave3Contract(id: string): boolean {
  return id.startsWith("b2bPortal.") || id.startsWith("digital.public.");
}
