/**
 * Roles review 15: starter permission sets by kind of business, offered by
 * the "New role" dialog as a place to start (Staff → Roles). A starter is not
 * a preset: it makes an ordinary custom role, named and described in the
 * owner's language, which the owner then adjusts. Only kinds of business
 * posify serves today are here; there is no restaurant set, since posify has
 * no tables, kitchen or waiter screens.
 *
 * Client-safe and pure. Every key must be in the catalogue
 * (tests/role-presets-review15.test.ts), and no starter grants a key that does
 * nothing without another it lacks (lib/access/permission-dependencies.ts).
 */

export const STARTER_BUSINESS_TYPES = ["retail", "grocery", "pharmacy", "people", "salon", "clinic", "wholesale", "digital", "electronics", "hotel", "catering", "auto_parts", "gym"] as const;
export type StarterBusinessType = (typeof STARTER_BUSINESS_TYPES)[number];

const TYPE_STARTERS = new Map<string, StarterBusinessType>([
  ["grocery", "grocery"],
  ["pharmacy", "pharmacy"],
  ["salon_clinic", "salon"],
  ["clinic", "clinic"],
  ["wholesale", "wholesale"],
  ["digital_goods", "digital"],
  ["electronics", "electronics"],
  ["electronics_installments", "electronics"],
  ["hotel", "hotel"],
  ["catering", "catering"],
  ["auto_parts", "auto_parts"],
  ["gym", "gym"],
]);

/** Posmic D-845: a hotel is offered its own starters alone: a shop's sales associate or catalogue editor is not its work. */
const OWN_STARTERS_ONLY: ReadonlySet<StarterBusinessType> = new Set(["hotel"]);

/** Offer the shop's own starters and retail, or every group if it has no dedicated starters. */
export function starterTypesFor(industry: string | null | undefined): readonly StarterBusinessType[] {
  const own = TYPE_STARTERS.get(industry ?? "");
  if (own && OWN_STARTERS_ONLY.has(own)) return [own];
  return own ? [own, "retail"] : STARTER_BUSINESS_TYPES;
}

export interface RoleStarter {
  /** Its locale key: `roles.starters.<key>.name` / `.description`. */
  key: string;
  businessType: StarterBusinessType;
  /** English name and description, the fallbacks of the locale files. */
  name: string;
  description: string;
  permissions: readonly string[];
}

/** English labels of the kinds of business: `roles.starters.types.<type>`. */
export const STARTER_BUSINESS_TYPE_LABELS: Record<StarterBusinessType, string> = {
  retail: "Retail shop",
  grocery: "Grocery or supermarket",
  pharmacy: "Pharmacy",
  people: "HR and payroll (any business)",
  // BT port wave 5: the Salon & Spa and Clinic types (memberships.* comes with wave 6).
  salon: "Salon and spa",
  clinic: "Clinic",
  // BT port wave 3: the Wholesale and Digital goods types.
  wholesale: "Wholesale and distribution",
  digital: "Digital goods",
  // Posmic BT T1 Electronics: the electronics shop (and the retired Electronics with installments).
  electronics: "Electronics and mobile",
  // BT port wave 9: the Hotel type.
  hotel: "Hotel or guest house",
  // Catering port (D-805).
  catering: "Catering",
  // Auto parts port.
  auto_parts: "Auto parts",
  // Gym & Club fixes (A3): the gym preset's three roles.
  gym: "Gym or club",
};

const TILL = ["dashboard.view", "pos.access", "pos.open_register", "pos.close_register", "sales.view", "sales.create"] as const;
const CATERING_KEYS = ["catering.view", "catering.manage", "catering.confirm_override", "catering.payments", "catering.cancel", "catering.close", "catering.production", "catering.logistics", "catering.reports"] as const;

