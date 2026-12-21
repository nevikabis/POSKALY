import "server-only";
import { isValidId } from "@/lib/ids";

import { sql, type SQL } from "drizzle-orm";
import { getTableConfig, PgTable, type PgColumn } from "drizzle-orm/pg-core";
import { getDb } from "@/lib/pg/client";
import * as schema from "@/lib/pg/schema";
import type { References } from "@/lib/locations/location-rules";

/**
 * What still points at a branch or a register, counted across every table
 * that names one. Any record kind works as the target (a customer, a
 * supplier, a tax group); branches and registers are why it exists.
 *
 * Found by the schema itself: every foreign key that refers to the target's
 * table, so a later table's rows (a stock level, a sale, a register session)
 * block the deletion of the branch they name without anyone editing this
 * file: declaring the key is the whole contract. A key that deletes its rows
 * with the target (ON DELETE CASCADE: a customer's search keys, a tax group's
 * components) is the target's own part, never in the way, and is skipped.
 *
 * Counted the way MongoDB counted documents: a child table's rows (a journal's
 * lines, a user's branches) count their parent once, so "3 journal entries"
 * is three journals however many lines name the branch. The few references
 * a key cannot hold (inside a JSON document, or a party id that names one of
 * two tables) are listed by hand below.
 */

/**
 * The MongoDB model a table's rows were, for the counts' words and order;
 * `key` names a child table's column holding its parent record's id.
 */
