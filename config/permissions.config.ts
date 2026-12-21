/**
 * The permission catalogue: every key a role can hold, grouped the way the
 * role editor shows them (PLAN §3.3).
 *
 * Runtime-free so the role matrix UI can render it without pulling anything
 * server-side in. Labels are not here: the UI reads `permissions.<key>` from
 * the locale files, so a group or key added here needs its label added to
 * `locales/en.json` (and the other 17) too.
 *
 * Append-only by convention: a session that owns a domain adds its keys to
 * the group below (or a new group) and extends the preset roles; nothing
 * renames or removes a key, since stored roles name them.
 */

export interface PermissionGroup {
  /** The group's key: the first segment of every permission in it. */
  key: string;
  permissions: readonly string[];
}

export const PERMISSION_GROUPS: readonly PermissionGroup[] = [
  { key: "dashboard", permissions: ["dashboard.view"] },
  {
    key: "pos",
    permissions: [
      "pos.access",
      "pos.open_register",
      "pos.close_register",
      "pos.cash_in_out",
      "pos.discount",
      // docs/COMBO_PLAN.md D3/P12: a discount on top of a combo's own price, and a sale discount
      // shared onto a combo's lines. Off by default: no preset holds it but the administrator.
      "pos.combo_discount",
      // G6 (2026-10-26 tax review): sell tax-free on request, asked for only when Settings → Tax says so
      // (otherwise whoever may discount may).
      "pos.tax_exempt",
      "pos.price_override",
      // BT port wave 2 (posmic BT A shared): sell under a product's price floor.
      "pos.below_floor",
      "pos.void",
      "pos.return",
      "pos.credit_sale",
      // Kiosk queue actions run under the actual switched POS operator.
      "pos.kiosk_orders",
      // Shift R4: see what a drawer should hold while counting it (with Settings → POS "Blind close"),
      // and approve a close whose count is off past the limit.
      "pos.view_expected_cash",
      "pos.approve_variance",
      // G11: sell from a batch past its expiry when nothing else is left ("sell anyway").
      "pos.sell_expired",
      // BT port wave 4: take an item in part payment of a sale (the trade_in tender).
      "pos.trade_in",
    ],
  },
  {
    key: "sales",
    permissions: [
      "sales.view",
      "sales.create",
      "sales.edit",
      "sales.delete",
      "sales.receipt",
      // Branch scope audit G5: a payment taken here may pay a sale another branch made
      // (the money stays in this branch's drawer). Off by default; no preset holds it.
      "sales.receipt_any_branch",
      // BT port wave 3 (posmic BT W1 Wholesale): sell under a customer's minimum order, with a reason.
      "sales.moq_override",
    ],
  },
  {
    // docs/QUOTATION_PLAN.md P16: price offers before a sale. Seeing them; making,
    // changing, sending, writing down the customer's answer and giving more days;
    // turning one into a sale (with sales.create); cancelling one.
    key: "quotations",
    permissions: ["quotations.view", "quotations.create", "quotations.convert", "quotations.cancel"],
  },
  // Restaurant (docs/port-v1.1/PLAN.md D2, D4): taking and changing tabs at the tables, the kitchen display, and setting up
  // floors, tables, modifiers and kitchen stations. Not settings.restaurant: switching the module on is the owner's.
  // The service charge, tips and deliveries have no keys: they are not in 1.1.
  {
    key: "restaurant",
    permissions: ["restaurant.tables", "restaurant.kitchen", "restaurant.manage", /* --- rst-t4 --- */ "restaurant.deliver"],
  },
  {
    key: "products",
    permissions: [
      "products.view",
      "products.create",
      "products.edit",
      "products.delete",
      "products.view_cost",
      "products.import",
    ],
  },
  {
    key: "inventory",
    permissions: [
      "inventory.view",
      "inventory.adjust",
      "inventory.transfer",
      "inventory.count",
      "inventory.approve",
      // BT port wave 4: warranty claims (take in, send to a supplier, repair, replace, refund, reject).
      "inventory.warranty",
      // BT port wave 6: issue and print tags; maintenance tickets, planned service and downtime on the fixed assets.
      "inventory.tags",
      "inventory.maintenance",
    ],
  },
  {
    key: "purchasing",
    permissions: [
      "purchasing.view",
      "purchasing.create",
      "purchasing.approve",
      "purchasing.receive",
      "purchasing.bill",
      "purchasing.pay",
      "purchasing.return",
      // BT port wave 3 (posmic BT W3 Wholesale): approve a branch's purchase requisition (not one's own).
      "purchasing.approve_requisition",
    ],
  },
  {
    key: "customers",
    permissions: [
      "customers.view",
      "customers.create",
      "customers.edit",
      "customers.delete",
      "customers.import",
      // M3: credit limits, tax exemption and store credit given or taken off
      // by hand. Money and tax, so apart from editing a customer.
      "customers.manage_credit",
      // BT port wave 3 (posmic BT W2 Wholesale, CG-43): lift a credit hold with a reason; B2B contract prices.
      "customers.credit_hold_override",
      "customers.contracts",
      // BT port wave 3 (posmic COM-B2): invite a company's buyers to the B2B portal, set their limits, answer their quote requests.
      "b2b.manage",
    ],
  },
  {
    key: "suppliers",
    permissions: [
      "suppliers.view",
      "suppliers.create",
      "suppliers.edit",
      "suppliers.delete",
      "suppliers.import",
      // What the business owes them, all branches together: money, so apart
      // from seeing the supplier (a stock keeper sees suppliers, not this).
      "suppliers.view_balance",
    ],
  },
  {
    key: "accounting",
    permissions: [
      "accounting.view",
      "accounting.journal",
      "accounting.manage_accounts",
      "accounting.close_period",
      "accounting.expenses",
      // G2: money moved between the business's cash and bank accounts.
      "accounting.transfers",
      // Undoing money, kept apart from recording it (separation of duties,
      // owner 2026-10-19): a customer receipt or a supplier payment undone (a
      // bounced cheque), goods received reversed, a bill voided; and (Money
      // review gap 1) an expense voided, its payment undone or its money
      // edited (date, amount, category, branch, paid from), a fund transfer
      // reversed. Accountant and Administrator; not a Manager.
      "accounting.reverse",
      // Money review gap 1: write off what a customer owes (a bad debt, a settlement discount).
      "accounting.write_off",
    ],
  },
  {
    key: "reports",
    permissions: [
      "reports.sales",
      "reports.inventory",
      "reports.purchasing",
      "reports.finance",
      "reports.tax",
      "reports.staff",
      // Sales History G14: a cashier's own figures only — their sales, the
      // money they took, the drawers they opened. `reports.sales` sees everyone.
      "reports.sales_own",
      // HRM P5: the HR reports (attendance, leave, headcount; the pay ones also need hr.view_pay).
      "reports.hr",
    ],
  },
  // L1: loyalty points and gift cards (PLAN §4.3-ক).
  { key: "loyalty", permissions: ["loyalty.manage", "loyalty.adjust"] },
  {
    key: "gift_cards",
    permissions: [
      "gift_cards.sell",
      "gift_cards.redeem",
      "gift_cards.void",
      "gift_cards.manage",
      // R2: stop a lost or stolen card, spent or not, and let it be spent again.
      "gift_cards.block",
      // R3: show a card's code and give it a new PIN — whoever holds both holds the card,
      // so apart from gift_cards.manage. Administrator only by default; the owner may give it.
      "gift_cards.reveal",
      // R6: a card given with nothing paid (an expense), and the cards a business already
      // owed brought in from a file (an opening balance). Administrator only by default.
      "gift_cards.issue",
      "gift_cards.import",
    ],
  },
  {
    // CRM (docs/CRM_PLAN.md P21): messages and offers to customers. Seeing
    // campaigns, results and templates; sending (one customer or many,
    // scheduling, cancelling); the templates, segments, automations and
    // Settings → Marketing; and coupons (Phase 5). Changing a customer's
    // consent is `customers.edit`. CRM 2 P42: the automatic offers
    // (Marketing → Promotions), the owner's, as coupons.
    key: "marketing",
    permissions: ["marketing.view", "marketing.send", "marketing.manage", "marketing.coupons", "marketing.promotions"],
  },
  {
    key: "staff",
    permissions: [
      // Retired by roles review 19: split into the six keys below. Kept because
      // stored roles and old Activity log entries name it; it grants nothing
      // itself and a role holding it reads as holding all six
      // (`expandPermissionKeys`, and `pnpm db:migrate staff-permission-split`).
      "staff.manage_users",
      "staff.manage_roles",
      // Roles review 19: managing people, one action per key.
      "staff.view",
      "staff.create",
      // Name, job title, phone, pay, branches, registers, roles, till roles, notes.
      "staff.edit",
      // Suspend and reactivate, and when their access ends or a sign-in-hours extension.
      "staff.suspend",
      "staff.delete",
      // Set or clear someone else's register PIN.
      "staff.set_pin",
    ],
  },
  {
    // HRM (docs/HRM_PLAN.md P5): the employees, their time, roster, leave and pay. Every key needs
    // hr.view. Three tiers of data (P4): the work file is hr.view's; date of birth, address, ID and
    // documents hr.view_private's; pay, bank and tax id hr.view_pay's. Never in the Read-only preset.
    key: "hr",
    permissions: [
      "hr.view",
      "hr.manage_employees",
      "hr.view_private",
      "hr.manage_roster",
      "hr.manage_attendance",
      "hr.manage_leave",
      "hr.view_pay",
      "hr.run_payroll",
      // HRM2 (docs/HRM2_PLAN.md §4.19): one key per job, so making a pay run and approving it can
      // sit with two people. Forgiving a late day is hr.manage_attendance's, open shifts and
      // availability hr.manage_roster's, probation decisions hr.manage_employees'.
      "hr.approve_payroll",
      "hr.give_bonus",
      "hr.manage_statutory",
      "hr.manage_variable_pay",
      "hr.propose_pay_change",
      "hr.approve_pay_change",
      "hr.manage_letters",
      "hr.manage_appraisals",
      "hr.manage_training",
      "hr.manage_recruitment",
      "hr.approve_claims",
    ],
  },
  // N1: the activity log (who did what, before and after). Administrator only by default.
  { key: "activity", permissions: ["activity.view"] },
  {
    key: "settings",
    permissions: [
      "settings.general",
      "settings.security",
      "settings.storage",
      "settings.email",
      "settings.sms",
      "settings.maintenance",
      "settings.tax",
      // M2: branches and registers (their own screens under Settings), and
      // the selling sections of the settings document.
      "settings.branches",
      "settings.registers",
      "settings.numbering",
      "settings.receipt",
      "settings.tenders",
      "settings.pos",
      // I1: the stock ledger's policies (negative stock, low stock, approvals).
      "settings.inventory",
      // L1: the loyalty programme and gift cards.
      "settings.loyalty",
      "settings.gift_cards",
      // docs/QUOTATION_PLAN.md P15: the switch, the days, the terms, the prices a sale takes.
      "settings.quotations",
      // G1: which accounts take a branch's cash and the bank's money.
      "settings.accounting",
      // N1: which events reach whom, by in-app, email and text.
      "settings.notifications",
      // HRM: the HR switch and its rules (Settings → HR).
      "settings.hr",
      // The restaurant switch and its rules (Settings → Restaurant).
      "settings.restaurant",
    ],
  },
  // BT port wave 5 (posmic CG3 W3-T3, W4-T8, BT T3 Clinic): appointments, the queue, and a clinic's records, lab and
  // doctors' settlement (the clinic type's own feature `clinic.records`).
  { key: "appointments", permissions: ["appointments.view", "appointments.book", "appointments.manage", "appointments.settings"] },
  { key: "queue", permissions: ["queue.operate", "queue.manage"] },
  // BT port wave 2 (posmic CG3 W2-T4, W3-T9, BT A shared): price lists and bulk price changes; sales orders and deliveries.
  { key: "price_lists", permissions: ["price_lists.view", "price_lists.manage", "prices.bulk"] },
  { key: "sales_orders", permissions: ["sales_orders.view", "sales_orders.manage", "sales_orders.deliver"] },
  { key: "clinic", permissions: ["clinic.view_records", "clinic.record_vitals", "clinic.write_notes", "clinic.order_tests", "clinic.lab_results", "clinic.settlements"] },
  // BT port wave 4: repair job cards (the shared switch pos.serviceJobs) and installment selling (electronics_installments).
  { key: "jobs", permissions: ["jobs.view", "jobs.create", "jobs.update", "jobs.manage", "jobs.quote", "jobs.complete"] },
  { key: "installments", permissions: ["installments.view", "installments.sell", "installments.approve", "installments.collect", "installments.reschedule", "installments.write_off"] },
  // BT port wave 3 (posmic CG3 W3-T7, BT T2 and T5 Digital Goods): set up and deliver again, release or refuse a held order,
  // replace a defective code and the supplier claims.
  { key: "digital", permissions: ["digital.manage", "digital.fulfil", "digital.approve", "digital.claims"] },
  // BT port wave 6: memberships and packages (shared switch pos.memberships), the gym type's members, money, fitness, club,
  // committee, gate, lockers and facilities, and the laundry type's QC, claims and riders.
  { key: "memberships", permissions: ["memberships.view", "memberships.sell", "memberships.manage"] },
  { key: "gym", permissions: ["gym.view", "gym.members", "gym.money", "gym.fitness", "gym.club", "gym.committee", "gym.gate", "gym.override", "gym.lockers", "gym.facilities"] },
  { key: "laundry", permissions: ["laundry.qc", "laundry.claims", "laundry.rider"] },
  // BT port wave 9 (posmic BT H1 to H6): a hotel's rooms, bookings, guests and rates, the front desk, folios and deposits,
  // housekeeping, lost and found, PMS reports, travel agents and channel managers (the type-only feature `hotel.pms`).
  { key: "hotel", permissions: ["hotel.view", "hotel.reserve", "hotel.guest_ids", "hotel.rate_override", "hotel.setup", "hotel.front_desk", "hotel.folio", "hotel.deposits", "hotel.housekeeping", "hotel.lost_found", "hotel.reports", "hotel.agents", "hotel.channels", "hotel.housekeeping_supervise", "hotel.cash_without_drawer", "hotel.bill_corrections"] },
  // Catering port (posmic BT C1–C4, D-805–D-808): events, packages, money, production, logistics, reports (type-only feature `catering.events`).
  { key: "catering", permissions: ["catering.view", "catering.manage", "catering.confirm_override", "catering.payments", "catering.cancel", "catering.close", "catering.production", "catering.logistics", "catering.reports"] },
] as const;

