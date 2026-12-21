CREATE TABLE "rst_bookings" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"table_id" varchar(24),
	"name" varchar(80) NOT NULL,
	"phone" varchar(30),
	"customer_id" varchar(24),
	"party_size" integer NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"duration_minutes" integer DEFAULT 90 NOT NULL,
	"status" text DEFAULT 'booked' NOT NULL,
	"note" varchar(1000),
	"tab_id" varchar(24),
	"created_by" varchar(24),
	"created_by_kind" text,
	"seated_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"no_show_at" timestamp with time zone,
	"deposit_amount" numeric(19,4),
	"deposit_receipt_id" varchar(24),
	"deposit_status" text,
	"deposit_sale_id" varchar(24),
	"deposit_settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_bookings_deposit_status_check" CHECK ("deposit_status" in ('held', 'applied', 'kept', 'owed', 'refunded')),
	CONSTRAINT "rst_bookings_deposit_check" CHECK (("deposit_status" is null) = ("deposit_receipt_id" is null) and ("deposit_status" is null) = ("deposit_amount" is null) and ("deposit_amount" is null or "deposit_amount" > 0)),
	CONSTRAINT "rst_bookings_deposit_sale_check" CHECK ("deposit_status" is distinct from 'applied' or "deposit_sale_id" is not null),
	CONSTRAINT "rst_bookings_status_check" CHECK ("status" in ('booked', 'seated', 'cancelled', 'no_show')),
	CONSTRAINT "rst_bookings_party_size_check" CHECK ("party_size" between 1 and 500),
	CONSTRAINT "rst_bookings_duration_check" CHECK ("duration_minutes" between 15 and 720),
	CONSTRAINT "rst_bookings_seated_check" CHECK ("status" <> 'seated' or "tab_id" is not null),
	CONSTRAINT "rst_bookings_created_by_kind_check" CHECK ("created_by_kind" in ('member', 'operator', 'device', 'customer', 'api_key', 'webhook', 'system'))
);
--> statement-breakpoint
CREATE TABLE "rst_deliveries" (
	"draft_id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"customer_id" varchar(24),
	"name" varchar(80) NOT NULL,
	"phone" varchar(30),
	"address" varchar(500),
	"landmark" varchar(200),
	"note" varchar(500),
	"scheduled_for" timestamp with time zone,
	"fire_at" timestamp with time zone,
	"fired_at" timestamp with time zone,
	"rider_id" varchar(24),
	"assigned_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"out_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"fail_reason" varchar(300),
	"cancelled_at" timestamp with time zone,
	"cancel_reason" varchar(300),
	"sale_id" varchar(24),
	"collected_method" text,
	"collected_amount" numeric(19,4),
	"handed_in_at" timestamp with time zone,
	"handed_in_by" varchar(24),
	"handed_in_register_id" varchar(24),
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" varchar(24),
	"created_by_kind" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_deliveries_kind_check" CHECK ("kind" in ('delivery', 'pickup')),
	CONSTRAINT "rst_deliveries_status_check" CHECK ("status" in ('received', 'preparing', 'ready', 'out_for_delivery', 'delivered', 'failed', 'cancelled')),
	CONSTRAINT "rst_deliveries_address_check" CHECK ("kind" <> 'delivery' or "address" is not null),
	CONSTRAINT "rst_deliveries_pickup_check" CHECK ("kind" = 'delivery' or ("status" not in ('out_for_delivery', 'failed') and "rider_id" is null)),
	CONSTRAINT "rst_deliveries_out_check" CHECK ("status" not in ('out_for_delivery', 'failed') or "rider_id" is not null),
	CONSTRAINT "rst_deliveries_failed_check" CHECK ("status" <> 'failed' or "fail_reason" is not null),
	CONSTRAINT "rst_deliveries_cancelled_check" CHECK (("status" = 'cancelled') = ("cancelled_at" is not null)),
	CONSTRAINT "rst_deliveries_schedule_check" CHECK (("scheduled_for" is null) = ("fire_at" is null)),
	CONSTRAINT "rst_deliveries_collected_check" CHECK (("collected_method" is null) = ("collected_amount" is null) and ("collected_amount" is null or "collected_amount" >= 0)),
	CONSTRAINT "rst_deliveries_handed_in_check" CHECK ("handed_in_at" is null or ("sale_id" is not null and "collected_method" is not null)),
	CONSTRAINT "rst_deliveries_version_check" CHECK ("version" >= 1),
	CONSTRAINT "rst_deliveries_created_by_kind_check" CHECK ("created_by_kind" is null or "created_by_kind" in ('member', 'operator', 'device', 'customer', 'api_key', 'webhook', 'system'))
);
--> statement-breakpoint
CREATE TABLE "rst_tab_parts" (
	"id" varchar(24) PRIMARY KEY,
	"draft_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"number" smallint NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"tip" numeric(19,4) DEFAULT '0' NOT NULL,
	"bill_total" numeric(19,4) NOT NULL,
	"seat" smallint,
	"tenders" jsonb NOT NULL,
	"register_id" varchar(24) NOT NULL,
	"register_session_id" varchar(24),
	"request_key" varchar(64) NOT NULL,
	"status" text DEFAULT 'paid' NOT NULL,
	"taken_by" varchar(24),
	"taken_at" timestamp with time zone NOT NULL,
	"voided_by" varchar(24),
	"voided_at" timestamp with time zone,
	"void_reason" varchar(500),
	"sale_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_tab_parts_number_check" CHECK ("number" between 1 and 500),
	CONSTRAINT "rst_tab_parts_amounts_check" CHECK ("amount" > 0 and "tip" >= 0 and "bill_total" >= 0),
	CONSTRAINT "rst_tab_parts_status_check" CHECK ("status" in ('paid', 'void'))
);
--> statement-breakpoint
CREATE TABLE "rst_tip_payouts" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"staff_id" varchar(24) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"register_session_id" varchar(24),
	"note" varchar(300),
	"status" text DEFAULT 'paid' NOT NULL,
	"paid_by" varchar(24) NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"client_request_id" varchar(64) NOT NULL,
	"voided_by" varchar(24),
	"voided_at" timestamp with time zone,
	"void_reason" varchar(300),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_tip_payouts_status_check" CHECK ("status" in ('paid', 'void')),
	CONSTRAINT "rst_tip_payouts_amount_check" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "rst_tips" (
	"id" varchar(24) PRIMARY KEY,
	"sale_id" varchar(24) NOT NULL,
	"draft_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"staff_id" varchar(24) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"method" varchar(40) NOT NULL,
	"register_session_id" varchar(24),
	"voided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_tips_amount_check" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "rst_waitlist" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"name" varchar(80) NOT NULL,
	"phone" varchar(30),
	"customer_id" varchar(24),
	"party_size" integer NOT NULL,
	"quoted_minutes" integer,
	"note" varchar(1000),
	"status" text DEFAULT 'waiting' NOT NULL,
	"table_id" varchar(24),
	"tab_id" varchar(24),
	"created_by" varchar(24),
	"created_by_kind" text,
	"seated_at" timestamp with time zone,
	"left_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_waitlist_status_check" CHECK ("status" in ('waiting', 'seated', 'left', 'cancelled')),
	CONSTRAINT "rst_waitlist_party_size_check" CHECK ("party_size" between 1 and 500),
	CONSTRAINT "rst_waitlist_quoted_check" CHECK ("quoted_minutes" is null or "quoted_minutes" between 0 and 600),
	CONSTRAINT "rst_waitlist_seated_check" CHECK ("status" <> 'seated' or "tab_id" is not null),
	CONSTRAINT "rst_waitlist_created_by_kind_check" CHECK ("created_by_kind" in ('member', 'operator', 'device', 'customer', 'api_key', 'webhook', 'system'))
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "allergens" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "prep_instructions" varchar(200);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "allergen_note" varchar(200);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "dietary" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
CREATE INDEX "rst_bookings_location_starts_idx" ON "rst_bookings" ("location_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_bookings_deposit_receipt_key" ON "rst_bookings" ("deposit_receipt_id") WHERE "deposit_receipt_id" is not null;--> statement-breakpoint
CREATE INDEX "rst_bookings_table_starts_idx" ON "rst_bookings" ("table_id","starts_at") WHERE "table_id" is not null and "status" in ('booked', 'seated');--> statement-breakpoint
CREATE UNIQUE INDEX "rst_bookings_tab_key" ON "rst_bookings" ("tab_id") WHERE "tab_id" is not null;--> statement-breakpoint
CREATE INDEX "rst_deliveries_location_status_idx" ON "rst_deliveries" ("location_id","status","created_at");--> statement-breakpoint
CREATE INDEX "rst_deliveries_rider_idx" ON "rst_deliveries" ("rider_id","status") WHERE "rider_id" is not null;--> statement-breakpoint
CREATE INDEX "rst_deliveries_fire_idx" ON "rst_deliveries" ("fire_at") WHERE "fire_at" is not null and "fired_at" is null;--> statement-breakpoint
CREATE INDEX "rst_deliveries_customer_idx" ON "rst_deliveries" ("customer_id","created_at") WHERE "customer_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "rst_deliveries_sale_key" ON "rst_deliveries" ("sale_id") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "rst_tab_parts_request_key" ON "rst_tab_parts" ("draft_id","request_key");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_tab_parts_number_key" ON "rst_tab_parts" ("draft_id","number");--> statement-breakpoint
CREATE INDEX "rst_tab_parts_sale_idx" ON "rst_tab_parts" ("sale_id") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "rst_tip_payouts_client_request_id_key" ON "rst_tip_payouts" ("client_request_id");--> statement-breakpoint
CREATE INDEX "rst_tip_payouts_staff_paid_at_idx" ON "rst_tip_payouts" ("staff_id","paid_at");--> statement-breakpoint
CREATE INDEX "rst_tip_payouts_location_paid_at_idx" ON "rst_tip_payouts" ("location_id","paid_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_tips_sale_key" ON "rst_tips" ("sale_id");--> statement-breakpoint
CREATE INDEX "rst_tips_staff_idx" ON "rst_tips" ("staff_id","created_at");--> statement-breakpoint
CREATE INDEX "rst_tips_location_idx" ON "rst_tips" ("location_id","created_at");--> statement-breakpoint
CREATE INDEX "rst_waitlist_location_status_idx" ON "rst_waitlist" ("location_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_waitlist_tab_key" ON "rst_waitlist" ("tab_id") WHERE "tab_id" is not null;--> statement-breakpoint
ALTER TABLE "rst_bookings" ADD CONSTRAINT "rst_bookings_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_bookings" ADD CONSTRAINT "rst_bookings_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "rst_tables"("id");--> statement-breakpoint
ALTER TABLE "rst_bookings" ADD CONSTRAINT "rst_bookings_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "rst_bookings" ADD CONSTRAINT "rst_bookings_tab_id_fkey" FOREIGN KEY ("tab_id") REFERENCES "sale_drafts"("id");--> statement-breakpoint
ALTER TABLE "rst_bookings" ADD CONSTRAINT "rst_bookings_deposit_receipt_id_fkey" FOREIGN KEY ("deposit_receipt_id") REFERENCES "customer_receipts"("id");--> statement-breakpoint
ALTER TABLE "rst_bookings" ADD CONSTRAINT "rst_bookings_deposit_sale_id_fkey" FOREIGN KEY ("deposit_sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "rst_deliveries" ADD CONSTRAINT "rst_deliveries_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "sale_drafts"("id");--> statement-breakpoint
ALTER TABLE "rst_deliveries" ADD CONSTRAINT "rst_deliveries_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_deliveries" ADD CONSTRAINT "rst_deliveries_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "rst_deliveries" ADD CONSTRAINT "rst_deliveries_rider_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "rst_deliveries" ADD CONSTRAINT "rst_deliveries_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "rst_deliveries" ADD CONSTRAINT "rst_deliveries_handed_in_by_fkey" FOREIGN KEY ("handed_in_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "rst_deliveries" ADD CONSTRAINT "rst_deliveries_handed_in_register_id_fkey" FOREIGN KEY ("handed_in_register_id") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "rst_tab_parts" ADD CONSTRAINT "rst_tab_parts_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "sale_drafts"("id");--> statement-breakpoint
ALTER TABLE "rst_tab_parts" ADD CONSTRAINT "rst_tab_parts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_tab_parts" ADD CONSTRAINT "rst_tab_parts_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "rst_tab_parts" ADD CONSTRAINT "rst_tab_parts_register_session_id_fkey" FOREIGN KEY ("register_session_id") REFERENCES "register_sessions"("id");--> statement-breakpoint
ALTER TABLE "rst_tab_parts" ADD CONSTRAINT "rst_tab_parts_taken_by_fkey" FOREIGN KEY ("taken_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "rst_tab_parts" ADD CONSTRAINT "rst_tab_parts_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "rst_tab_parts" ADD CONSTRAINT "rst_tab_parts_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "rst_tip_payouts" ADD CONSTRAINT "rst_tip_payouts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_tip_payouts" ADD CONSTRAINT "rst_tip_payouts_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "rst_tip_payouts" ADD CONSTRAINT "rst_tip_payouts_register_session_id_fkey" FOREIGN KEY ("register_session_id") REFERENCES "register_sessions"("id");--> statement-breakpoint
ALTER TABLE "rst_tip_payouts" ADD CONSTRAINT "rst_tip_payouts_paid_by_fkey" FOREIGN KEY ("paid_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "rst_tip_payouts" ADD CONSTRAINT "rst_tip_payouts_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "rst_tips" ADD CONSTRAINT "rst_tips_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "rst_tips" ADD CONSTRAINT "rst_tips_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_tips" ADD CONSTRAINT "rst_tips_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "rst_tips" ADD CONSTRAINT "rst_tips_register_session_id_fkey" FOREIGN KEY ("register_session_id") REFERENCES "register_sessions"("id");--> statement-breakpoint
ALTER TABLE "rst_waitlist" ADD CONSTRAINT "rst_waitlist_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_waitlist" ADD CONSTRAINT "rst_waitlist_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "rst_waitlist" ADD CONSTRAINT "rst_waitlist_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "rst_tables"("id");--> statement-breakpoint
ALTER TABLE "rst_waitlist" ADD CONSTRAINT "rst_waitlist_tab_id_fkey" FOREIGN KEY ("tab_id") REFERENCES "sale_drafts"("id");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_allergens_check" CHECK ("allergens" <@ array['gluten', 'crustaceans', 'eggs', 'fish', 'peanuts', 'soybeans', 'milk', 'nuts', 'celery', 'mustard', 'sesame', 'sulphites', 'lupin', 'molluscs']::text[]);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_dietary_check" CHECK ("dietary" <@ array['vegetarian', 'vegan', 'halal', 'gluten_free', 'spicy']::text[]);--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'quotation', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'hrApproval', 'attendanceWaiver', 'variablePayType', 'variablePayEntry', 'bonusTemplate', 'taxYear', 'taxDeclaration', 'providentFund', 'gratuity', 'payChange', 'letterTemplate', 'employeeLetter', 'appraisalForm', 'appraisalCycle', 'appraisal', 'training', 'employeeTraining', 'jobOpening', 'candidate', 'openShift', 'availability', 'expenseClaim', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon', 'promotion', 'customerTask', 'customerFeedback', 'reportSchedule', 'stockSerial', 'restaurantFloor', 'kitchenStation', 'modifierGroup', 'menuWindow', 'restaurantTab', 'kitchenTicket', 'restaurantBooking', 'restaurantWaitlist', 'restaurantChannels', 'restaurantDelivery', 'restaurantQrOrder', 'restaurantTableCall', 'appointment', 'priceList', 'salesOrder', 'salesDelivery', 'supplierItem', 'serviceJob', 'serviceJobSettings', 'warrantyClaim', 'installmentPlan', 'installmentApplication', 'installmentContract', 'installmentPayment', 'customerContract', 'digitalItem', 'codePool', 'codeImport', 'fulfilment', 'membershipPlan', 'membershipHolding', 'laundryGarment', 'laundryBatch', 'laundryPackage', 'laundryComplaint', 'laundryRoute', 'laundrySettings', 'laundryMachine', 'laundryRider', 'laundryErrand', 'laundryRiderCash', 'laundryRunOrder', 'gymGate', 'hotelStay', 'hotelFolio', 'hotelDeposit', 'hotelNightAudit', 'hotelHousekeepingTask', 'hotelRoomChecklist', 'hotelLostItem', 'hotelAgent', 'hotelChannel', 'hotelBillingSettings', 'hotelBillCorrection', 'hotelGuest', 'hotelStaySettlement', 'hotelMinibar', 'hotelAuditReview', 'cateringEvent', 'cateringPackage', 'cateringPayment', 'cateringProduction', 'cateringEquipment'));--> statement-breakpoint
ALTER TABLE "journal_lines" DROP CONSTRAINT "journal_lines_system_key_check", ADD CONSTRAINT "journal_lines_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'installment_receivable', 'supplier_scheme_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'installment_deposits', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'income_tax_payable', 'provident_fund_payable', 'gratuity_provision', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'installment_fee_income', 'other_income', 'supplier_scheme_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'catering_food_cost', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense', 'member_deposit_liability', 'member_deposits_kept', 'deposits_kept', 'repairs_maintenance', 'guest_deposit_liability', 'ota_receivable', 'agent_commission_payable', 'agent_commission_expense', 'tips_payable', 'service_charge_income'));--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_system_key_check", ADD CONSTRAINT "ledger_accounts_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'installment_receivable', 'supplier_scheme_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'installment_deposits', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'income_tax_payable', 'provident_fund_payable', 'gratuity_provision', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'installment_fee_income', 'other_income', 'supplier_scheme_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'catering_food_cost', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense', 'member_deposit_liability', 'member_deposits_kept', 'deposits_kept', 'repairs_maintenance', 'guest_deposit_liability', 'ota_receivable', 'agent_commission_payable', 'agent_commission_expense', 'tips_payable', 'service_charge_income'));