const RECORDS: Record<string, { model: string; key?: string }> = {
  users: { model: "User" },
  user_locations: { model: "User", key: "user_id" },
  user_registers: { model: "User", key: "user_id" },
  user_extra_roles: { model: "User", key: "user_id" },
  user_branch_roles: { model: "User", key: "user_id" },
  roles: { model: "Role" },
  settings: { model: "Settings" },
  password_resets: { model: "PasswordReset" },
  phone_otps: { model: "PhoneOtp" },
  audit_logs: { model: "AuditLog" },
  notifications: { model: "Notification" },
  locations: { model: "Location" },
  registers: { model: "Register" },
  units: { model: "Unit" },
  products: { model: "Product" },
  product_variants: { model: "Product", key: "product_id" },
  product_available_at: { model: "Product", key: "product_id" },
  product_branch_prices: { model: "Product", key: "product_id" },
  product_group_prices: { model: "Product", key: "product_id" },
  categories: { model: "Category" },
  brands: { model: "Brand" },
  tax_rates: { model: "TaxRate" },
  tax_groups: { model: "TaxGroup" },
  barcode_registry: { model: "BarcodeRegistry" },
  global_variants: { model: "GlobalVariant" },
  customers: { model: "Customer" },
  customer_groups: { model: "CustomerGroup" },
  customer_notes: { model: "CustomerNote" },
  suppliers: { model: "Supplier" },
  supplier_notes: { model: "SupplierNote" },
  store_credit_accounts: { model: "StoreCreditAccount" },
  store_credit_transactions: { model: "StoreCreditTransaction" },
  stock_levels: { model: "StockLevel" },
  stock_movements: { model: "StockMovement" },
  stock_batches: { model: "StockBatch" },
  stock_adjustments: { model: "StockAdjustment" },
  transfers: { model: "Transfer" },
  stock_counts: { model: "StockCount" },
  stock_count_lines: { model: "StockCount", key: "stock_count_id" },
  purchase_orders: { model: "PurchaseOrder" },
  goods_receipts: { model: "GoodsReceipt" },
  supplier_bills: { model: "SupplierBill" },
  supplier_payments: { model: "SupplierPayment" },
  supplier_payment_allocations: { model: "SupplierPayment", key: "supplier_payment_id" },
  supplier_payment_refunds: { model: "SupplierPayment", key: "supplier_payment_id" },
  purchase_returns: { model: "PurchaseReturn" },
  purchase_return_applications: { model: "PurchaseReturn", key: "purchase_return_id" },
  purchase_return_refunds: { model: "PurchaseReturn", key: "purchase_return_id" },
  sales: { model: "Sale" },
  sale_lines: { model: "Sale", key: "sale_id" },
  sale_tenders: { model: "Sale", key: "sale_id" },
  sale_returns: { model: "SaleReturn" },
  sale_return_exchange_settlements: { model: "SaleReturn", key: "return_id" },
  register_sessions: { model: "RegisterSession" },
  register_cash_events: { model: "RegisterSession", key: "register_session_id" },
  register_session_closings: { model: "RegisterSession", key: "register_session_id" },
  loyalty_transactions: { model: "LoyaltyTransaction" },
  gift_cards: { model: "GiftCard" },
  gift_card_transactions: { model: "GiftCardTransaction" },
  ledger_accounts: { model: "Account" },
  journals: { model: "Journal" },
  journal_lines: { model: "Journal", key: "journal_id" },
  fiscal_periods: { model: "FiscalPeriod" },
  accounting_recoveries: { model: "AccountingRecovery" },
  customer_receipts: { model: "CustomerReceipt" },
  customer_receipt_allocations: { model: "CustomerReceipt", key: "receipt_id" },
  customer_advance_refunds: { model: "CustomerReceipt", key: "receipt_id" },
  customer_write_offs: { model: "CustomerWriteOff" },
  customer_write_off_lines: { model: "CustomerWriteOff", key: "write_off_id" },
  expenses: { model: "Expense" },
  fund_transfers: { model: "FundTransfer" },
  opening_balances: { model: "OpeningBalance" },
  opening_dues: { model: "OpeningDue" },
  invoice_templates: { model: "InvoiceTemplate" },
  loans: { model: "Loan" },
  loan_repayments: { model: "Loan", key: "loan_id" },
  owner_money: { model: "OwnerMoney" },
  tax_settlements: { model: "TaxSettlement" },
  tax_group_branch_overrides: { model: "TaxGroupBranchOverride" },
  fixed_assets: { model: "FixedAsset" },
  bank_reconciliations: { model: "BankReconciliation" },
  journal_attachments: { model: "JournalAttachment" },
  // docs/QUOTATION_PLAN.md §4.2: a quotation names its branch, customer, people, products and sale.
  quotations: { model: "Quotation" },
  quotation_lines: { model: "Quotation", key: "quotation_id" },
  // HRM (docs/HRM_PLAN.md §4.1). The tables with no `id` of their own count as their parent.
  hr_departments: { model: "HrDepartment" },
  employees: { model: "Employee" },
  employee_locations: { model: "Employee", key: "employee_id" },
  employee_notes: { model: "EmployeeNote" },
  employee_documents: { model: "EmployeeDocument" },
  employee_checklist_items: { model: "Employee", key: "employee_id" },
  hr_shift_templates: { model: "HrShiftTemplate" },
  hr_shifts: { model: "HrShift" },
  hr_shift_swaps: { model: "HrShiftSwap" },
  hr_time_entries: { model: "HrTimeEntry" },
  hr_time_breaks: { model: "HrTimeEntry", key: "time_entry_id" },
  hr_leave_types: { model: "HrLeaveType" },
  hr_leave_requests: { model: "HrLeaveRequest" },
  hr_leave_ledger: { model: "HrLeaveLedger" },
  hr_holidays: { model: "HrHoliday" },
  pay_templates: { model: "PayTemplate" },
  employee_pay_rates: { model: "EmployeePayRate" },
  employee_pay_items: { model: "EmployeePayItem" },
  employee_one_off_items: { model: "EmployeeOneOffItem" },
  staff_commission_rates: { model: "User", key: "user_id" },
  commission_rules: { model: "CommissionRule" },
  pay_runs: { model: "PayRun" },
  pay_run_lines: { model: "PayRun", key: "pay_run_id" },
  pay_run_items: { model: "PayRunItem" },
  pay_run_payments: { model: "PayRunPayment" },
  payroll_liability_payments: { model: "PayrollLiabilityPayment" },
  employee_advances: { model: "EmployeeAdvance" },
  employee_advance_recoveries: { model: "EmployeeAdvance", key: "advance_id" },
  // CRM (docs/CRM_PLAN.md §4.1). The tables with no `id` of their own count as their parent.
  customer_consent_events: { model: "CustomerConsentEvent" },
  customer_branch_stats: { model: "Customer", key: "customer_id" },
  message_templates: { model: "MessageTemplate" },
  customer_messages: { model: "CustomerMessage" },
  campaigns: { model: "Campaign" },
  campaign_recipients: { model: "Campaign", key: "campaign_id" },
  customer_segments: { model: "CustomerSegment" },
  marketing_automations: { model: "MarketingAutomation", key: "key" },
  coupons: { model: "Coupon" },
  coupon_codes: { model: "Coupon", key: "coupon_id" },
  coupon_redemptions: { model: "CouponRedemption" },
  // v1.1 restaurant (docs/port-v1.1/PLAN.md W1-T3). The tables with no `id` of their own count as their parent:
  // a tab (`rst_tabs`, keyed by its draft) as its order, a product's or a station's links as the group or station.
  sale_drafts: { model: "SaleDraft" },
  sale_draft_lines: { model: "SaleDraft", key: "draft_id" },
  rst_floors: { model: "RestaurantFloor" },
  rst_sections: { model: "RestaurantSection" },
  rst_tables: { model: "RestaurantTable" },
  rst_modifier_groups: { model: "ModifierGroup" },
  rst_modifier_options: { model: "ModifierGroup", key: "group_id" },
  rst_product_modifier_groups: { model: "ModifierGroup", key: "group_id" },
  rst_stations: { model: "KitchenStation" },
  rst_station_categories: { model: "KitchenStation", key: "station_id" },
  rst_tabs: { model: "SaleDraft", key: "draft_id" },
  rst_tab_sends: { model: "SaleDraft", key: "draft_id" },
  rst_tab_requests: { model: "SaleDraft", key: "draft_id" },
  // A delivery is keyed by its order (draft) too, and counts as that order.
  rst_deliveries: { model: "SaleDraft", key: "draft_id" },
  // rst-t3: a part paid of a tab counts as its order too; a tip and a tip payout on their own.
  rst_tab_parts: { model: "SaleDraft", key: "draft_id" },
  rst_tips: { model: "Tip" },
  rst_tip_payouts: { model: "TipPayout" },
  // rst-t5: a table booking and a waiting party, each on its own.
  rst_bookings: { model: "TableBooking" },
  rst_waitlist: { model: "WaitlistEntry" },
  rst_kitchen_refires: { model: "KitchenRefire" },
  rst_kitchen_tickets: { model: "KitchenTicket" },
  rst_kitchen_screens: { model: "KitchenScreen" },
  rst_kitchen_ticket_items: { model: "KitchenTicket", key: "ticket_id" },
  rst_kitchen_item_sales: { model: "Sale", key: "sale_id" },
  rst_sold_out: { model: "SoldOutItem" },
  rst_qr_orders: { model: "QrOrder" },
  rst_qr_order_lines: { model: "QrOrder", key: "order_id" },
  rst_table_calls: { model: "TableCall" },
  rst_change_counters: { model: "RestaurantChangeCounter", key: "location_id" },
  // RC-4 (Posmic POS-056): an uploaded SVG logo or icon, kept by its folder.
  media_vectors: { model: "MediaVector", key: "folder" },
  // Business types (BT port waves 1-9): each table counted on its own, in its table's words.
  appointment_change_requests: { model: "BtAppointmentChangeRequests" },
  appointment_recurrences: { model: "BtAppointmentRecurrences" },
  appointment_waitlist: { model: "BtAppointmentWaitlist" },
  appointments: { model: "BtAppointments" },
  asset_maintenance_tickets: { model: "BtAssetMaintenanceTickets" },
  clinical_encounters: { model: "BtClinicalEncounters" },
  code_imports: { model: "BtCodeImports" },
  code_pools: { model: "BtCodePools" },
  ctr_equipment_allocations: { model: "BtCtrEquipmentAllocations" },
  ctr_events: { model: "BtCtrEvents" },
  ctr_production_runs: { model: "BtCtrProductionRuns" },
  ctr_session_staff: { model: "BtCtrSessionStaff" },
  customer_contract_customers: { model: "BtCustomerContractCustomers" },
  customer_contracts: { model: "BtCustomerContracts" },
  customer_network: { model: "BtCustomerNetwork" },
  cut_jobs: { model: "BtCutJobs" },
  deliveries: { model: "BtDeliveries" },
  delivery_vehicle_assignments: { model: "BtDeliveryVehicleAssignments" },
  delivery_vehicles: { model: "BtDeliveryVehicles" },
  digital_customer_blocks: { model: "BtDigitalCustomerBlocks" },
  digital_items: { model: "BtDigitalItems" },
  digital_replacements: { model: "BtDigitalReplacements" },
  digital_review_rules: { model: "BtDigitalReviewRules" },
  digital_supplier_claim_recoveries: { model: "BtDigitalSupplierClaimRecoveries" },
  digital_supplier_claims: { model: "BtDigitalSupplierClaims" },
  fulfilments: { model: "BtFulfilments" },
  gym_access_events: { model: "BtGymAccessEvents" },
  gym_facilities: { model: "BtGymFacilities" },
  gym_lockers: { model: "BtGymLockers" },
  gym_members: { model: "BtGymMembers" },
  gym_workout_plans: { model: "BtGymWorkoutPlans" },
  hotel_agent_commissions: { model: "BtHotelAgentCommissions" },
  hotel_channel_payouts: { model: "BtHotelChannelPayouts" },
  hotel_channels: { model: "BtHotelChannels" },
  hotel_day_use_slots: { model: "BtHotelDayUseSlots" },
  hotel_deposits: { model: "BtHotelDeposits" },
  hotel_folios: { model: "BtHotelFolios" },
  hotel_housekeeping_tasks: { model: "BtHotelHousekeepingTasks" },
  hotel_lost_items: { model: "BtHotelLostItems" },
  hotel_money_events: { model: "BtHotelMoneyEvents" },
  hotel_reservations: { model: "BtHotelReservations" },
  hotel_room_blocks: { model: "BtHotelRoomBlocks" },
  hotel_room_nights: { model: "BtHotelRoomNights" },
  hotel_rooms: { model: "BtHotelRooms" },
  hotel_stay_settlements: { model: "BtHotelStaySettlements" },
  installment_applications: { model: "BtInstallmentApplications" },
  installment_contracts: { model: "BtInstallmentContracts" },
  installment_documents: { model: "BtInstallmentDocuments" },
  installment_payments: { model: "BtInstallmentPayments" },
  installment_plans: { model: "BtInstallmentPlans" },
  installment_settings: { model: "BtInstallmentSettings" },
  job_timers: { model: "BtJobTimers" },
  job_visits: { model: "BtJobVisits" },
  lab_orders: { model: "BtLabOrders" },
  laundry_batches: { model: "BtLaundryBatches" },
  laundry_errands: { model: "BtLaundryErrands" },
  laundry_garments: { model: "BtLaundryGarments" },
  laundry_machines: { model: "BtLaundryMachines" },
  laundry_rider_cash: { model: "BtLaundryRiderCash" },
  laundry_riders: { model: "BtLaundryRiders" },
  max_stock_levels: { model: "BtMaxStockLevels" },
  membership_plans: { model: "BtMembershipPlans" },
  package_plans: { model: "BtPackagePlans" },
  price_floors: { model: "BtPriceFloors" },
  price_list_assignments: { model: "BtPriceListAssignments" },
  price_lists: { model: "BtPriceLists" },
  purchase_requisitions: { model: "BtPurchaseRequisitions" },
  queue_branch_settings: { model: "BtQueueBranchSettings" },
  queue_counters: { model: "BtQueueCounters" },
  queue_services: { model: "BtQueueServices" },
  queue_tickets: { model: "BtQueueTickets" },
  resources: { model: "BtResources" },
  rfid_gate_events: { model: "BtRfidGateEvents" },
  rfid_tags: { model: "BtRfidTags" },
  sales_areas: { model: "BtSalesAreas" },
  sales_orders: { model: "BtSalesOrders" },
  sales_territories: { model: "BtSalesTerritories" },
  service_jobs: { model: "BtServiceJobs" },
  stock_pieces: { model: "BtStockPieces" },
  stock_reservations: { model: "BtStockReservations" },
  supplier_items: { model: "BtSupplierItems" },
  tag_events: { model: "BtTagEvents" },
  tags: { model: "BtTags" },
  trade_ins: { model: "BtTradeIns" },
  warranty_claim_events: { model: "BtWarrantyClaimEvents" },
  warranty_claims: { model: "BtWarrantyClaims" },
};

