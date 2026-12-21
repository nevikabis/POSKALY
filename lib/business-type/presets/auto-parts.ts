import type { Industry } from "../catalogue";

/**
 * CG3 W4-T11 (Q10 = A): auto parts as retail. BT P Auto Parts (D-777): a part that fits many vehicles under one stock line has its fitment list
 * (`part_fitments`, verified or not) and the till searches by make, model and year; customers' vehicles with odometer and service
 * reminders, core deposits and fleets are the three type-only features `autoparts.vehicles`, `autoparts.cores`,
 * `autoparts.fleets` (on by default, F1: an auto parts shop's alone); the starting values of reminders and core days are
 * core's (auto-parts-settings.ts: 30 days to return a core, a service every 3,000 km or 90 days, reminded 7 days or 300 km ahead).
 */
export const AUTO_PARTS: Industry = {
  key: "auto_parts",
  ready: true,
  name: "Auto parts",
  description: "Spares, oils and accessories for cars and motorbikes.",
  icon: "automotive",
  verticals: ["retail"],
  highlights: ["Find parts by make, model and year", "Customers' vehicles and service reminders", "Core deposits and fleets"],
  preset: {
    categories: [
      { name: "Engine and filters", icon: "automotive" },
      { name: "Brakes and suspension", icon: "tools" },
      { name: "Electrical", icon: "batteries" },
      { name: "Lights and bulbs", icon: "lighting" },
      { name: "Oils and fluids", icon: "fuel" },
      { name: "Tyres and wheels", icon: "bikes" },
      { name: "Accessories", icon: "general" },
    ],
    units: [
      { name: "Set", symbol: "set", decimals: 0 },
      { name: "Pair", symbol: "pr", decimals: 0 },
    ],
    settings: { "inventory.lowStockThreshold": 3, "quotations.enabled": true },
    roleStarters: ["partsCounter", "partsBuyer"],
    // P3E (D-673): saved report views and pinned pages, each written once. 2026-12-12: an auto parts shop no longer gets the
    // make, model and year option templates (a variant per vehicle): a part's fitment list says which vehicles it fits.
    reportViews: [
      { name: "Running low", report: "low-stock", query: { status: "low" } },
      { name: "Quotations by status", report: "quotations", query: { period: "this_month", groupBy: "status" } },
    ],
    navPins: ["pos", "allProducts", "quotations", "lowStock", "returns"],
  },
  // BT A shared (D-774): the shared base on from the start (00-shared spec, prices, F3), never over the owner's choice.
  // 2026-12-12: an auto parts shop also starts with warranty cards (batteries and tyres), which opens Inventory → Warranty claims.
  typeDefaults: ["spec", "prices", "tradetype", "pricelists", "orders", "onaccount", "warranty"],
  // BT port wave 2: the three type-only features (posmic feature-catalogue `autoparts.*`).
  features: ["autoparts.vehicles", "autoparts.cores", "autoparts.fleets"],
};