export const ROLE_STARTERS: readonly RoleStarter[] = [
  {
    key: "salesAssociate",
    businessType: "retail",
    name: "Sales associate",
    description: "Sells at the till, gives discounts, takes returns and looks up stock and customers.",
    permissions: [
      ...TILL,
      "pos.discount",
      "pos.return",
      "sales.receipt",
      "products.view",
      "inventory.view",
      "customers.view",
      "customers.create",
      "customers.edit",
      "gift_cards.sell",
      "gift_cards.redeem",
      "reports.sales_own",
    ],
  },
  {
    key: "catalogueEditor",
    businessType: "retail",
    name: "Catalogue editor",
    description: "Adds and edits products, imports them from a file, and sees stock. No till and no costs.",
    permissions: ["dashboard.view", "products.view", "products.create", "products.edit", "products.import", "inventory.view", "reports.inventory"],
  },
  {
    key: "checkoutOperator",
    businessType: "grocery",
    name: "Checkout operator",
    description: "Rings up sales at a checkout. Discounts and returns go to the service desk or a supervisor.",
    permissions: [...TILL, "products.view", "customers.view", "gift_cards.redeem", "reports.sales_own"],
  },
  {
    key: "serviceDesk",
    businessType: "grocery",
    name: "Customer service desk",
    description: "Takes returns and payments, sells and takes gift cards, and looks after customers.",
    permissions: [
      ...TILL,
      "pos.return",
      "sales.receipt",
      "products.view",
      "customers.view",
      "customers.create",
      "customers.edit",
      "gift_cards.sell",
      "gift_cards.redeem",
      "reports.sales_own",
    ],
  },
  {
    key: "receivingClerk",
    businessType: "grocery",
    name: "Receiving and shelves",
    description: "Receives deliveries, counts stock and writes off damaged or spoiled goods.",
    permissions: [
      "dashboard.view",
      "products.view",
      "inventory.view",
      "inventory.adjust",
      "inventory.count",
      "purchasing.view",
      "purchasing.receive",
      "suppliers.view",
      "reports.inventory",
    ],
  },
  {
    key: "pharmacist",
    businessType: "pharmacy",
    name: "Pharmacist",
    description: "Sells at the counter, gives discounts and takes returns, and checks stock and batches. Never sells an expired batch.",
    permissions: [
      ...TILL,
      "pos.discount",
      "pos.return",
      "sales.receipt",
      "products.view",
      "inventory.view",
      "inventory.count",
      "customers.view",
      "customers.create",
      "customers.edit",
      "reports.sales_own",
    ],
  },
  {
    key: "pharmacyAssistant",
    businessType: "pharmacy",
    name: "Pharmacy assistant",
    description: "Rings up sales at the counter and looks up products, stock and customers. No discounts or returns.",
    permissions: [...TILL, "products.view", "inventory.view", "customers.view", "customers.create", "reports.sales_own"],
  },
  {
    key: "stockAndExpiry",
    businessType: "pharmacy",
    name: "Stock and expiry checker",
    description: "Receives deliveries, counts stock and keeps an eye on batches near their expiry.",
    permissions: [
      "dashboard.view",
      "products.view",
      "inventory.view",
      "inventory.count",
      "purchasing.view",
      "purchasing.receive",
      "suppliers.view",
      "reports.inventory",
    ],
  },
  // HRM2 (docs/HRM2_PLAN.md §4.19, Q27): the four people roles, as custom roles to adjust.
  {
    key: "hrManager",
    businessType: "people",
    name: "HR manager",
    description: "Runs the people side: files, roster, time, leave, letters, appraisals, training and hiring, and approves pay runs, pay changes and claims.",
    permissions: [
      "dashboard.view",
      "hr.view",
      "hr.manage_employees",
      "hr.view_private",
      "hr.manage_roster",
      "hr.manage_attendance",
      "hr.manage_leave",
      "hr.view_pay",
      "hr.approve_payroll",
      "hr.approve_pay_change",
      "hr.propose_pay_change",
      "hr.manage_letters",
      "hr.manage_appraisals",
      "hr.manage_training",
      "hr.manage_recruitment",
      "hr.approve_claims",
      "reports.hr",
    ],
  },
  {
    key: "hrOfficer",
    businessType: "people",
    name: "HR officer",
    description: "Keeps the files, roster, time and leave, issues letters, records training and runs hiring. Sees no pay.",
    permissions: [
      "dashboard.view",
      "hr.view",
      "hr.manage_employees",
      "hr.view_private",
      "hr.manage_roster",
      "hr.manage_attendance",
      "hr.manage_leave",
      "hr.manage_letters",
      "hr.manage_training",
      "hr.manage_recruitment",
      "reports.hr",
    ],
  },
  {
    key: "payrollOfficer",
    businessType: "people",
    name: "Payroll officer",
    description: "Makes pay runs and bonus runs, keeps tax, provident fund and variable pay, and proposes pay changes. Someone else approves.",
    permissions: [
      "dashboard.view",
      "hr.view",
      "hr.view_pay",
      "hr.run_payroll",
      "hr.give_bonus",
      "hr.manage_statutory",
      "hr.manage_variable_pay",
      "hr.propose_pay_change",
      "reports.hr",
    ],
  },
  {
    key: "teamLead",
    businessType: "people",
    name: "Team lead",
    description: "Opens HR to approve their own team's leave and claims as the team's manager. Give it beside a till role.",
    permissions: ["hr.view"],
  },
  // BT port wave 5: from posmic, without memberships.* (wave 6).
  {
    key: "receptionist",
    businessType: "salon",
    name: "Receptionist",
    description: "Books and moves appointments, checks customers in and takes payment at the desk.",
    // BT T1 (D-752): and the walk-in queue: gives a token and calls it at the desk. BT T2 Clinic (D-755): and every
    // column of the calendar (`appointments.manage`): without it a desk could only touch its own (none), so no check-in.
    permissions: [...TILL, "sales.receipt", "appointments.view", "appointments.book", "appointments.manage", "queue.operate", "products.view", "customers.view", "customers.create", "customers.edit", "reports.sales_own"],
  },
  {
    key: "serviceProvider",
    businessType: "salon",
    name: "Stylist or practitioner",
    description: "Sees their own calendar and the customers they serve. No till and no settings.",
    permissions: ["dashboard.view", "appointments.view", "customers.view", "products.view"],
  },
  // BT T1 (D-752): the salon's manager: the calendar and its settings, packages, the queue, the staff's commission and the reports.
  {
    key: "salonManager",
    businessType: "salon",
    name: "Salon manager",
    description: "Runs the calendar and its settings, the walk-in queue and the till, and sees staff commission and the sales and staff reports.",
    permissions: [
      ...TILL,
      "sales.receipt",
      "appointments.view",
      "appointments.book",
      "appointments.manage",
      "appointments.settings",
     
     
     
      "gift_cards.sell",
      "gift_cards.redeem",
      "queue.operate",
      "queue.manage",
      "products.view",
      "customers.view",
      "customers.create",
      "customers.edit",
      "hr.view",
      "hr.view_pay",
      "reports.sales",
      "reports.staff",
    ],
  },
  // BT T1 Clinic (D-754): the clinic's desk, doctor, nurse, lab and manager. BT T3 (D-756): their clinical rights: the
  // doctor reads and writes the record and orders tests, the nurse reads it and takes vitals, the lab enters and releases
  // results, the desk orders tests (an outside prescription) and bills them, the manager settles the doctors. A role
  // already made from a starter keeps what its owner set.
  {
    key: "clinicReceptionist",
    businessType: "clinic",
    name: "Receptionist",
    description: "Books and moves appointments, gives patients their serial, checks them in and takes payment at the desk.",
    permissions: [...TILL, "sales.receipt", "appointments.view", "appointments.book", "appointments.manage", "queue.operate", "products.view", "customers.view", "customers.create", "customers.edit", "reports.sales_own", "clinic.order_tests"],
  },
  {
    key: "doctor",
    businessType: "clinic",
    name: "Doctor",
    description: "Sees the day's appointments and serials, checks in, starts and completes their own patients, calls the next patient, writes the visit's notes and prescription, orders tests and reads the patient's record. No till and no settings.",
    // CLN-A (D-941): and `appointments.book`: check in, start and complete the patients of their own column (without
    // `appointments.manage` a booking key acts on the person's own column only). They see every appointment of their
    // branches through `clinic.view_records`, read only. Existing shops: migration 20261218010009_cln_doctor_starter.
    permissions: ["dashboard.view", "appointments.view", "appointments.book", "queue.operate", "customers.view", "products.view", "clinic.view_records", "clinic.record_vitals", "clinic.write_notes", "clinic.order_tests"],
  },
  {
    key: "nurse",
    businessType: "clinic",
    name: "Nurse",
    description: "Sees the day's appointments and serials, calls patients in, takes their complaint and vitals and keeps their contact details up to date. No till.",
    permissions: ["dashboard.view", "appointments.view", "queue.operate", "customers.view", "customers.edit", "clinic.view_records", "clinic.record_vitals"],
  },
  {
    key: "labTechnician",
    businessType: "clinic",
    name: "Lab technician",
    description: "Sees the day's appointments and the lab's work list, marks samples collected, enters results and releases them to the patient. No till and no settings.",
    permissions: ["dashboard.view", "appointments.view", "customers.view", "products.view", "clinic.lab_results"],
  },
  {
    key: "clinicManager",
    businessType: "clinic",
    name: "Clinic manager",
    description: "Runs the calendar and its settings, the serial queue and the till, orders tests, settles the doctors' months and sees the sales and staff reports.",
    permissions: [
      ...TILL,
      "sales.receipt",
      "appointments.view",
      "appointments.book",
      "appointments.manage",
      "appointments.settings",
     
     
     
      "queue.operate",
      "queue.manage",
      "products.view",
      "customers.view",
      "customers.create",
      "customers.edit",
      "hr.view",
      "hr.view_pay",
      "reports.sales",
      "reports.staff",
      // BT T3 (D-756): tests ordered at the desk and the doctors' months (never the notes).
      "clinic.order_tests",
      "clinic.settlements",
    ],
  },
  // BT port wave 3 (posmic role-starters): wholesale and digital goods (no rentals.manage: rentals are not ported).
  {
    key: "salesRep",
    businessType: "wholesale",
    name: "Sales representative",
    description: "Takes and confirms sales orders for trade customers and looks up price lists, stock and customers. No till.",
    permissions: ["dashboard.view", "sales.view", "sales_orders.view", "sales_orders.manage", "price_lists.view", "products.view", "inventory.view", "customers.view", "customers.create", "customers.edit"],
  },
  {
    key: "warehousePicker",
    businessType: "wholesale",
    name: "Warehouse picker",
    description: "Sees the orders to pick, delivers them and checks stock. No prices to change and no till.",
    permissions: ["dashboard.view", "sales_orders.view", "sales_orders.deliver", "products.view", "inventory.view", "inventory.count"],
  },
  {
    key: "digitalFulfilment",
    businessType: "digital",
    name: "Fulfilment agent",
    description: "Delivers codes, keys and files for paid orders and fixes the ones that failed.",
    permissions: ["dashboard.view", "sales.view", "digital.fulfil", "products.view", "customers.view"],
  },
  {
    key: "digitalCatalogue",
    businessType: "digital",
    name: "Digital catalogue manager",
    description: "Sets up digital items and code pools, releases held orders and handles supplier claims. No till.",
    permissions: ["dashboard.view", "products.view", "products.create", "products.edit", "digital.manage", "digital.fulfil", "digital.approve", "digital.claims"],
  },
  // Posmic BT T1 Electronics: who sells on installments and takes the payments (approvals and write-offs stay with the manager).
  {
    key: "installmentOfficer",
    businessType: "electronics",
    name: "Installment officer",
    description: "Sells at the till, puts a sale on installments and takes the payments. Approvals and write-offs stay with the manager.",
    permissions: [...TILL, "sales.receipt", "installments.view", "installments.sell", "installments.collect", "products.view", "inventory.view", "customers.view", "customers.create", "customers.edit", "reports.sales_own"],
  },
  // BT port wave 9 (posmic BT H1 to H6): the hotel starters.
  {
    key: "hotelFrontDesk",
    businessType: "hotel",
    name: "Reception",
    description: "Books rooms for their nights, checks guests in and out and takes payment.",
    permissions: [...TILL, "sales.receipt", "appointments.view", "appointments.book", "products.view", "customers.view", "customers.create", "customers.edit", "reports.sales_own", "hotel.view", "hotel.reserve", "hotel.guest_ids", "hotel.front_desk", "hotel.folio", "hotel.deposits"],
  },
  {
    key: "housekeeping",
    businessType: "hotel",
    name: "Housekeeping",
    description: "Sees which rooms are booked and when, works the housekeeping board and logs lost and found.",
    permissions: ["dashboard.view", "appointments.view", "hotel.view", "hotel.housekeeping", "hotel.lost_found"],
  },
  {
    key: "housekeepingSupervisor",
    businessType: "hotel",
    name: "Housekeeping supervisor",
    description: "Runs the housekeeping board, inspects cleaned rooms and keeps the room checklists and lost and found.",
    permissions: ["dashboard.view", "appointments.view", "hotel.view", "hotel.housekeeping", "hotel.lost_found", "hotel.housekeeping_supervise"],
  },
  {
    key: "hotelOutletCashier",
    businessType: "hotel",
    name: "Bar / Restaurant cashier",
    description: "Sells at the bar's or the restaurant's till and charges a guest's room. Sees their own sales, no hotel pages.",
    // Posmic D-841: the till (a room's charge is a tender of the till, open to `pos.access`), the restaurant's tables when the
    // hotel has its restaurant, their own sales; no hotel key, so no booking, guest, bill or room page.
    permissions: [...TILL, "sales.receipt", "reports.sales_own", "restaurant.tables"],
  },
  {
    key: "hotelManager",
    businessType: "hotel",
    name: "Hotel manager",
    description: "Runs the front office: bookings and typed rates, check-in and out, guests' bills and corrections, deposits, housekeeping, agents and the hotel reports. Not the hotel's set-up or its channels.",
    // Posmic D-845: the hotel's day-to-day head below the owner: every `hotel.*` key but `hotel.setup` and `hotel.channels`,
    // the till's drawer and approvals, guests as customers and the sales (a starter grants no staff key: the owner adds it).
    permissions: [
      ...TILL,
      "pos.cash_in_out",
      "pos.discount",
      "pos.void",
      "pos.return",
      "pos.view_expected_cash",
      "pos.approve_variance",
      "sales.receipt",
      "customers.view",
      "customers.create",
      "customers.edit",
      "reports.sales",
      "hotel.view",
      "hotel.reserve",
      "hotel.guest_ids",
      "hotel.rate_override",
      "hotel.front_desk",
      "hotel.folio",
      "hotel.deposits",
      "hotel.housekeeping",
      "hotel.lost_found",
      "hotel.housekeeping_supervise",
      "hotel.reports",
      "hotel.agents",
      "hotel.cash_without_drawer",
      "hotel.bill_corrections",
    ],
  },
  {
    key: "nightAuditor",
    businessType: "hotel",
    name: "Night auditor",
    description: "Works the desk at night: checks the night audit and decides the bookings it sends for review, checks in late arrivals, posts to guests' bills and closes the day's drawer.",
    // Posmic D-845: the night audit runs by itself; a person reads its status, retries a failed run and decides its reviews
    // with `hotel.reserve`. The front desk, the folio and deposits, the hotel reports and the day's sales and money.
    permissions: [...TILL, "sales.receipt", "customers.view", "reports.sales", "reports.finance", "hotel.view", "hotel.reserve", "hotel.front_desk", "hotel.folio", "hotel.deposits", "hotel.reports"],
  },
  // Catering port (posmic BT C1, D-805): the catering starters.
  {
    key: "cateringManager",
    businessType: "catering",
    name: "Catering manager",
    description: "Books catering events with their sessions and menus, quotes and confirms them, takes advances, plans the cooking and equipment, cancels and makes the final bill.",
    permissions: ["dashboard.view", "sales.view", "sales.create", "sales.receipt", "products.view", "customers.view", "customers.create", "customers.edit", "quotations.view", "quotations.create", ...CATERING_KEYS],
  },
  {
    key: "kitchenPlanner",
    businessType: "catering",
    name: "Kitchen planner",
    description: "Sees the catering events and plans their cooking: quantities, the prep sheet and raw materials issued. No money and no bookings.",
    permissions: ["dashboard.view", "catering.view", "catering.production"],
  },
  // Auto parts port (posmic role-starters): the two starters the auto parts preset names.
  {
    key: "partsCounter",
    businessType: "auto_parts",
    name: "Parts counter",
    description: "Sells parts at the counter, gives discounts and takes returns, and looks up stock and customers.",
    permissions: [...TILL, "pos.discount", "pos.return", "sales.receipt", "products.view", "inventory.view", "customers.view", "customers.create", "customers.edit", "reports.sales_own"],
  },
  {
    key: "partsBuyer",
    businessType: "auto_parts",
    name: "Parts buyer",
    description: "Receives deliveries, counts stock and watches what needs reordering.",
    permissions: ["dashboard.view", "products.view", "inventory.view", "inventory.count", "purchasing.view", "purchasing.receive", "suppliers.view", "reports.inventory"],
  },
  // Gym & Club fixes (A3): the gym preset's roles (presets/gym.ts `roles`), made at install from these starters.
  {
    key: "frontDesk",
    businessType: "gym",
    name: "Front desk",
    description: "Checks members in at the gate, sells and renews plans and day passes at the till, books classes and hands out lockers.",
    permissions: [...TILL, "sales.receipt", "customers.view", "customers.create", "customers.edit", "products.view", "memberships.view", "memberships.sell", "appointments.view", "appointments.book", "gym.view", "gym.members", "gym.gate", "gym.lockers", "reports.sales_own"],
  },
  {
    key: "membershipManager",
    businessType: "gym",
    name: "Membership manager",
    description: "Runs the plans and the members: plan changes, pauses, transfers, deposits, family and corporate plans, guests and events, and the membership reports.",
    permissions: [...TILL, "sales.receipt", "customers.view", "customers.create", "customers.edit", "products.view", "memberships.view", "memberships.sell", "memberships.manage", "appointments.view", "appointments.book", "appointments.manage", "gym.view", "gym.members", "gym.money", "gym.club", "gym.gate", "gym.override", "gym.lockers", "gym.facilities", "reports.sales"],
  },
  {
    key: "gymTrainer",
    businessType: "gym",
    name: "Trainer",
    description: "Sees their own members first, records measurements, writes workout and diet plans and runs their classes and personal training sessions. No till.",
    permissions: ["dashboard.view", "customers.view", "memberships.view", "appointments.view", "appointments.book", "gym.view", "gym.fitness"],
  },
];

export function roleStarter(key: string): RoleStarter | null {
  return ROLE_STARTERS.find((starter) => starter.key === key) ?? null;
}

/** A starter's keys the editor may give (nobody grants what they lack), and the ones left out. */
export function starterPermissionsFor(starter: Pick<RoleStarter, "permissions">, holds: (key: string) => boolean): { granted: string[]; withheld: string[] } {
  return {
    granted: starter.permissions.filter(holds),
    withheld: starter.permissions.filter((key) => !holds(key)),
  };
}