/** The order MongoDB walked its models in (models/index.ts), which the counts keep. */
const MODEL_ORDER = [
  "User", "Role", "Settings", "PasswordReset", "PhoneOtp", "LoginAttempt", "RateLimitCounter", "IdempotencyRecord",
  "AuditLog", "EmailDelivery", "Counter", "CronRun", "SmsDelivery", "Notification", "Location", "Register", "Unit",
  "Product", "Category", "Brand", "TaxRate", "TaxGroup", "BarcodeRegistry", "GlobalVariant", "Customer",
  "CustomerGroup", "CustomerNote", "Supplier", "SupplierNote", "StoreCreditAccount", "StoreCreditTransaction",
  "StockLevel", "StockMovement", "StockBatch", "StockAdjustment", "Transfer", "StockCount", "PurchaseOrder",
  "GoodsReceipt", "SupplierBill", "SupplierPayment", "PurchaseReturn", "Sale", "SaleReturn", "RegisterSession",
  "LoyaltyTransaction", "GiftCard", "GiftCardTransaction", "Account", "Journal", "FiscalPeriod", "AccountingRecovery",
  "CustomerReceipt", "CustomerWriteOff", "Expense", "FundTransfer", "OpeningBalance", "OpeningDue", "InvoiceTemplate",
  "Loan", "OwnerMoney", "FixedAsset", "BankReconciliation", "JournalAttachment",
  // Quotations: after every model MongoDB had.
  "Quotation",
  // HRM: after every model MongoDB had.
  "HrDepartment", "Employee", "EmployeeNote", "EmployeeDocument", "HrShiftTemplate", "HrShift", "HrShiftSwap",
  "HrTimeEntry", "HrLeaveType", "HrLeaveRequest", "HrLeaveLedger", "HrHoliday", "PayTemplate", "EmployeePayRate",
  "EmployeePayItem", "EmployeeOneOffItem", "CommissionRule", "PayRun", "PayRunItem", "PayRunPayment",
  "PayrollLiabilityPayment", "EmployeeAdvance",
  // CRM: after every model MongoDB had.
  "CustomerConsentEvent", "MessageTemplate", "CustomerMessage", "Campaign", "CustomerSegment", "MarketingAutomation",
  "Coupon", "CouponRedemption",
  // v1.1 restaurant: after every model MongoDB had.
  "SaleDraft", "RestaurantFloor", "RestaurantSection", "RestaurantTable", "ModifierGroup", "KitchenStation",
  "KitchenRefire", "KitchenTicket", "KitchenScreen", "SoldOutItem", "QrOrder", "TableCall", "RestaurantChangeCounter",
  "Tip", "TipPayout", "TableBooking", "WaitlistEntry",
];

