/**
 * Where the Activity Log's words live.
 *
 * An action or a resource is named by a stored value (`TWO_FACTOR_CHANGE`,
 * `customerReceipt`), and what a person reads is a locale message. The message
 * keys are built here, in one place, from the value — never from a `Record`
 * keyed on the union. A value added to `config/audit.config.ts` without a message
 * must still render (humanized) rather than fail to compile or show a raw key;
 * `tests/activity-log-labels.test.ts` is what insists it gets one.
 *
 * Runtime-free, so the server list view and the client table share it.
 */

export const ACTIVITY_LABELS_NAMESPACE = "activityLog";

// The keys below are built at runtime, so the i18n prune keeps them by prefix:
// i18n-prefix: activityLog.actions.
// i18n-prefix: activityLog.resources.
// i18n-prefix: activityLog.roles.

export const actionLabelKey = (action: string) =>
  `${ACTIVITY_LABELS_NAMESPACE}.actions.${action}`;

export const resourceLabelKey = (resource: string) =>
  `${ACTIVITY_LABELS_NAMESPACE}.resources.${resource}`;

export const roleLabelKey = (role: string) =>
  `${ACTIVITY_LABELS_NAMESPACE}.roles.${role}`;

/**
 * The English words for each stored value: what a locale without the message
 * shows, and the source of the `en` messages. Keyed on `string`, not on the
 * unions, for the reason above.
 */
export const ACTION_LABELS_EN: Readonly<Record<string, string>> = {
  CREATE: "Created",
  UPDATE: "Updated",
  DELETE: "Deleted",
  LOGIN: "Signed in",
  LOGOUT: "Signed out",
  LOGIN_FAILED: "Sign-in failed",
  PASSWORD_CHANGE: "Password changed",
  PASSWORD_RESET: "Password reset",
  TWO_FACTOR_CHANGE: "Two-factor changed",
  SETTINGS_CHANGE: "Settings changed",
  STATUS_CHANGE: "Status changed",
  STATUS_OVERRIDE: "Status override",
  ROLE_CHANGE: "Role changed",
  PERMISSION_CHANGE: "Permissions changed",
  APPROVAL: "Approved",
  REJECTION: "Rejected",
  SUSPENSION: "Suspended",
  PAYMENT: "Payment",
  REFUND: "Refund",
  EXPORT: "Export",
  IMPORT: "Import",
  BULK_ACTION: "Bulk action",
  INVITE_SENT: "Invite sent",
};

