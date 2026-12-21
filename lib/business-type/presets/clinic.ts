import type { Industry } from "../catalogue";

/**
 * BT T1 Clinic (D-754; docs/business-types/06-clinic.md): a doctor's chamber, a dental clinic or a small diagnostic
 * centre. It runs on the services vertical as Salon & Spa does (appointments, the queue, services sold at the till);
 * what is a clinic's own (a doctor's profile and fees, visit notes, prescriptions, lab orders) comes with later prompts.
 *
 * A new clinic starts with its categories, its five roles (Receptionist, Doctor, Nurse, Lab technician, Clinic
 * manager), a patient serial queue at the reception, and an appointment policy for the day: 10-minute slots, booked
 * the same day up to 30 days ahead, no deposit. A shop the administrator moves here from `salon_clinic` keeps its
 * services, appointments and customers (nothing is rewritten); it gains the roles and the queue it lacks
 * (admin/shop-industry.ts).
 *
 * Clinic port D (posmic CLN-D, D-944): Quotations start off (a clinic quotes no patient; Settings → Quotations and the page leave its
 * menu); bKash and Nagad join Cash and Card as ways to pay (type defaults, never over the shop's own Payments); the saved "Sales by
 * doctor" view reads the sales by the person who gave the service (`sales-by-provider`), not by the cashier.
 */
export const CLINIC: Industry = {
  key: "clinic",
  ready: true,
  name: "Clinic",
  description: "A doctor's chamber, a dental clinic or a small diagnostic centre: appointments and patient serials, by doctor.",
  icon: "medical",
  verticals: ["services"],
  highlights: ["Appointments and walk-in serials side by side", "A calendar by doctor and room", "Consultation, procedure and lab fees at the desk"],
  // BT T2 (D-755): doctors' profiles on Staff and skills (chamber hours, consultation fees, own serial).
  typeDefaults: ["doctor_profiles", "bkash", "nagad"],
  // BT port wave 5: visit records, lab and doctors' settlement are the clinic's own.
  features: ["clinic.records"],
  preset: {
    categories: [
      { name: "Consultation", icon: "medical" },
      { name: "Procedure", icon: "health" },
      // Clinic port D: the catalogue has no flask: Lab test keeps "services", which a clinic's till draws as a flask (no scissors);
      // a vaccine is a medicine (not a baby's), a dentist a doctor (not a shower).
      { name: "Lab test", icon: "services" },
      { name: "Vaccination", icon: "pharmacy" },
      { name: "Dental", icon: "medical" },
      { name: "Medicines & supplies", icon: "pharmacy" },
    ],
    units: [],
    // The appointment policy (Settings → Appointments): patients book for today, in 10-minute slots, up to a month
    // ahead, and pay at the desk (no deposit online).
    settings: {
      "appointments.minNoticeHours": 0,
      "appointments.maxAheadDays": 30,
      "appointments.stepMinutes": 10,
      "appointments.freeCancelHours": 2,
      "appointments.defaultDepositKind": "none",
      "appointments.waitlistEnabled": true,
      // Clinic port D: a clinic sends no quotations.
      "quotations.enabled": false,
    },
    roleStarters: ["clinicReceptionist", "doctor", "nurse", "labTechnician", "clinicManager"],
    // A patient takes a P token at the reception, which calls them in. BT T2 (D-755): a doctor's own serial comes with
    // their profile (Appointments → Staff and skills, "Own serial").
    queue: {
      services: [{ letter: "P", name: "Patient", avgMinutes: 10 }],
      counters: [{ name: "Reception", boardLabel: "1", services: ["P"] }],
    },
    reportViews: [{ name: "Sales by doctor this month", report: "sales-by-provider", query: { period: "this_month" } }],
    navPins: ["appointmentCalendar", "appointmentRequests", "pos", "allCustomers", "appointmentReports"],
    roles: ["clinicReceptionist", "doctor", "nurse", "labTechnician", "clinicManager"],
    // BT T2 Clinic (D-755): offered to the owner (Appointments → Staff and skills), each made only when picked, with a price.
    // A doctor's profile then prices the consultation by visit (new, follow-up, report).
    starterServices: [
      { key: "consultation", name: "Consultation", category: "Consultation", durationMinutes: 10 },
      { key: "dressing", name: "Dressing", category: "Procedure", durationMinutes: 15 },
      { key: "ecg", name: "ECG", category: "Lab test", durationMinutes: 15 },
      { key: "vaccination", name: "Vaccination", category: "Vaccination", durationMinutes: 10 },
    ],
  },
};