const modelRank = (model: string) => {
  const rank = MODEL_ORDER.indexOf(model);
  return rank === -1 ? MODEL_ORDER.length : rank;
};

/** The table a record kind lives in, by its MongoDB model name. */
const TARGET_TABLES: Record<string, string> = Object.fromEntries(
  Object.entries(RECORDS)
    .filter(([, record]) => !record.key)
    .map(([table, record]) => [record.model, table]),
);

/** One place a record's id can stand: rows of `table` whose `match` holds name it. */
export interface ReferencePlace {
  /** The MongoDB model the rows were (their parent's, for a child table). */
  model: string;
  /** SQL that lists the ids of the records (parents) naming `id` there. */
  recordIds(id: string): SQL;
}

type TableEntry = { name: string; table: PgTable; columns: Record<string, PgColumn> };

let tableEntries: TableEntry[] | null = null;

/** Every table of the schema, with its columns by SQL name. */
function tables(): TableEntry[] {
  tableEntries ??= (Object.values(schema) as unknown[])
    .filter((value): value is PgTable => value instanceof PgTable)
    .map((table) => {
      const config = getTableConfig(table);
      return { name: config.name, table, columns: Object.fromEntries(config.columns.map((column) => [column.name, column])) };
    });
  return tableEntries;
}

