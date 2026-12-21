import "server-only";

import { registerContractFeatures } from "@/lib/restaurant/api/router";

// BT port wave 2: posmic's CONTRACT_FEATURES for these modules (packages/contracts/src/features.ts). Posmic's plan features
// `sales.price_lists` and `sales.orders` are shared switches here (lib/port-shims/entitlements.ts maps them); hardware's
// shared features (charges, weigh slips, projects, vehicles, maximum stock), the price floor and trade terms answer 403
// while their Settings switch is off.
registerContractFeatures({
  "priceLists.": "sales.price_lists",
  "salesOrders.": "sales.orders",
  "deliveries.": "sales.orders",
  "salesOrderBackorders.": "sales.orders",
  "cutPieces.": "hardware.cut_pieces",
  "autoParts.": "autoparts.vehicles",
  "autoParts.cores.": "autoparts.cores",
  "autoParts.fleets.": "autoparts.fleets",
  "invoiceCharges.": "charges",
  "weighSlips.": "weights",
  "projects.": "project",
  "vehicles.": "vehicle",
  "maxStock.": "max",
  "pricePolicy.floors.": "prices",
  "tradeTerms.": "tradetype",
});

// Every wave 2 contract route module, registered on import (lib/restaurant/api/router.ts).
import "./price-lists-routes";
import "./sales-orders-routes";
import "./price-policy-routes";
import "./hardware-routes";
import "./trade-terms-routes";
import "./auto-parts-routes";

export {};
