import type { Industry } from "../catalogue";

/**
 * BT C1 Catering (D-805; docs/business-types/19-catering.md): a caterer, a wedding and event kitchen. It runs on the restaurant
 * vertical (its menu, recipes and kitchen stations) and carries the `catering` module with every plan (D-797's `typeModules`):
 * events with several sessions, menu packages priced per guest, quotations tied to the event, advances in instalments, the
 * cooking plan, equipment and the final bill. A restaurant or a hotel adds the same module on its own (an opt-in module a plan
 * or an administrator switches on).
 *
 * A new caterer starts with its food categories and a "Packages" category for the packages' bill items, the units a caterer
 * counts in (a guest, a deg), quotations on, a kitchen station for the food, two sample packages with their sections (no
 * dishes: those are the caterer's own products), its two roles (Catering manager, Kitchen planner) and the calendar and
 * events pinned. The shared features it starts with on (F1): customer projects (each event's profit), invoice charges
 * (transport, broken equipment), delivery vehicles and purchase requisitions.
 */
export const CATERING: Industry = {
  key: "catering",
  ready: true,
  // Posmic D-853 (owner, 2026-12-08): catering is a restaurant's add-on, not a business type of its own: no new shop is a caterer.
  retired: true,
  name: "Catering",
  description: "Weddings, parties and office events cooked and served away: bookings with several sessions, menu packages per guest, advances and the final bill.",
  icon: "cooking",
  verticals: ["restaurant"],
  // Catering port: posmic's `catering` module (CONTRACT_FEATURES catering., catering.money., catering.reports. -> catering.events;
  // catering.production.; catering.logistics.) is type-only here: a catering shop's alone (a restaurant or hotel add-on is a Stub).
  features: ["catering.events", "catering.production", "catering.logistics"],
  highlights: ["Bookings with holud, wedding and reception sessions", "Menu packages priced per guest, with choices", "Advances in instalments and one final bill"],
  typeDefaults: ["project", "charges", "vehicle", "requisition"],
  preset: {
    categories: [
      { name: "Rice and polao", icon: "grains" },
      { name: "Meat", icon: "meat" },
      { name: "Fish", icon: "fish" },
      { name: "Kebab", icon: "fast-food" },
      { name: "Sweets", icon: "sweets" },
      { name: "Drinks", icon: "soft-drinks" },
      { name: "Packages", icon: "party" },
    ],
    units: [
      { name: "Guest", symbol: "guest", decimals: 0 },
      { name: "Deg", symbol: "deg", decimals: 0 },
    ],
    settings: { "quotations.enabled": true, "quotations.validityDays": 15 },
    restaurant: {
      floors: [],
      stations: [{ name: "Kitchen", output: "screen", isDefault: true, categories: ["Rice and polao", "Meat", "Fish", "Kebab", "Sweets"] }],
      modifierGroups: [],
    },
    // BT C1 (D-805): two packages to start from, their sections only (core/catering/packages/package-preset.ts).
    catering: {
      packages: [
        {
          name: "Wedding standard",
          pricePerGuest: 650,
          minGuests: 100,
          sections: [
            { name: "Rice", minChoose: 1, maxChoose: 1 },
            { name: "Curry", minChoose: 2, maxChoose: 2 },
            { name: "Kebab", minChoose: 0, maxChoose: 1 },
            { name: "Dessert", minChoose: 1, maxChoose: 1 },
            { name: "Drinks", minChoose: 1, maxChoose: 2 },
          ],
        },
        {
          name: "Office lunch box",
          pricePerGuest: 280,
          minGuests: 20,
          sections: [
            { name: "Rice", minChoose: 1, maxChoose: 1 },
            { name: "Curry", minChoose: 1, maxChoose: 1 },
            { name: "Dessert", minChoose: 0, maxChoose: 1 },
          ],
        },
      ],
    },
    roleStarters: ["cateringManager", "kitchenPlanner"],
    roles: ["cateringManager", "kitchenPlanner"],
    reportViews: [{ name: "Sales by day this month", report: "sales-by-day", query: { period: "this_month" } }],
    navPins: ["cateringCalendar", "cateringEvents", "quotations", "allCustomers"],
  },
};