function recordOf(tableName: string): { model: string; key?: string } {
  return RECORDS[tableName] ?? { model: tableName };
}

/** `select <record id> from <table> where <condition>`, the record id being the parent's for a child table. */
function recordIdsWhere(entry: TableEntry, condition: SQL): SQL {
  const key = entry.columns[recordOf(entry.name).key ?? "id"];
  if (!key) throw new Error(`references: ${entry.name} has no record id column`);
  return sql`select ${key} as record_id from ${entry.table} where ${condition}`;
}

/**
 * Every foreign key that names a row of `targetTable`, as places to count.
 * Keys that delete their rows with the target (CASCADE) are left out unless
 * `includeCascade`; `skipTables` leaves out tables by name.
 */
export function foreignKeyPlaces(
  targetTable: string,
  options: { includeCascade?: boolean; skipTables?: ReadonlySet<string> } = {},
): ReferencePlace[] {
  const places: ReferencePlace[] = [];
  for (const entry of tables()) {
    if (options.skipTables?.has(entry.name)) continue;
    for (const foreignKey of getTableConfig(entry.table).foreignKeys) {
      const reference = foreignKey.reference();
      if (getTableConfig(reference.foreignTable).name !== targetTable) continue;
      if (foreignKey.onDelete === "cascade" && !options.includeCascade) continue;
      // A composite key (a journal line's journal and day) refers by its first column.
      const column = reference.columns[0]!;
      places.push({ model: recordOf(entry.name).model, recordIds: (id) => recordIdsWhere(entry, sql`${column} = ${id}`) });
    }
  }
  return places;
}

