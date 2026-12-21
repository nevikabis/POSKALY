import type { Industry } from "../catalogue";

/** CG3 W4-T11 (Q10 = A): codes, keys, files and rentals delivered after payment. The item kinds and pools are the owner's to make. */
export const DIGITAL_GOODS: Industry = {
  key: "digital_goods",
  ready: true,
  name: "Digital goods",
  description: "Gift codes, licence keys, downloads and rentals, delivered after payment.",
  icon: "games",
  verticals: ["digital"],
  // BT port wave 3: the review hold, daily limits, blocks, replacements and supplier claims are a digital goods shop's own.
  features: ["digital.review"],
  typeDefaults: ["digital"],
  highlights: ["Codes and files delivered on payment", "Rentals with a return date", "Fulfilment log and alerts"],
  preset: {
    categories: [
      { name: "Gift cards and top-ups", icon: "gifts" },
      { name: "Software and licences", icon: "computers" },
      { name: "Games", icon: "games" },
      { name: "Books and media", icon: "books" },
      { name: "Rentals", icon: "services" },
    ],
    units: [],
    // Nothing to count on a shelf: the low-stock alert is for code pools, which carry their own level.
    settings: { "inventory.lowStockThreshold": 5 },
    roleStarters: ["digitalFulfilment", "digitalCatalogue"],
    // P3E (D-673): an option template for its items, saved report views and pinned pages, each written once.
    optionTemplates: [{ name: "Validity", values: ["1 month", "3 months", "6 months", "12 months"] }],
    reportViews: [{ name: "Online payments by status", report: "online-payments", query: { period: "last_30_days", groupBy: "status" } }],
    navPins: ["digitalGoods", "allSales", "onlinePayments", "subscriptionSubscribers"],
  },
};
