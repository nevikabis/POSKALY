/**
 * The audit log's vocabulary: what can be done, and to what.
 *
 * Runtime-free, like the rest of `config/`, so the Activity Log's filters and
 * badges can name an action without pulling the database into a client bundle.
 * The `audit_logs` table's CHECKs (lib/pg/schema/identity.ts) are built from
 * these lists, so the table, the TypeScript unions and the filters cannot
 * drift apart.
 *
 * Append-only: a session that audits a new kind of record adds its resource
 * here (the schema enum refuses an unlisted one at write time).
 */

export const AUDIT_ACTIONS = [
  "CREATE",
  "UPDATE",
  "DELETE",
  "LOGIN",
  "LOGOUT",
  "LOGIN_FAILED",
  "PASSWORD_CHANGE",
  "PASSWORD_RESET",
  /** Two-factor sign-in turned on or off, or its backup codes regenerated. */
  "TWO_FACTOR_CHANGE",
  "SETTINGS_CHANGE",
  "STATUS_CHANGE",
  /**
   * A status moved somewhere the workflow does not allow — a manager
   * correcting a misclick. Its own action rather than a `STATUS_CHANGE` with
   * a note: "who has been overriding the state machine" is a filter, not a
   * search through summaries.
   */
  "STATUS_OVERRIDE",
  "ROLE_CHANGE",
  "PERMISSION_CHANGE",
  "APPROVAL",
  "REJECTION",
  "SUSPENSION",
  "PAYMENT",
  "REFUND",
  "EXPORT",
  "IMPORT",
  "BULK_ACTION",
  /** An account invitation emailed to a staff member. */
  "INVITE_SENT",
] as const;