/** A place a key cannot express, by table name and the condition that matches an id. */
export function sqlPlace(tableName: string, model: string, condition: (id: string) => SQL): ReferencePlace {
  const entry = tables().find((candidate) => candidate.name === tableName);
  if (!entry) throw new Error(`references: no table ${tableName}`);
  return { model, recordIds: (id) => recordIdsWhere(entry, condition(id)) };
}

/** `column @> '<json>'`: a JSONB value holding `fragment`. */
export function jsonContains(column: string, fragment: unknown): SQL {
  return sql`${sql.identifier(column)} @> ${JSON.stringify(fragment)}::jsonb`;
}

/** How many records each model holds that name `id`, in one round trip, models in MongoDB's order. */
export async function countByModel(places: readonly ReferencePlace[], id: string): Promise<Array<{ model: string; count: number }>> {
  const byModel = new Map<string, SQL[]>();
  for (const place of places) byModel.set(place.model, [...(byModel.get(place.model) ?? []), place.recordIds(id)]);
  if (byModel.size === 0) return [];
  const models = [...byModel.keys()].sort((a, b) => modelRank(a) - modelRank(b));
  const columns = models.map(
    (model) => sql`(select count(*) from (${sql.join(byModel.get(model)!, sql` union `)}) as refs)::int as ${sql.identifier(model)}`,
  );
  const result = await getDb().execute<Record<string, number>>(sql`select ${sql.join(columns, sql`, `)}`);
  const row = result.rows[0] ?? {};
  return models.map((model) => ({ model, count: Number(row[model] ?? 0) }));
}

/**
 * How a refusal names each kind of record ("used by 3 sales, 2 kitchen tickets"). Every model RECORDS names has one
 * (tests/references-labels.test.ts); a table RECORDS does not list falls back to "<table> records".
 */
