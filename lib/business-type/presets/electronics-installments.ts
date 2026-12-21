import type { Industry } from "../catalogue";
import { DEVICE_COLOUR, STORAGE } from "./option-sets";

/** CG3 W4-T11 (Q10 = A): the electronics shop that also sells on installments (plan feature `sales.installments`, not a vertical). */
export const ELECTRONICS_INSTALLMENTS: Industry = {
  key: "electronics_installments",
  ready: true,
  // 2026-12-10: no longer offered to a new shop; Electronics and mobile turns installments on in Settings → POS (the shared
  // `installments` switch, type-defaults.ts). A shop already of this type keeps installments by its type.
  retired: true,
  name: "Electronics with installments",
  description: "Phones, computers and appliances, sold for cash or paid in instalments.",
  icon: "phones",
  verticals: ["retail"],
  // BT port wave 4: the electronics devices, and installments (application, schedule, collection, payoff), type-only.
  features: ["electronics.devices", "installments"],
  highlights: ["Contracts with a payment schedule", "Serial numbers tracked in stock", "Deposits and late reminders"],
  preset: {
    categories: [
      { name: "Phones", icon: "phones" },
      { name: "Computers", icon: "computers" },
      { name: "TV and audio", icon: "tv" },
      { name: "Appliances", icon: "appliances" },
      { name: "Furniture", icon: "furniture" },
      { name: "Accessories", icon: "cables" },
    ],
    units: [],
    // A deposit is how an installment contract starts; a model is stocked a few at a time.
    settings: { "tenders.allowDeposits": true, "inventory.lowStockThreshold": 2 },
    roleStarters: ["installmentOfficer"],
    // P3E (D-673): storage and colour the variant manager offers, saved report views and pinned pages, each written once.
    optionTemplates: [STORAGE, DEVICE_COLOUR],
    reportViews: [
      { name: "Late contracts", report: "installment-aging", query: { view: "contracts" } },
      { name: "Collections this month", report: "installment-collections", query: { period: "this_month" } },
    ],
    navPins: ["installmentApplications", "installmentContracts", "installmentCollections", "pos", "warrantyClaims"],
  },
  // BT T1 Electronics (D-769): serial numbers, warranty cards and trade-ins on from the start; installments are on by the plan's
  // default for this type (feature-catalogue.ts `typeDefaultOn`).
  // BT T2 Electronics (D-770): models and specifications too.
  typeDefaults: ["serial", "warranty", "tradein", "model", "spec", "crosssell", "jobs"],
};
