-- Hotel complete plan (posmic D-810–D-815, hc_a…hc_e) for Posify's one shop: no tenant_id, RLS or policies.
-- hc_a's data step is left out: it writes posmic's platform plan exceptions, which Posify does not have.
CREATE TABLE "hotel_stay_settlements" (
	"id" varchar(24) PRIMARY KEY,
	"reservation_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"folio_id" varchar(24),
	"fee" numeric(19,4) DEFAULT '0' NOT NULL,
	"advance" numeric(19,4) DEFAULT '0' NOT NULL,
	"fee_from_advance" numeric(19,4) DEFAULT '0' NOT NULL,
	"refund_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"due_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"payer_customer_id" varchar(24),
	"refund_status" text DEFAULT 'none' NOT NULL,
	"refund_error" varchar(300),
	"refund_method" varchar(30),
	"refund_reference" varchar(120),
	"refunded_at" timestamp with time zone,
	"due_status" text DEFAULT 'none' NOT NULL,
	"due_error" varchar(300),
	"due_sale_id" varchar(24),
	"due_sale_number" varchar(30),
	"due_note" varchar(300),
	"resolved_at" timestamp with time zone,
	"resolved_by" varchar(24),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_stay_settlements_kind_check" CHECK ("kind" in ('cancel', 'no_show')),
	CONSTRAINT "hotel_stay_settlements_refund_status_check" CHECK ("refund_status" in ('none', 'pending', 'failed', 'done', 'by_hand')),
	CONSTRAINT "hotel_stay_settlements_due_status_check" CHECK ("due_status" in ('none', 'pending', 'review', 'billed', 'paid', 'waived')),
	CONSTRAINT "hotel_stay_settlements_amounts_check" CHECK ("fee" >= 0 and "advance" >= 0 and "fee_from_advance" >= 0 and "refund_amount" >= 0 and "due_amount" >= 0 and "fee_from_advance" <= "advance" and "fee" = "fee_from_advance" + "due_amount")
);
--> statement-breakpoint
CREATE TABLE "hotel_bill_corrections" (
	"id" varchar(24) PRIMARY KEY,
	"kind" text NOT NULL,
	"folio_id" varchar(24) NOT NULL,
	"original_sale_id" varchar(24) NOT NULL,
	"original_sale_number" varchar(40),
	"document_id" varchar(24) NOT NULL,
	"document_number" varchar(40),
	"amount" numeric(19,4) NOT NULL,
	"reason" varchar(300) NOT NULL,
	"request_key" varchar(200) NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_bill_corrections_kind_check" CHECK ("kind" in ('credit_note', 'supplemental')),
	CONSTRAINT "hotel_bill_corrections_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "hotel_bill_corrections_reason_check" CHECK (btrim("reason") <> '')
);
--> statement-breakpoint
CREATE TABLE "hotel_billing_settings" (
	"id" varchar(24) PRIMARY KEY,
	"singleton" boolean DEFAULT true NOT NULL,
	"folio_tax_groups" jsonb DEFAULT '{}' NOT NULL,
	"service_charge_percent" numeric(9,4) DEFAULT '0' NOT NULL,
	"service_charge_on" text DEFAULT 'off' NOT NULL,
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_billing_settings_scope_check" CHECK ("service_charge_on" in ('off', 'room', 'fnb', 'both')),
	CONSTRAINT "hotel_billing_settings_percent_check" CHECK ("service_charge_percent" >= 0 and "service_charge_percent" <= 100)
);
--> statement-breakpoint
CREATE TABLE "hotel_audit_reviews" (
	"id" varchar(24) PRIMARY KEY,
	"reservation_id" varchar(24) NOT NULL,
	"audit_night" date NOT NULL,
	"arrival" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"decision" text,
	"note" varchar(300),
	"decided_by" varchar(24),
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_audit_reviews_status_check" CHECK ("status" in ('open', 'resolved')),
	CONSTRAINT "hotel_audit_reviews_decision_check" CHECK ("decision" is null or "decision" in ('no_show', 'keep', 'closed')),
	CONSTRAINT "hotel_audit_reviews_resolved_check" CHECK (("status" = 'resolved') = ("decided_at" is not null and "decision" is not null))
);
--> statement-breakpoint
CREATE TABLE "hotel_minibar_counts" (
	"id" varchar(24) PRIMARY KEY,
	"reservation_id" varchar(24) NOT NULL,
	"room_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"source" text NOT NULL,
	"task_id" varchar(24),
	"status" text DEFAULT 'counted' NOT NULL,
	"lines" jsonb DEFAULT '[]' NOT NULL,
	"total" numeric(19,4) DEFAULT '0' NOT NULL,
	"folio_id" varchar(24),
	"adjustment_id" varchar(24),
	"counted_by" varchar(24),
	"posted_at" timestamp with time zone,
	"request_key" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_minibar_counts_source_check" CHECK ("source" in ('check_out', 'stay_over')),
	CONSTRAINT "hotel_minibar_counts_status_check" CHECK ("status" in ('counted', 'posted', 'void')),
	CONSTRAINT "hotel_minibar_counts_total_check" CHECK ("total" >= 0),
	CONSTRAINT "hotel_minibar_counts_posted_check" CHECK (("status" = 'posted') = ("posted_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "hotel_room_type_minibar_items" (
	"id" varchar(24) PRIMARY KEY,
	"room_type_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"kind" text DEFAULT 'minibar' NOT NULL,
	"par_level" numeric(20,6) DEFAULT '1' NOT NULL,
	"unit_price" numeric(19,4),
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_room_type_minibar_items_kind_check" CHECK ("kind" in ('minibar', 'supply')),
	CONSTRAINT "hotel_room_type_minibar_items_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "hotel_room_type_minibar_items_par_check" CHECK ("par_level" > 0),
	CONSTRAINT "hotel_room_type_minibar_items_price_check" CHECK ("unit_price" is null or "unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "hotel_import_rows" (
	"id" varchar(24) PRIMARY KEY,
	"kind" text NOT NULL,
	"row_key" varchar(120) NOT NULL,
	"status" text NOT NULL,
	"reservation_id" varchar(24),
	"reservation_number" varchar(30),
	"folio_id" varchar(24),
	"deposit_id" varchar(24),
	"old_balance" numeric(19,4) DEFAULT '0' NOT NULL,
	"old_advance" numeric(19,4) DEFAULT '0' NOT NULL,
	"detail" jsonb DEFAULT '{}' NOT NULL,
	"error" varchar(500),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_import_rows_kind_check" CHECK ("kind" in ('booking', 'in_house', 'balance')),
	CONSTRAINT "hotel_import_rows_status_check" CHECK ("status" in ('done', 'failed')),
	CONSTRAINT "hotel_import_rows_key_check" CHECK (btrim("row_key") <> ''),
	CONSTRAINT "hotel_import_rows_money_check" CHECK ("old_balance" >= 0 and "old_advance" >= 0)
);
--> statement-breakpoint
CREATE TABLE "hotel_onboarding" (
	"id" varchar(24) PRIMARY KEY,
	"singleton" boolean DEFAULT true NOT NULL,
	"go_live_day" date,
	"first_audit_night" date,
	"ticked" jsonb DEFAULT '[]' NOT NULL,
	"note" varchar(1000),
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "hotel_guests_document_key";--> statement-breakpoint
ALTER TABLE "register_session_closings" ADD COLUMN "hotel_deposits" numeric(19,4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "register_session_closings" ADD COLUMN "hotel_deposits_cash" numeric(19,4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "register_session_closings" ADD COLUMN "hotel_payments" numeric(19,4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "register_session_closings" ADD COLUMN "hotel_payments_cash" numeric(19,4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "register_session_closings" ADD COLUMN "hotel_refunds" numeric(19,4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "register_session_closings" ADD COLUMN "hotel_refunds_cash" numeric(19,4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "hotel_guests" ADD COLUMN "id_key" varchar(80);--> statement-breakpoint
ALTER TABLE "hotel_guests" ADD COLUMN "merged_into_id" varchar(24);--> statement-breakpoint
-- HC lane C (D-812, HC-07): every active guest's document key; of guests sharing one, the oldest keeps it (the rest are
-- listed as duplicates to merge).
UPDATE "hotel_guests" g SET "id_key" = k."id_key"
FROM (
  SELECT "id",
    left("id_kind" || ':' || coalesce("id_country", '') || ':' || upper(regexp_replace("id_number", '[\s-]', '', 'g')), 80) AS "id_key",
    row_number() OVER (
      PARTITION BY "id_kind", coalesce("id_country", ''), upper(regexp_replace("id_number", '[\s-]', '', 'g'))
      ORDER BY "created_at", "id"
    ) AS "n"
  FROM "hotel_guests"
  WHERE "status" = 'active' AND "id_number" IS NOT NULL AND "id_kind" IS NOT NULL
) k
WHERE g."id" = k."id" AND k."n" = 1;--> statement-breakpoint
ALTER TABLE "hotel_reservations" ADD COLUMN "policy" jsonb;--> statement-breakpoint
ALTER TABLE "hotel_settings" ADD COLUMN "cancel_free_hours" smallint DEFAULT 24 NOT NULL;--> statement-breakpoint
ALTER TABLE "hotel_settings" ADD COLUMN "cancel_fee_percent" smallint DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "hotel_settings" ADD COLUMN "cancel_fee_nights" smallint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "hotel_settings" ADD COLUMN "no_show_fee_percent" smallint DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "hotel_settings" ADD COLUMN "no_show_fee_nights" smallint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "hotel_night_audits" ADD COLUMN "retries" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "hotel_ops_settings" ADD COLUMN "owner_self_inspect" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "hotel_ops_settings" ADD COLUMN "audit_caught_up_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_guests_id_key_key" ON "hotel_guests" ("id_key") WHERE "status" = 'active' and "id_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_stay_settlements_reservation_key" ON "hotel_stay_settlements" ("reservation_id");--> statement-breakpoint
CREATE INDEX "hotel_stay_settlements_refund_idx" ON "hotel_stay_settlements" ("refund_status") WHERE "refund_status" in ('pending', 'failed');--> statement-breakpoint
CREATE INDEX "hotel_stay_settlements_due_idx" ON "hotel_stay_settlements" ("due_status") WHERE "due_status" in ('pending', 'review');--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_bill_corrections_request_key" ON "hotel_bill_corrections" ("request_key");--> statement-breakpoint
CREATE INDEX "hotel_bill_corrections_folio_idx" ON "hotel_bill_corrections" ("folio_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_billing_settings_singleton_key" ON "hotel_billing_settings" ("singleton");--> statement-breakpoint
CREATE INDEX "hotel_money_events_session_idx" ON "hotel_money_events" ("register_session_id") WHERE "register_session_id" is not null;--> statement-breakpoint
CREATE INDEX "hotel_night_audits_status_idx" ON "hotel_night_audits" ("status") WHERE "status" <> 'done';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_audit_reviews_open_key" ON "hotel_audit_reviews" ("reservation_id") WHERE "status" = 'open';--> statement-breakpoint
CREATE INDEX "hotel_audit_reviews_status_idx" ON "hotel_audit_reviews" ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_minibar_counts_check_out_key" ON "hotel_minibar_counts" ("reservation_id","room_id") WHERE "source" = 'check_out' and "status" <> 'void';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_minibar_counts_task_key" ON "hotel_minibar_counts" ("task_id") WHERE "task_id" is not null and "status" <> 'void';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_minibar_counts_request_key" ON "hotel_minibar_counts" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "hotel_minibar_counts_reservation_idx" ON "hotel_minibar_counts" ("reservation_id","room_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_room_type_minibar_items_product_key" ON "hotel_room_type_minibar_items" ("room_type_id","product_id",coalesce("variant_id", '')) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "hotel_room_type_minibar_items_type_idx" ON "hotel_room_type_minibar_items" ("room_type_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_import_rows_key" ON "hotel_import_rows" ("kind","row_key");--> statement-breakpoint
CREATE INDEX "hotel_import_rows_reservation_idx" ON "hotel_import_rows" ("reservation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_onboarding_singleton_key" ON "hotel_onboarding" ("singleton");--> statement-breakpoint
ALTER TABLE "hotel_stay_settlements" ADD CONSTRAINT "hotel_stay_settlements_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_stay_settlements" ADD CONSTRAINT "hotel_stay_settlements_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_stay_settlements" ADD CONSTRAINT "hotel_stay_settlements_payer_id_fkey" FOREIGN KEY ("payer_customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "hotel_bill_corrections" ADD CONSTRAINT "hotel_bill_corrections_folio_id_fkey" FOREIGN KEY ("folio_id") REFERENCES "hotel_folios"("id");--> statement-breakpoint
ALTER TABLE "hotel_audit_reviews" ADD CONSTRAINT "hotel_audit_reviews_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_minibar_counts" ADD CONSTRAINT "hotel_minibar_counts_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_minibar_counts" ADD CONSTRAINT "hotel_minibar_counts_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "hotel_rooms"("id");--> statement-breakpoint
ALTER TABLE "hotel_minibar_counts" ADD CONSTRAINT "hotel_minibar_counts_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "hotel_housekeeping_tasks"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_type_minibar_items" ADD CONSTRAINT "hotel_room_type_minibar_items_room_type_id_fkey" FOREIGN KEY ("room_type_id") REFERENCES "hotel_room_types"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_type_minibar_items" ADD CONSTRAINT "hotel_room_type_minibar_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "hotel_import_rows" ADD CONSTRAINT "hotel_import_rows_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_import_rows" ADD CONSTRAINT "hotel_import_rows_folio_id_fkey" FOREIGN KEY ("folio_id") REFERENCES "hotel_folios"("id");--> statement-breakpoint
ALTER TABLE "hotel_import_rows" ADD CONSTRAINT "hotel_import_rows_deposit_id_fkey" FOREIGN KEY ("deposit_id") REFERENCES "hotel_deposits"("id");--> statement-breakpoint
ALTER TABLE "hotel_settings" ADD CONSTRAINT "hotel_settings_cancel_policy_check" CHECK ("cancel_free_hours" between 0 and 720 and "cancel_fee_percent" between 0 and 100 and "cancel_fee_nights" between 1 and 30 and "no_show_fee_percent" between 0 and 100 and "no_show_fee_nights" between 1 and 30);--> statement-breakpoint
ALTER TABLE "hotel_night_audits" ADD CONSTRAINT "hotel_night_audits_retries_check" CHECK ("retries" >= 0);--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'quotation', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'hrApproval', 'attendanceWaiver', 'variablePayType', 'variablePayEntry', 'bonusTemplate', 'taxYear', 'taxDeclaration', 'providentFund', 'gratuity', 'payChange', 'letterTemplate', 'employeeLetter', 'appraisalForm', 'appraisalCycle', 'appraisal', 'training', 'employeeTraining', 'jobOpening', 'candidate', 'openShift', 'availability', 'expenseClaim', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon', 'promotion', 'customerTask', 'customerFeedback', 'reportSchedule', 'stockSerial', 'restaurantFloor', 'kitchenStation', 'modifierGroup', 'menuWindow', 'restaurantTab', 'kitchenTicket', 'restaurantBooking', 'restaurantWaitlist', 'restaurantChannels', 'restaurantDelivery', 'appointment', 'priceList', 'salesOrder', 'salesDelivery', 'supplierItem', 'serviceJob', 'serviceJobSettings', 'warrantyClaim', 'installmentPlan', 'installmentApplication', 'installmentContract', 'installmentPayment', 'customerContract', 'digitalItem', 'codePool', 'codeImport', 'fulfilment', 'membershipPlan', 'membershipHolding', 'laundryGarment', 'laundryBatch', 'laundryPackage', 'laundryComplaint', 'laundryRoute', 'laundrySettings', 'laundryMachine', 'laundryRider', 'laundryErrand', 'laundryRiderCash', 'laundryRunOrder', 'gymGate', 'hotelStay', 'hotelFolio', 'hotelDeposit', 'hotelNightAudit', 'hotelHousekeepingTask', 'hotelRoomChecklist', 'hotelLostItem', 'hotelAgent', 'hotelChannel', 'hotelBillingSettings', 'hotelBillCorrection', 'hotelGuest', 'hotelStaySettlement', 'hotelMinibar', 'hotelAuditReview'));--> statement-breakpoint
ALTER TABLE "hotel_reservation_events" DROP CONSTRAINT "hotel_reservation_events_kind_check", ADD CONSTRAINT "hotel_reservation_events_kind_check" CHECK ("kind" in ('created', 'confirmed', 'amended', 'room_added', 'room_cancelled', 'room_assigned', 'guests_changed', 'cancelled', 'no_show', 'hold_expired', 'checked_in', 'room_moved', 'checked_out', 'agent_changed'));--> statement-breakpoint
ALTER TABLE "hotel_folio_lines" DROP CONSTRAINT "hotel_folio_lines_kind_check", ADD CONSTRAINT "hotel_folio_lines_kind_check" CHECK ("kind" in ('room_night', 'extra', 'early_check_in', 'late_check_out', 'damage', 'room_charge', 'adjustment', 'fnb'));--> statement-breakpoint
ALTER TABLE "hotel_money_events" DROP CONSTRAINT "hotel_money_events_kind_check", ADD CONSTRAINT "hotel_money_events_kind_check" CHECK ("kind" in ('deposit_charge', 'deposit_refund', 'folio_payment', 'folio_refund', 'room_charge', 'room_charge_void', 'final_bill', 'transfer', 'ota_prepaid', 'opening_balance'));--> statement-breakpoint
ALTER TABLE "hotel_night_audits" DROP CONSTRAINT "hotel_night_audits_status_check", ADD CONSTRAINT "hotel_night_audits_status_check" CHECK ("status" in ('running', 'done', 'done_with_failures'));--> statement-breakpoint
ALTER TABLE "hotel_night_audits" DROP CONSTRAINT "hotel_night_audits_done_check", ADD CONSTRAINT "hotel_night_audits_done_check" CHECK (("status" in ('done', 'done_with_failures')) = ("finished_at" is not null));--> statement-breakpoint
-- HC lane B (D-811): a hotel money event is marked posted when its journal (key hotel_money:<id>) is written, and the
-- events already posted are marked now.
CREATE OR REPLACE FUNCTION "hotel_money_event_posted"() RETURNS trigger LANGUAGE plpgsql AS $hotel_money_posted$
BEGIN
  UPDATE "hotel_money_events"
     SET "posted_at" = now()
   WHERE "id" = substr(NEW."key", 13)
     AND "posted_at" IS NULL;
  RETURN NEW;
END
$hotel_money_posted$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "journals_hotel_money_posted" ON "journals";--> statement-breakpoint
CREATE TRIGGER "journals_hotel_money_posted" AFTER INSERT ON "journals" FOR EACH ROW WHEN (NEW."key" LIKE 'hotel_money:%') EXECUTE FUNCTION "hotel_money_event_posted"();--> statement-breakpoint
UPDATE "hotel_money_events" AS e
   SET "posted_at" = j."created_at"
  FROM "journals" AS j
 WHERE j."key" = 'hotel_money:' || e."id"
   AND e."posted_at" IS NULL;