const LABELS: Record<string, string> = {
  Location: "branches",
  Register: "registers",
  User: "staff assignments",
  RegisterSession: "register sessions",
  Sale: "sales",
  SaleReturn: "returns",
  StockLevel: "stock records",
  StockMovement: "stock movements",
  Transfer: "transfers",
  PurchaseOrder: "purchase orders",
  GoodsReceipt: "goods receipts",
  Quotation: "quotations",
  Role: "roles",
  Settings: "settings",
  PasswordReset: "password resets",
  PhoneOtp: "phone codes",
  AuditLog: "activity log entries",
  Notification: "notifications",
  Unit: "units",
  Product: "products",
  Category: "categories",
  Brand: "brands",
  TaxRate: "tax rates",
  TaxGroup: "tax groups",
  BarcodeRegistry: "barcodes",
  GlobalVariant: "variant templates",
  Customer: "customers",
  CustomerGroup: "customer groups",
  CustomerNote: "customer notes",
  Supplier: "suppliers",
  SupplierNote: "supplier notes",
  StoreCreditAccount: "store credit accounts",
  StoreCreditTransaction: "store credit entries",
  StockBatch: "stock batches",
  StockAdjustment: "stock adjustments",
  StockCount: "stock counts",
  SupplierBill: "supplier bills",
  SupplierPayment: "supplier payments",
  PurchaseReturn: "purchase returns",
  LoyaltyTransaction: "loyalty entries",
  GiftCard: "gift cards",
  GiftCardTransaction: "gift card entries",
  Account: "accounts",
  Journal: "journal entries",
  FiscalPeriod: "fiscal periods",
  AccountingRecovery: "accounting recoveries",
  CustomerReceipt: "customer receipts",
  CustomerWriteOff: "customer write-offs",
  Expense: "expenses",
  FundTransfer: "fund transfers",
  OpeningBalance: "opening balances",
  OpeningDue: "opening dues",
  InvoiceTemplate: "invoice templates",
  Loan: "loans",
  OwnerMoney: "owner money entries",
  TaxSettlement: "tax settlements",
  TaxGroupBranchOverride: "branch tax settings",
  FixedAsset: "fixed assets",
  BankReconciliation: "bank reconciliations",
  JournalAttachment: "journal attachments",
  HrDepartment: "departments",
  Employee: "employees",
  EmployeeNote: "employee notes",
  EmployeeDocument: "employee documents",
  HrShiftTemplate: "shift templates",
  HrShift: "shifts",
  HrShiftSwap: "shift swaps",
  HrTimeEntry: "time entries",
  HrLeaveType: "leave types",
  HrLeaveRequest: "leave requests",
  HrLeaveLedger: "leave balance entries",
  HrHoliday: "holidays",
  PayTemplate: "pay templates",
  EmployeePayRate: "pay rates",
  EmployeePayItem: "pay items",
  EmployeeOneOffItem: "one-off pay items",
  CommissionRule: "commission rules",
  PayRun: "pay runs",
  PayRunItem: "pay run items",
  PayRunPayment: "pay run payments",
  PayrollLiabilityPayment: "payroll liability payments",
  EmployeeAdvance: "employee advances",
  CustomerConsentEvent: "consent records",
  MessageTemplate: "message templates",
  CustomerMessage: "customer messages",
  Campaign: "campaigns",
  CustomerSegment: "customer segments",
  MarketingAutomation: "automatic messages",
  Coupon: "coupons",
  CouponRedemption: "coupon uses",
  // v1.1 restaurant (docs/port-v1.1/PLAN.md W1-T3, W2-T2).
  SaleDraft: "orders",
  RestaurantFloor: "floors",
  RestaurantSection: "sections",
  RestaurantTable: "tables",
  ModifierGroup: "modifier groups",
  KitchenStation: "kitchen stations",
  KitchenRefire: "kitchen re-fires",
  KitchenTicket: "kitchen tickets",
  KitchenScreen: "kitchen screens",
  SoldOutItem: "sold-out marks",
  QrOrder: "QR orders",
  TableCall: "table calls",
  RestaurantChangeCounter: "restaurant change counters",
  Tip: "tips",
  TipPayout: "tip payouts",
  TableBooking: "table bookings",
  WaitlistEntry: "waitlist entries",
  MediaVector: "uploaded vector logos",
  // Business types (BT port waves 1-9).
  BtAppointmentChangeRequests: "appointment change requests",
  BtAppointmentRecurrences: "appointment recurrences",
  BtAppointmentWaitlist: "appointment waitlist",
  BtAppointments: "appointments",
  BtAssetMaintenanceTickets: "asset maintenance tickets",
  BtClinicalEncounters: "clinical encounters",
  BtCodeImports: "code imports",
  BtCodePools: "code pools",
  BtCtrEquipmentAllocations: "catering equipment allocations",
  BtCtrEvents: "catering events",
  BtCtrProductionRuns: "catering production runs",
  BtCtrSessionStaff: "catering staff assignments",
  BtCustomerContractCustomers: "customer contract customers",
  BtCustomerContracts: "customer contracts",
  BtCustomerNetwork: "customer network",
  BtCutJobs: "cut jobs",
  BtDeliveries: "deliveries",
  BtDeliveryVehicleAssignments: "delivery vehicle assignments",
  BtDeliveryVehicles: "delivery vehicles",
  BtDigitalCustomerBlocks: "digital customer blocks",
  BtDigitalItems: "digital items",
  BtDigitalReplacements: "digital replacements",
  BtDigitalReviewRules: "digital review rules",
  BtDigitalSupplierClaimRecoveries: "digital supplier claim recoveries",
  BtDigitalSupplierClaims: "digital supplier claims",
  BtFulfilments: "fulfilments",
  BtGymAccessEvents: "gym access events",
  BtGymFacilities: "gym facilities",
  BtGymLockers: "gym lockers",
  BtGymMembers: "gym members",
  BtGymWorkoutPlans: "gym workout plans",
  BtHotelAgentCommissions: "hotel agent commissions",
  BtHotelChannelPayouts: "hotel channel payouts",
  BtHotelChannels: "hotel channels",
  BtHotelDayUseSlots: "hotel day use slots",
  BtHotelDeposits: "hotel deposits",
  BtHotelFolios: "hotel folios",
  BtHotelHousekeepingTasks: "hotel housekeeping tasks",
  BtHotelLostItems: "hotel lost items",
  BtHotelMoneyEvents: "hotel money events",
  BtHotelReservations: "hotel reservations",
  BtHotelRoomBlocks: "hotel room blocks",
  BtHotelRoomNights: "hotel room nights",
  BtHotelRooms: "hotel rooms",
  BtHotelStaySettlements: "hotel stay settlements",
  BtInstallmentApplications: "installment applications",
  BtInstallmentContracts: "installment contracts",
  BtInstallmentDocuments: "installment documents",
  BtInstallmentPayments: "installment payments",
  BtInstallmentPlans: "installment plans",
  BtInstallmentSettings: "installment settings",
  BtJobTimers: "job timers",
  BtJobVisits: "job visits",
  BtLabOrders: "lab orders",
  BtLaundryBatches: "laundry batches",
  BtLaundryErrands: "laundry errands",
  BtLaundryGarments: "laundry garments",
  BtLaundryMachines: "laundry machines",
  BtLaundryRiderCash: "laundry rider cash",
  BtLaundryRiders: "laundry riders",
  BtMaxStockLevels: "max stock levels",
  BtMembershipPlans: "membership plans",
  BtPackagePlans: "package plans",
  BtPriceFloors: "price floors",
  BtPriceListAssignments: "price list assignments",
  BtPriceLists: "price lists",
  BtPurchaseRequisitions: "purchase requisitions",
  BtQueueBranchSettings: "queue branch settings",
  BtQueueCounters: "queue counters",
  BtQueueServices: "queue services",
  BtQueueTickets: "queue tickets",
  BtResources: "resources",
  BtRfidGateEvents: "rfid gate events",
  BtRfidTags: "rfid tags",
  BtSalesAreas: "sales areas",
  BtSalesOrders: "sales orders",
  BtSalesTerritories: "sales territories",
  BtServiceJobs: "service jobs",
  BtStockPieces: "stock pieces",
  BtStockReservations: "stock reservations",
  BtSupplierItems: "supplier items",
  BtTagEvents: "tag events",
  BtTags: "tags",
  BtTradeIns: "trade ins",
  BtWarrantyClaimEvents: "warranty claim events",
  BtWarrantyClaims: "warranty claims",
};