/** Every permission key, in catalogue order. */
export const ALL_PERMISSIONS: readonly string[] = PERMISSION_GROUPS.flatMap(
  (group) => group.permissions,
);

const PERMISSION_SET: ReadonlySet<string> = new Set(ALL_PERMISSIONS);

export function isKnownPermission(value: unknown): value is string {
  return typeof value === "string" && PERMISSION_SET.has(value);
}

/**
 * Roles review 19: keys split into finer ones. Each stays in the catalogue
 * (stored roles name it) but grants nothing itself: a role holding it reads
 * as holding what replaced it, so nobody gains or loses access on upgrade,
 * migrated or not. The role editor never shows it and a save drops it.
 */
export const RETIRED_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  "staff.manage_users": ["staff.view", "staff.create", "staff.edit", "staff.suspend", "staff.delete", "staff.set_pin"],
};

export function isRetiredPermission(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(RETIRED_PERMISSIONS, key);
}

/** Every key a role can be given: the catalogue without the retired ones. */
export const GRANTABLE_PERMISSIONS: readonly string[] = ALL_PERMISSIONS.filter((key) => !isRetiredPermission(key));

/**
 * The keys a stored list stands for: known keys only, a retired key replaced
 * by its successors, each once, in catalogue order.
 */
export function expandPermissionKeys(keys: readonly unknown[] | null | undefined): string[] {
  const wanted = new Set<string>();
  for (const key of keys ?? []) {
    if (!isKnownPermission(key)) continue;
    if (isRetiredPermission(key)) for (const successor of RETIRED_PERMISSIONS[key]!) wanted.add(successor);
    else wanted.add(key);
  }
  return GRANTABLE_PERMISSIONS.filter((key) => wanted.has(key));
}