export const RESOURCE_LABELS_EN: Readonly<Record<string, string>> = {
  user: "Staff member",
  role: "Role",
  settings: "Settings",
  session: "Session",
  location: "Branch",
  register: "Register",
  unit: "Unit",
  media: "Media file",
  notification: "Notification",
  product: "Product",
  category: "Category",
  sale: "Sale",
  purchase: "Purchase document",
  customer: "Customer",
  supplier: "Supplier",
  inventory: "Stock document",
  transfer: "Stock transfer",
  payment: "Supplier payment",
  refund: "Refund",
  expense: "Expense",
  journal: "Journal",
  account: "Account",
  fiscalPeriod: "Fiscal period",
  report: "Report",
  brand: "Brand",
  taxRate: "Tax rate",
  taxGroup: "Tax group",
  customerGroup: "Customer group",
  storeCredit: "Store credit",
  saleReturn: "Sale return",
  registerSession: "Register session",
  loyalty: "Loyalty points",
  giftCard: "Gift card",
  customerReceipt: "Customer receipt",
  fundTransfer: "Fund transfer",
  openingBalance: "Opening balance",
  openingDue: "Opening due",
  invoiceTemplate: "Print template",
  fixedAsset: "Fixed asset",
  ownerMoney: "Owner's money",
  taxSettlement: "Tax settlement",
  loan: "Loan",
  quotation: "Quotation",
  // HRM (docs/HRM_PLAN.md §4.13).
  employee: "Employee",
  hrDepartment: "Department",
  employeeDocument: "Employee document",
  employeeNote: "Employee note",
  timeEntry: "Time entry",
  timesheet: "Timesheet",
  hrShift: "Shift",
  shiftTemplate: "Shift template",
  shiftSwap: "Shift swap",
  leaveType: "Leave type",
  leaveRequest: "Leave request",
  leaveBalance: "Leave balance",
  holiday: "Holiday",
  employeePay: "Employee pay",
  payTemplate: "Pay template",
  commissionRule: "Commission rule",
  payRun: "Pay run",
  payRunPayment: "Pay run payment",
  payrollLiabilityPayment: "Payroll deductions paid",
  employeeAdvance: "Employee advance",
  // HRM2 (docs/HRM2_PLAN.md §4.22): never an amount, a candidate's details or an appraisal's scores.
  hrApproval: "HR approval",
  attendanceWaiver: "Attendance waiver",
  variablePayType: "Variable pay type",
  variablePayEntry: "Variable pay entry",
  bonusTemplate: "Bonus template",
  taxYear: "Tax year",
  taxDeclaration: "Tax declaration",
  providentFund: "Provident fund",
  gratuity: "Gratuity",
  payChange: "Pay change",
  letterTemplate: "Letter template",
  employeeLetter: "Employee letter",
  appraisalForm: "Appraisal form",
  appraisalCycle: "Appraisal cycle",
  appraisal: "Appraisal",
  training: "Training",
  employeeTraining: "Training record",
  jobOpening: "Job opening",
  candidate: "Candidate",
  openShift: "Open shift",
  availability: "Availability",
  expenseClaim: "Expense claim",
  campaign: "Campaign",
  messageTemplate: "Message template",
  segment: "Customer segment",
  automation: "Automatic message",
  coupon: "Coupon",
  // CRM 2 (docs/CRM_PLAN.md §13.13 X0).
  promotion: "Promotion",
  customerTask: "Follow-up task",
  customerFeedback: "Customer feedback",
  reportSchedule: "Scheduled report",
  stockSerial: "Serial number",
  // v1.1 restaurant (docs/port-v1.1/PLAN.md W2-T2, W2-T3).
  restaurantTab: "Restaurant tab",
  restaurantFloor: "Floor plan",
  kitchenStation: "Kitchen station",
  modifierGroup: "Modifier group",
  // v1.1 restaurant (W3-T2).
  kitchenTicket: "Kitchen ticket",
  // --- rst-t6 ---
  restaurantQrOrder: "QR order",
  restaurantTableCall: "Table call",
  hotelBillingSettings: "Hotel billing settings",
  hotelBillCorrection: "Hotel bill correction",
  hotelGuest: "Hotel guest",
  hotelStaySettlement: "Cancellation settlement",
  hotelMinibar: "Minibar",
  hotelAuditReview: "Night audit review",
  // v1.1 business types: restaurant bookings and channels; service jobs and installments; sales; digital goods; memberships, laundry and the gym; the hotel's stays.
  menuWindow: "Menu window",
  restaurantBooking: "Table booking",
  restaurantWaitlist: "Waitlist entry",
  restaurantChannels: "Ordering channels",
  restaurantDelivery: "Restaurant delivery",
  appointment: "Appointment",
  priceList: "Price list",
  salesOrder: "Sales order",
  salesDelivery: "Sales delivery",
  supplierItem: "Supplier item",
  serviceJob: "Service job",
  serviceJobSettings: "Service job settings",
  warrantyClaim: "Warranty claim",
  installmentPlan: "Installment plan",
  installmentApplication: "Installment application",
  installmentContract: "Installment contract",
  installmentPayment: "Installment payment",
  customerContract: "Customer contract",
  digitalItem: "Digital item",
  codePool: "Code pool",
  codeImport: "Code import",
  fulfilment: "Digital delivery",
  membershipPlan: "Membership plan",
  membershipHolding: "Membership",
  laundryGarment: "Laundry garment",
  laundryBatch: "Laundry batch",
  laundryPackage: "Laundry package",
  laundryComplaint: "Laundry complaint",
  laundryRoute: "Laundry route",
  laundrySettings: "Laundry settings",
  laundryMachine: "Laundry machine",
  laundryRider: "Laundry rider",
  laundryErrand: "Laundry errand",
  laundryRiderCash: "Rider cash",
  laundryRunOrder: "Rider run order",
  gymGate: "Gym gate",
  hotelStay: "Hotel stay",
  hotelFolio: "Guest folio",
  hotelDeposit: "Guest deposit",
  hotelNightAudit: "Night audit",
  hotelHousekeepingTask: "Housekeeping task",
  hotelRoomChecklist: "Room checklist",
  hotelLostItem: "Lost and found item",
  hotelAgent: "Travel agent",
  hotelChannel: "Channel manager",
  // Catering port (D-805–D-808).
  cateringEvent: "Catering event",
  cateringPackage: "Catering package",
  cateringPayment: "Catering payment",
  cateringProduction: "Catering production run",
  cateringEquipment: "Catering logistics",
};

/**
 * The roles a row can carry: `owner`, `system`, and the preset roles' slugs.
 * A custom role's slug has no message and reads humanized.
 */
export const ROLE_LABELS_EN: Readonly<Record<string, string>> = {
  owner: "Owner",
  system: "System",
  administrator: "Administrator",
  manager: "Manager",
  cashier: "Cashier",
  accountant: "Accountant",
  "stock-keeper": "Stock keeper",
  purchaser: "Purchaser",
};

/**
 * A stored value as a sentence-case phrase: `TWO_FACTOR_CHANGE` → "Two factor
 * change", `customerReceipt` → "Customer receipt". What an unknown value
 * reads as until someone writes its message.
 */
export function humanizeKey(value: string): string {
  const words = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Any next-intl translator, namespaced or not; `never` keys let each one be
 * passed without a cast (the same shape `useFallbackTranslator` takes).
 */
type Translator = ((key: never, values?: never) => string) & {
  has: (key: string) => boolean;
};

/**
 * The message at `key`; else the English `fallback`; else the humanized `raw`
 * when nobody has written words for the value yet.
 */
export function labelFor(t: Translator, key: string, raw: string, fallback?: string): string {
  if (t.has(key)) return t(key as never);
  return fallback ?? humanizeKey(raw);
}