/** The models RECORDS names that have no readable label (none: a refusal never says "<Model> records"). */
export function unlabelledReferenceModels(): string[] {
  return [...new Set(Object.values(RECORDS).map((record) => record.model))].filter((model) => !LABELS[model]?.trim());
}

/**
 * The tables with a foreign key to one of `targetTables` that RECORDS does not list: a refusal to delete a branch or a
 * user counts such a table's rows as "<table> records" instead of in words (tests/references-labels.test.ts holds a new
 * table to being listed).
 */
export function unlistedReferencingTables(targetTables: readonly string[]): string[] {
  return tables()
    .filter((entry) => !(entry.name in RECORDS))
    .filter((entry) => getTableConfig(entry.table).foreignKeys.some((foreignKey) => targetTables.includes(getTableConfig(foreignKey.reference().foreignTable).name)))
    .map((entry) => entry.name)
    .sort();
}

/**
 * A customer or a supplier is also named as a party: one `party_type` +
 * `party_id` pair that points at either table, so it cannot hold a key.
 * Those places are listed here (an opening due, a journal line), and counted
 * first, as before.
 */
const PARTY_TYPES: Record<string, string> = { Customer: "customer", Supplier: "supplier" };

function partyPlaces(partyType: string): Array<{ label: string; place: ReferencePlace }> {
  return [
    {
      label: "opening dues",
      place: sqlPlace("opening_dues", "OpeningDue", (id) => sql`party_type = ${partyType} and party_id = ${id}`),
    },
    {
      label: "journal entries",
      place: sqlPlace("journal_lines", "Journal", (id) => sql`party_type = ${partyType} and party_id = ${id}`),
    },
  ];
}

/** References a foreign key cannot hold, per target: inside a JSON document, or on a line kept without a key. */
function unkeyedPlaces(target: string): ReferencePlace[] {
  switch (target) {
    case "Location":
      // Settings → Accounting's cash account per branch.
      return [sqlPlace("settings", "Settings", (id) => sql`accounting->'branchCashAccounts' @> ${JSON.stringify([{ locationId: id }])}::jsonb`)];
    case "TaxGroup":
      // A sale line keeps the group it was taxed by, without a key (history).
      return [sqlPlace("sale_lines", "Sale", (id) => sql`tax_group_id = ${id}`)];
    default:
      return [];
  }
}

/** Counts per kind of record of what refers to `id` in the `target` model. */
export async function countReferences(target: string, id: string): Promise<References> {
  const references: References = {};
  if (!isValidId(id)) return references;
  const table = TARGET_TABLES[target];
  const partyType = PARTY_TYPES[target];
  if (partyType) {
    const parties = partyPlaces(partyType);
    const counts = await Promise.all(parties.map(({ place }) => countByModel([place], id)));
    parties.forEach(({ label }, index) => {
      const count = counts[index]![0]?.count ?? 0;
      if (count > 0) references[label] = count;
    });
  }
  if (!table) return references;
  const counts = await countByModel([...foreignKeyPlaces(table), ...unkeyedPlaces(target)], id);
  for (const { model, count } of counts) {
    if (count === 0) continue;
    const label = LABELS[model] ?? `${model} records`;
    references[label] = (references[label] ?? 0) + count;
  }
  return references;
}