/**
 * Every key of a group: `permissionsOf("pos")` is what a wildcard `pos.*`
 * stands for in a nav entry (lib/navigation/nav.ts).
 */
export function permissionsOf(group: string): readonly string[] {
  return PERMISSION_GROUPS.find((entry) => entry.key === group)?.permissions ?? [];
}

/**
 * The roles every business starts with (`isSystem`): created at install,
 * editable, never deleted. Permissions are listed by key so a key missing
 * from the catalogue above fails `tests/permissions.test.ts` rather than
 * silently granting nothing.
 */
export interface SystemRolePreset {
  slug: string;
  /** English name; the role editor shows the stored name, which the owner may rename. */
  name: string;
  permissions: readonly string[];
}

// Not the retired keys (roles review 19): they grant nothing of their own.
const everything = GRANTABLE_PERMISSIONS;

export const SYSTEM_ROLE_PRESETS: readonly SystemRolePreset[] = [
  { slug: "administrator", name: "Administrator", permissions: everything },
  {
    slug: "manager",
    name: "Manager",
    // BT port: each key once (a wave's single key may also come with its whole group above).
    permissions: [...new Set([
      "dashboard.view",
      // Not pos.combo_discount (D3): a discount on a combo is the owner's to give.
      ...permissionsOf("pos").filter((key) => key !== "pos.combo_discount"),
      ...permissionsOf("sales"),
      // Quotations P16: a manager makes, sends, converts and cancels them.
      ...permissionsOf("quotations"),
      // Restaurant (D4): a manager takes the tables' tabs, works the kitchen and sets the floor up; not
      // settings.restaurant, which switches the module on.
      ...permissionsOf("restaurant"),
      ...permissionsOf("products"),
      ...permissionsOf("inventory"),
      ...permissionsOf("purchasing"),
      ...permissionsOf("customers"),
      ...permissionsOf("suppliers"),
      // L1: points by hand, gift cards sold, taken, voided, blocked (R2) and looked after.
      // Not gift_cards.reveal (R3): a card's code and PIN are the administrator's; nor
      // gift_cards.issue or gift_cards.import (R6): cards with nothing paid for them.
      ...permissionsOf("loyalty"),
      ...permissionsOf("gift_cards").filter((key) => !["gift_cards.reveal", "gift_cards.issue", "gift_cards.import"].includes(key)),
      // CRM P21: a manager sees and sends; the templates, segments, automations,
      // the limits and coupons are the owner's.
      "marketing.view",
      "marketing.send",
      "accounting.view",
      "accounting.expenses",
      // G2: a manager banks the day's cash.
      "accounting.transfers",
      ...permissionsOf("reports"),
      // BT port wave 5: appointments, the queue, tests ordered at the desk and the doctors' months (not the clinical notes).
      ...permissionsOf("appointments"),
      ...permissionsOf("queue"),
      // BT port wave 2: price lists, sales orders and selling under the floor.
      ...permissionsOf("price_lists"),
      ...permissionsOf("sales_orders"),
      "pos.below_floor",
      "clinic.order_tests",
      "clinic.settlements",
      // BT port wave 4: the service counter, installments (not write-offs), trade-ins and warranty claims.
      ...permissionsOf("jobs"),
      "installments.view",
      "installments.sell",
      "installments.approve",
      "installments.collect",
      "installments.reschedule",
      "pos.trade_in",
      "inventory.warranty",
      // BT port wave 3: digital goods, the credit hold and minimum order overrides, requisition approval, contracts.
      ...permissionsOf("digital"),
      "customers.credit_hold_override",
      "sales.moq_override",
      "purchasing.approve_requisition",
      "customers.contracts",
      "b2b.manage",
      // BT port wave 6: tags and equipment maintenance, memberships, the gym (not the committee) and the laundry's QC and claims.
      "inventory.tags",
      "inventory.maintenance",
      ...permissionsOf("memberships"),
      ...permissionsOf("gym").filter((key) => key !== "gym.committee"),
      "laundry.qc",
      "laundry.claims",
      // BT port wave 9: the hotel's every key.
      ...permissionsOf("hotel"),
      // Catering port: every catering key.
      ...permissionsOf("catering"),
      // Roles review 19: what "staff.manage_users" was, as its own keys.
      "staff.view",
      "staff.create",
      "staff.edit",
      "staff.suspend",
      "staff.delete",
      "staff.set_pin",
      // HRM P5: a manager runs the team's files, roster, time and leave (reports.hr comes with the
      // reports above); not the private data or pay, which are the owner's and the accountant's.
      "hr.view",
      "hr.manage_employees",
      "hr.manage_roster",
      "hr.manage_attendance",
      "hr.manage_leave",
      "settings.general",
      // A manager runs the catalogue, so also the tax rates and groups it charges.
      "settings.tax",
      // A manager runs the tills: which registers exist and how the till behaves.
      "settings.registers",
      "settings.pos",
      // Not settings.inventory: the stock policies are the administrator's
      // (owner's decision); a manager still approves adjustments and counts.
    ])],
  },
  {
    slug: "cashier",
    name: "Cashier",
    permissions: [
      "dashboard.view",
      "pos.access",
      "pos.open_register",
      "pos.close_register",
      "pos.cash_in_out",
      "pos.discount",
      "pos.return",
      "pos.kiosk_orders",
      "sales.view",
      "sales.create",
      "sales.receipt",
      // Restaurant (D4): take the tables' tabs.
      "restaurant.tables",
      // Quotations P16: a cashier sells a quotation at the counter but does not make one.
      "quotations.view",
      "quotations.convert",
      "products.view",
      "customers.view",
      "customers.create",
      "customers.edit",
      // L1: a cashier sells gift cards and takes them as payment; voiding one
      // and points by hand are a manager's.
      "gift_cards.sell",
      "gift_cards.redeem",
      // BT port wave 5: view and book appointments, call and serve the queue at their counter.
      "appointments.view",
      "appointments.book",
      "queue.operate",
      // BT port wave 6: sell memberships and packages at the till.
      "memberships.view",
      "memberships.sell",
      // BT port wave 4: take in and hand over repair jobs, sell on installments and take their payments.
      ...permissionsOf("jobs").filter((key) => key !== "jobs.manage"),
      "installments.view",
      "installments.sell",
      "installments.collect",
      // Not reports.sales_own (Sales History G14): a cashier sees no report by
      // default; an owner who wants cashiers to see their own shift gives it.
    ],
  },
  {
    slug: "accountant",
    name: "Accountant",
    permissions: [
      "dashboard.view",
      "sales.view",
      "sales.receipt",
      "products.view",
      "products.view_cost",
      "purchasing.view",
      "purchasing.bill",
      "purchasing.pay",
      "customers.view",
      // BT port wave 4: installment collections and write-offs.
      "installments.view",
      "installments.collect",
      "installments.write_off",
      "suppliers.view",
      "suppliers.view_balance",
      ...permissionsOf("accounting"),
      // G1: the accountant keeps the chart, so also which accounts the tills post to.
      "settings.accounting",
      "reports.sales",
      "reports.purchasing",
      "reports.finance",
      "reports.tax",
      // HRM P5: the accountant pays the staff.
      "hr.view",
      "hr.view_pay",
      "hr.run_payroll",
      "reports.hr",
    ],
  },
  {
    slug: "stock-keeper",
    name: "Stock Keeper",
    permissions: [
      "dashboard.view",
      "products.view",
      "products.view_cost",
      "inventory.view",
      "inventory.adjust",
      "inventory.transfer",
      "inventory.count",
      "purchasing.view",
      "purchasing.receive",
      "suppliers.view",
      "reports.inventory",
    ],
  },
  {
    slug: "purchaser",
    name: "Purchaser",
    permissions: [
      "dashboard.view",
      "products.view",
      "products.view_cost",
      "products.create",
      "products.edit",
      ...permissionsOf("suppliers"),
      "purchasing.view",
      "purchasing.create",
      "purchasing.receive",
      "purchasing.return",
      "inventory.view",
      "reports.purchasing",
      "reports.inventory",
    ],
  },
  // Roles review 15: three more presets. A business made before them gets them
  // from `pnpm db:migrate preset-roles` (scripts/migrations.mjs).
  {
    // A shift lead: runs the till and approves at it (void, price change,
    // return, a drawer that is off), with no money settings and no staff.
    slug: "supervisor",
    name: "Supervisor",
    permissions: [
      "dashboard.view",
      // Every till key but selling an expired batch, which stays the manager's, and a discount on a combo (D3).
      ...permissionsOf("pos").filter((key) => key !== "pos.sell_expired" && key !== "pos.combo_discount"),
      "sales.view",
      "sales.create",
      "sales.receipt",
      "products.view",
      "inventory.view",
      "customers.view",
      "customers.create",
      "customers.edit",
      "gift_cards.sell",
      "gift_cards.redeem",
      // The shift's own figures and the team's sales, for handing over a shift.
      "reports.sales",
      "reports.sales_own",
      "reports.staff",
      // HRM P5: who is on today, and the roster.
      "hr.view",
    ],
  },
  {
    // Sees what the business lets anyone see and changes nothing: only the
    // view and report keys. Not the till, the team, the activity log or settings, and nothing of HR
    // (P5): its view keys would hand over people's private data and pay.
    slug: "read-only",
    name: "Read-only",
    permissions: ALL_PERMISSIONS.filter((key) => {
      const [group, name = ""] = key.split(".");
      if (["pos", "staff", "activity", "settings", "hr"].includes(group!)) return false;
      if (key === "reports.hr") return false;
      return group === "reports" || name === "view" || name.startsWith("view_");
    }),
  },
  {
    // Someone outside the business who keeps its books: the accounting, its
    // settings and the finance and tax reports, with read access to what the
    // figures come from. No till, no staff, no other settings, and no money
    // taken or paid (sales.receipt, purchasing.pay stay in-house).
    slug: "external-accountant",
    name: "External Accountant",
    permissions: [
      "dashboard.view",
      "sales.view",
      "purchasing.view",
      "customers.view",
      "suppliers.view",
      "suppliers.view_balance",
      ...permissionsOf("accounting"),
      "settings.accounting",
      "reports.finance",
      "reports.tax",
    ],
  },
  // HRM2 (docs/HRM2_PLAN.md §4.19, E5): four people roles. A business made before them gets them from
  // `pnpm db:migrate preset-roles`. The Payroll Officer makes pay runs and the HR Manager approves
  // them: two people, as Q8 asks. Manager, Accountant and Supervisor keep what they had. The first
  // three open the dashboard on its HR focus (lib/dashboard/widgets.ts).
  {
    slug: "hr-manager",
    name: "HR Manager",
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
      "settings.hr",
    ],
  },
  {
    slug: "hr-officer",
    name: "HR Officer",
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
    slug: "payroll-officer",
    name: "Payroll Officer",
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
    // The rest comes from being the manager of record on their team's files (Q5), given beside a
    // Cashier or Supervisor role (multi-role).
    slug: "team-lead",
    name: "Team Lead",
    permissions: ["hr.view"],
  },
  // Restaurant (D4): two roles for the floor. Posmic calls the second one "Cook"; the port plan says Kitchen.
  {
    // Takes orders at the tables and sends them to the kitchen. The till's key (pos.access) needs
    // sales.create (permission-dependencies.ts); no discount, return, void or drawer keys: those are a
    // cashier's or a manager's, asked for at the till by their PIN.
    slug: "waiter",
    name: "Waiter",
    permissions: ["pos.access", "sales.create", "restaurant.tables"],
  },
  {
    // Works the kitchen display and nothing else.
    slug: "kitchen",
    name: "Kitchen",
    permissions: ["restaurant.kitchen"],
  },
  // --- rst-t4 --- (posmic CG-35, D-469): a rider sees and moves only their own deliveries (My deliveries).
  {
    slug: "rider",
    name: "Rider",
    permissions: ["restaurant.deliver"],
  },
];

/** The slug of the preset the install wizard gives the first (owner) account. */
export const OWNER_DEFAULT_ROLE_SLUG = "administrator";