/** Types of actions that can be audited. */
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_RESOURCES = [
  "user",
  "role",
  "settings",
  "session",
  "location",
  "register",
  "unit",
  /** A stored file deleted from the Media Library, by its storage key. */
  "media",
  "notification",
  "product",
  "category",
  "sale",
  "purchase",
  "customer",
  "supplier",
  "inventory",
  /** A stock transfer between two locations — created, shipped, received. */
  "transfer",
  "payment",
  "refund",
  "expense",
  "journal",
  "account",
  "fiscalPeriod",
  "report",
  /** M1: the catalogue's brands and the tax setup. */
  "brand",
  "taxRate",
  "taxGroup",
  /** M3: customer groups and store credit given or taken off by hand. */
  "customerGroup",
  "storeCredit",
  /** T1: a till return and a register session (opened, cash moved, closed). */
  "saleReturn",
  "registerSession",
  /** L1: points added or taken off by hand; a gift card voided or looked at. */
  "loyalty",
  "giftCard",
  /** G2: a customer's receipt, money moved between accounts, an opening balance, an opening due. */
  "customerReceipt",
  "fundTransfer",
  "openingBalance",
  "openingDue",
  /** A receipt or sale invoice template: made, saved, set as the default, deleted. */
  "invoiceTemplate",
  /** 2026-10-19: a fixed asset entered, renamed, sold or scrapped, voided. */
  "fixedAsset",
  /** Money review gap 16: the owner's money put in or taken out; a loan received, repaid, reversed. */
  "ownerMoney",
  "loan",
  /** G15 (2026-10-26 tax review): a tax period settled with the authority, or its settlement reversed. */
  "taxSettlement",
  /** docs/QUOTATION_PLAN.md §4.3: a quotation made, changed, sent, accepted, declined, extended, converted, cancelled. */
  "quotation",
  /**
   * HRM (docs/HRM_PLAN.md §4.13): an HR file and its departments, documents and notes; time entries
   * typed, changed, confirmed or approved (a timesheet: a period approved at once); the roster's
   * shifts, templates and swaps; leave types, requests, balances adjusted and holidays; pay rates and
   * lines (never their amounts), pay templates, commission rules; pay runs and their payments, the
   * payroll deductions paid on, and advances.
   */
  "employee",
  "hrDepartment",
  "employeeDocument",
  "employeeNote",
  "timeEntry",
  "timesheet",
  "hrShift",
  "shiftTemplate",
  "shiftSwap",
  "leaveType",
  "leaveRequest",
  "leaveBalance",
  "holiday",
  "employeePay",
  "payTemplate",
  "commissionRule",
  "payRun",
  "payRunPayment",
  "payrollLiabilityPayment",
  "employeeAdvance",
  /**
   * HRM2 (docs/HRM2_PLAN.md §4.22): approval steps decided, skipped, reminded or escalated; days
   * forgiven; variable pay types and entries; bonus templates; tax years and declarations; the
   * provident fund and gratuity ledgers; pay changes; letter templates and letters issued; appraisal
   * forms, cycles and appraisals; trainings and training records; job openings and candidates; open
   * shifts; availability; expense claims. Never an amount, a candidate's details or a score.
   */
  "hrApproval",
  "attendanceWaiver",
  "variablePayType",
  "variablePayEntry",
  "bonusTemplate",
  "taxYear",
  "taxDeclaration",
  "providentFund",
  "gratuity",
  "payChange",
  "letterTemplate",
  "employeeLetter",
  "appraisalForm",
  "appraisalCycle",
  "appraisal",
  "training",
  "employeeTraining",
  "jobOpening",
  "candidate",
  "openShift",
  "availability",
  "expenseClaim",
  /**
   * CRM (docs/CRM_PLAN.md): a campaign made, scheduled, started, cancelled or
   * finished; a message template changed; a segment; an automation switched
   * on or off; a coupon.
   */
  "campaign",
  "messageTemplate",
  "segment",
  "automation",
  "coupon",
  /**
   * CRM 2 (docs/CRM_PLAN.md §13.13 X0): an automatic offer made, changed or
   * ended; a follow-up task made, given to someone, done or cancelled; a
   * customer's feedback seen to; a scheduled report; a serial number put
   * right or written off by hand.
   */
  "promotion",
  "customerTask",
  "customerFeedback",
  "reportSchedule",
  "stockSerial",
  // BT port wave 8: the restaurant's floors, stations, modifiers, menu windows, tabs, tickets, bookings, waitlist, channels, deliveries.
  "restaurantFloor",
  "kitchenStation",
  "modifierGroup",
  "menuWindow",
  "restaurantTab",
  "kitchenTicket",
  "restaurantBooking",
  "restaurantWaitlist",
  "restaurantChannels",
  "restaurantDelivery",
  // --- rst-t6 --- a guest's QR order and table call.
  "restaurantQrOrder",
  "restaurantTableCall",
  /** BT port wave 5: an appointment, a service's booking setup, a resource, a person's booking level, the waiting list. */
  "appointment",
  // BT port wave 2: price lists, sales orders and their deliveries.
  "priceList",
  "salesOrder",
  "salesDelivery",
  "supplierItem",
  /** BT port wave 4: a service job (and its settings), a warranty claim, an installment plan, application, contract and payment. */
  "serviceJob",
  "serviceJobSettings",
  "warrantyClaim",
  "installmentPlan",
  "installmentApplication",
  "installmentContract",
  "installmentPayment",
  /** BT port wave 3: a B2B contract; a digital product's set-up, a code pool and its import, a delivery. */
  "customerContract",
  "digitalItem",
  "codePool",
  "codeImport",
  "fulfilment",
  /** BT port wave 6: membership and package plans and holdings; laundry garments, batches, packages, complaints, routes, settings, machines, riders, errands, rider cash, run orders; a gym gate. */
  "membershipPlan",
  "membershipHolding",
  "laundryGarment",
  "laundryBatch",
  "laundryPackage",
  "laundryComplaint",
  "laundryRoute",
  "laundrySettings",
  "laundryMachine",
  "laundryRider",
  "laundryErrand",
  "laundryRiderCash",
  "laundryRunOrder",
  "gymGate",
  /** BT port wave 9: the hotel's stays, folios, deposits, night audits, housekeeping, checklists, lost and found, agents, channels. */
  "hotelStay",
  "hotelFolio",
  "hotelDeposit",
  "hotelNightAudit",
  "hotelHousekeepingTask",
  "hotelRoomChecklist",
  "hotelLostItem",
  "hotelAgent",
  "hotelChannel",
  "hotelBillingSettings",
  "hotelBillCorrection",
  "hotelGuest",
  "hotelStaySettlement",
  "hotelMinibar",
  "hotelAuditReview",
  /** Catering port (D-805–D-808): an event, a menu package, an event's money, a production run, a session's logistics. */
  "cateringEvent",
  "cateringPackage",
  "cateringPayment",
  "cateringProduction",
  "cateringEquipment",
] as const;

/** Types of resources that can be audited. */
export type AuditResource = (typeof AUDIT_RESOURCES)[number];
