import type { Industry } from "../catalogue";

/**
 * CG3 W4-T11 (Q10 = A): a hotel or guest house as services: rooms are resources, a stay is a booking of nightly slots.
 * BT H1 Hotel (D-781): a stay is now its own record, not an appointment (the appointments' 480-minute limit stays): room
 * types and rooms with their status, reservations by the night for a type or a given room (one room-night row each, so no
 * two stays share a room on a night), the room calendar and availability, the guest register with each guest's stays, and
 * rate plans with weekday, weekend, dated and season prices and meal plans. They are the type-only feature `hotel.pms`
 * (on by default, F1: a hotel's alone), its own menu (Hotel) and its own permissions (`hotel.*`, the Reception and
 * Housekeeping starters hold theirs). The type's starting values are core's (hotel-settings.ts: Thursday and Friday nights
 * at the weekend price, check-in 14:00, check-out 12:00, a child up to 11, a hold kept 24 hours, at most 90 nights).
 * Its shared defaults (BT Wave 1 Lane S, D-778): room keys (Tags) and the rooms' equipment maintenance (a room out of order).
 * The appointment settings below stay for a shop that also books services (a spa, a tour) by the hour.
 */
export const HOTEL: Industry = {
  key: "hotel",
  ready: true,
  name: "Hotel or guest house",
  description: "Rooms booked by the night, with extras and meals sold on the same bill.",
  icon: "bedding",
  verticals: ["services"],
  // BT port wave 9: posmic CONTRACT_FEATURES `hotel.` -> `hotel.pms`, a hotel's alone.
  features: ["hotel.pms"],
  highlights: ["Rooms and a room calendar", "Bookings by the night, by type or room", "Nightly rates and meal plans"],
  preset: {
    categories: [
      // Posmic D-840: the rooms are Hotel → Rooms, never products, so no "Rooms" category, "Night" unit or "Room type" option:
      // sold at the till they would bypass the bookings. "Minibar" is the category the minibar's items must sit in, "Room
      // supplies" the free supplies'. New installs only: a hotel already open keeps what it has.
      { name: "Minibar", icon: "soft-drinks" },
      { name: "Room supplies", icon: "bath" },
      { name: "Meals", icon: "cooking" },
      { name: "Drinks", icon: "soft-drinks" },
      { name: "Laundry", icon: "laundry" },
      { name: "Transfers and tours", icon: "services" },
    ],
    units: [],
    settings: {
      "appointments.enabled": false,
      "pos.memberships": false,
      "pos.kiosk.enabled": false,
      "giftCards.featureEnabled": false,
      "loyalty.enabled": false,
      "quotations.enabled": false,
      "inventory.salesOrders": false,
      "appointments.minNoticeHours": 0,
      "appointments.maxAheadDays": 365,
      "appointments.stepMinutes": 60,
      "appointments.freeCancelHours": 48,
      "appointments.defaultDepositKind": "percent",
      "appointments.defaultDepositValue": 20,
      "appointments.waitlistEnabled": false,
    },
    // BT Wave 3 merge: + H6's Housekeeping supervisor (D-790; every hotel starter is named by its preset).
    // Posmic D-841: + the bar's and the restaurant's cashier. D-845: + the hotel manager and the night auditor.
    roleStarters: ["hotelFrontDesk", "hotelManager", "housekeeping", "housekeepingSupervisor", "hotelOutletCashier", "nightAuditor"],
    // P3E (D-673): saved report views and pinned pages, each written once. Posmic D-847: a hotel's own: the manager's day
    // report and the rooms booked ahead (no "Sales by day"; Posify has no occupancy report in the catalogue).
    reportViews: [
      { name: "Manager's day report", report: "hotel-manager-flash", query: { period: "today" } },
      { name: "Rooms booked ahead (30 days)", report: "hotel-forecast", query: { horizon: "30" } },
    ],
    // BT H1 (D-781): the room calendar first.
    navPins: ["hotelToday", "hotelCalendar", "pos", "allCustomers"],
  },
  typeDefaults: ["tags", "maintenance"],
};
