import type { Industry } from "../catalogue";

/** CG3 W4-T11 (Q10 = A): a hardware and building-supplies shop: retail with quotations for jobs and long, by-length stock. */
export const HARDWARE: Industry = {
  key: "hardware",
  ready: true,
  name: "Hardware and building supplies",
  description: "Tools, fittings and materials, sold by the piece, the metre or the bag.",
  icon: "hardware",
  verticals: ["retail"],
  highlights: ["Quotations for a job", "Sold by the metre, the bag or the piece", "Trade customers on credit"],
  // BT Lane H Hardware (D-776): the shared features 08-hardware.md wants on from the start (F1, D-751); cut pieces are the
  // type-only feature `hardware.cut_pieces`, on by default for this type alone. BT A shared (D-774): the shared base on from the start
  // too (00-shared spec, prices, F3), never over the owner's choice.
  typeDefaults: ["charges", "vehicle", "max", "weights", "project", "spec", "prices", "tradetype", "pricelists", "orders"],
  // BT port wave 2: the type-only feature (posmic feature-catalogue `hardware.cut_pieces`).
  features: ["hardware.cut_pieces"],
  preset: {
    categories: [
      { name: "Hand and power tools", icon: "tools" },
      { name: "Fixings and fittings", icon: "hardware" },
      { name: "Paint and finishes", icon: "paint" },
      { name: "Electrical and lighting", icon: "lighting" },
      { name: "Plumbing", icon: "cleaning" },
      { name: "Building materials", icon: "general" },
      { name: "Garden", icon: "garden" },
    ],
    units: [
      { name: "Bag", symbol: "bag", decimals: 0 },
      { name: "Roll", symbol: "roll", decimals: 0 },
      { name: "Tin", symbol: "tin", decimals: 0 },
      { name: "Sheet", symbol: "sheet", decimals: 0 },
    ],
    settings: { "quotations.enabled": true, "quotations.validityDays": 14, "inventory.lowStockThreshold": 10 },
    roleStarters: ["hardwareCounter", "hardwareStock"],
    // P3E (D-673): lengths the variant manager offers, saved report views and pinned pages, each written once.
    optionTemplates: [{ name: "Length", values: ["1 m", "2 m", "3 m", "6 m", "12 m"] }],
    reportViews: [
      { name: "Quotations by status", report: "quotations", query: { period: "this_month", groupBy: "status" } },
      { name: "Running low", report: "low-stock", query: { status: "low" } },
    ],
    navPins: ["pos", "quotations", "allProducts", "lowStock", "purchaseOrders"],
  },
};
