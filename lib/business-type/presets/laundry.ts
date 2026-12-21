import type { Industry } from "../catalogue";

/**
 * CG3 W4-T11 (Q10 = A): a laundry or dry cleaner: each drop-off is a job card with tagged items, priced on intake and paid at
 * pick-up. BT L Laundry (D-780): each garment of a job on its own (number, owner, colour, brand, fabric, service), its route
 * through the departments and their queues, stains and damage, QC with rewash, partial delivery, the minimum order,
 * packages, addresses and preferences, lost or wrong garment complaints, and wash batches with their chemical cost: the two
 * type-only features `laundry.garments` and `laundry.batches` (on by default, F1: a laundry's alone). The routes a laundry
 * starts with are core's (laundry/garments/garment-rules.ts: wash and fold, wash and iron, dry clean, iron only); loyalty
 * points start on (a laundry's customers come back every week).
 */
export const LAUNDRY: Industry = {
  key: "laundry",
  ready: true,
  name: "Laundry and dry cleaning",
  description: "Garments taken in as jobs, tagged, tracked and handed back.",
  icon: "laundry",
  verticals: ["services"],
  features: ["laundry.garments", "laundry.batches"],
  highlights: ["Every garment numbered, with its stains and damage", "Department queues, quality check and rewash", "Wash batches with chemical cost"],
  preset: {
    categories: [
      { name: "Wash and fold", icon: "laundry" },
      { name: "Dry cleaning", icon: "clothing" },
      { name: "Ironing", icon: "household" },
      { name: "Alterations", icon: "services" },
      { name: "Household linen", icon: "bedding" },
    ],
    units: [
      { name: "Garment", symbol: "gmt", decimals: 0 },
      { name: "Load", symbol: "load", decimals: 0 },
    ],
    settings: {},
    // BT L2 (D-783): + the rider (pickups and drop-offs).
    roleStarters: ["laundryIntake", "laundryPress", "laundryRider"],
    // P3E (D-673): the services the variant manager offers, saved report views and pinned pages, each written once.
    optionTemplates: [{ name: "Service", values: ["Wash and fold", "Wash and iron", "Dry clean", "Iron only"] }],
    reportViews: [{ name: "Sales by day this month", report: "sales-by-day", query: { period: "this_month" } }],
    navPins: ["jobBoard", "pos", "allCustomers", "allSales"],
  },
  // BT L Laundry (D-780): loyalty points from the start (00-shared's loyalty switch), never over the owner's choice.
  // BT Wave 1 Lane S (D-778): garment tags (Tags) and the machines' maintenance.
  typeDefaults: ["loyalty", "tags", "maintenance", "jobs"],
};
