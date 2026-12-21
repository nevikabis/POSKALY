import type { Industry } from "../catalogue";

/**
 * CG3 W4-T11 (Q10 = A): appointments with staff and resources; services sold as items.
 *
 * BT T1 (D-752): Salon & Spa (docs/business-types/05-salon-spa.md). The key stays `salon_clinic`, as every key once used
 * does; a clinic gets a type of its own (06-clinic.md), and which one an existing shop takes is the administrator's
 * call. A new salon starts with the trade's eight categories, its Receptionist, Stylist or practitioner and Salon manager
 * roles, a walk-in queue at the front desk, and gift cards and points switched on (its type defaults, within the plan).
 * A shop made before keeps what it has: its categories (Consultations included) are its own rows.
 */
export const SALON_CLINIC: Industry = {
  key: "salon_clinic",
  ready: true,
  name: "Salon & Spa",
  description: "Hair, beauty, massage and grooming: appointments and walk-ins, by staff and room.",
  icon: "beauty",
  verticals: ["services"],
  highlights: ["Bookings and walk-ins side by side", "A calendar by staff and room", "Packages, memberships and staff commission"],
  typeDefaults: ["gift_cards", "loyalty", "memberships"],
  preset: {
    categories: [
      { name: "Hair", icon: "beauty" },
      { name: "Barber", icon: "services" },
      { name: "Skin & Facial", icon: "personal-care" },
      { name: "Nails", icon: "makeup" },
      { name: "Makeup & Bridal", icon: "jewelry" },
      { name: "Massage & Spa", icon: "bath" },
      { name: "Waxing & Threading", icon: "health" },
      { name: "Retail products", icon: "store" },
    ],
    units: [],
    // The appointment policy (Settings → Appointments): a day's notice to cancel for free, a fifth held as a deposit online.
    settings: {
      "appointments.minNoticeHours": 2,
      "appointments.maxAheadDays": 60,
      "appointments.stepMinutes": 15,
      "appointments.freeCancelHours": 24,
      "appointments.defaultDepositKind": "percent",
      "appointments.defaultDepositValue": 20,
      "appointments.waitlistEnabled": true,
    },
    roleStarters: ["receptionist", "serviceProvider", "salonManager"],
    // BT T1 (D-752): a walk-in takes a W token at the front desk, which the receptionist calls.
    queue: {
      services: [{ letter: "W", name: "Walk-in", avgMinutes: 30 }],
      counters: [{ name: "Front desk", boardLabel: "1", services: ["W"] }],
    },
    // P3E (D-673): an option template for its services, saved report views and pinned pages, each written once.
    // BT T1 (D-752): and its three roles, made once.
    optionTemplates: [{ name: "Hair length", values: ["Short", "Medium", "Long"] }],
    reportViews: [{ name: "Sales by staff this month", report: "sales-by-staff", query: { period: "this_month" } }],
    navPins: ["appointmentCalendar", "appointmentRequests", "pos", "memberships", "appointmentReports"],
    roles: ["receptionist", "serviceProvider", "salonManager"],
    // BT T2 (D-753): offered to the owner after sign-up (Appointments → Services), each made only when picked, with a price.
    starterServices: [
      { key: "haircut", name: "Haircut", category: "Hair", durationMinutes: 30 },
      { key: "facial", name: "Facial", category: "Skin & Facial", durationMinutes: 60 },
      { key: "manicure", name: "Manicure", category: "Nails", durationMinutes: 45 },
    ],
  },
};
