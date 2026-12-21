import type { Industry } from "../catalogue";

/**
 * CG3 W4-T11 (Q10 = A): a gym or club: memberships sold at the till, classes booked as appointments. BT G Gym & Club (D-779):
 * member records, couple/family/corporate/lifetime plans, transfers, deposits and plan changes (`gym.members`), measurements,
 * workout and diet plans (`gym.fitness`), guests, events, the committee and applications (`gym.club`): three type-only
 * features, on by default (F1: a gym's alone). Its shared defaults (D-751): gift cards and loyalty points on from the start
 * (a gift membership, points on renewals), within the plan, never over the owner's choice.
 */
export const GYM: Industry = {
  key: "gym",
  ready: true,
  name: "Gym or club",
  description: "Memberships and passes, with classes booked on a timetable.",
  icon: "sports",
  verticals: ["services"],
  features: ["gym.members", "gym.fitness", "gym.club", "gym.access"],
  highlights: ["Membership plans and renewals", "Member records, family and corporate plans", "Fitness progress, guests and events"],
  preset: {
    categories: [
      { name: "Memberships", icon: "sports" },
      { name: "Day passes", icon: "offers" },
      { name: "Classes", icon: "health" },
      { name: "Personal training", icon: "services" },
      { name: "Drinks and supplements", icon: "soft-drinks" },
      { name: "Merchandise", icon: "clothing" },
    ],
    units: [
      { name: "Session", symbol: "sess", decimals: 0 },
      { name: "Month", symbol: "mth", decimals: 0 },
    ],
    // Classes start on the half hour and close for booking an hour before; a late cancel keeps nothing unless the owner says.
    settings: {
      "appointments.minNoticeHours": 1,
      "appointments.maxAheadDays": 14,
      "appointments.stepMinutes": 30,
      "appointments.freeCancelHours": 6,
      "appointments.defaultDepositKind": "none",
      "appointments.waitlistEnabled": true,
    },
    roleStarters: ["frontDesk", "membershipManager", "gymTrainer"],
    // P3E (D-673): membership terms the variant manager offers, saved report views and pinned pages, each written once.
    optionTemplates: [{ name: "Term", values: ["1 month", "3 months", "6 months", "12 months"] }],
    reportViews: [{ name: "Sales by product this month", report: "sales-by-product", query: { period: "this_month" } }],
    navPins: ["memberships", "appointmentCalendar", "pos", "allCustomers"],
    // Gym & Club fixes (A3): the three roles, each made once at install from its starter (lib/access/role-starters.ts);
    // a gym installed before gets them from migration 20261218010012_gym_club_defaults.
    roles: ["frontDesk", "membershipManager", "gymTrainer"],
  },
  // BT G Gym & Club (D-779): the shared base on from the start (gift cards, loyalty), within the plan (F3); BT Wave 1 Lane S
  // (D-778): member cards (Tags) and the equipment's maintenance. Gym & Club fixes (A2): store credit as a way to pay (a plan
  // change turns unused days into store credit, which the till must spend), and bKash and Nagad for a shop in Bangladesh
  // (`typeDefaultKeysFor` drops them for another currency).
  typeDefaults: ["gift_cards", "loyalty", "tags", "maintenance", "memberships", "storecredit", "bkash", "nagad"],
};
