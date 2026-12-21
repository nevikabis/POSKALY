CREATE TABLE "push_devices" (
	"id" varchar(24) PRIMARY KEY,
	"user_id" varchar(24) NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"expiration_time" bigint,
	"session_id" text,
	"locale" text,
	"user_agent" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"failed_at" timestamp with time zone,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_devices_failure_reason_check" CHECK ("failure_reason" is null or char_length("failure_reason") <= 500)
);
--> statement-breakpoint
CREATE TABLE "report_schedules" (
	"id" varchar(24) PRIMARY KEY,
	"report_key" text NOT NULL,
	"filters" jsonb DEFAULT '{}' NOT NULL,
	"period" text NOT NULL,
	"frequency" jsonb NOT NULL,
	"hour" integer NOT NULL,
	"recipient_user_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"format" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_sent_at" timestamp with time zone,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_schedules_period_check" CHECK ("period" in ('yesterday', 'last_week', 'last_month')),
	CONSTRAINT "report_schedules_format_check" CHECK ("format" in ('pdf', 'csv')),
	CONSTRAINT "report_schedules_hour_check" CHECK ("hour" between 0 and 23)
);
--> statement-breakpoint
CREATE TABLE "stock_serial_events" (
	"id" varchar(24) PRIMARY KEY,
	"serial_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"ref_type" text NOT NULL,
	"ref_id" varchar(24),
	"ref_line_id" varchar(24),
	"from_location_id" varchar(24),
	"to_location_id" varchar(24),
	"by_user_id" varchar(24),
	"note" varchar(300),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_serial_events_kind_check" CHECK ("kind" in ('in_stock', 'in_transit', 'sold', 'returned_to_supplier', 'written_off', 'flagged', 'unflagged', 'edited')),
	CONSTRAINT "stock_serial_events_ref_type_check" CHECK ("ref_type" in ('receipt', 'sale', 'sale_return', 'void', 'transfer_out', 'transfer_in', 'supplier_return', 'adjustment', 'count', 'manual')),
	CONSTRAINT "stock_serial_events_ref_id_check" CHECK ("ref_type" = 'manual' or "ref_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "stock_serials" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"serial" varchar(80) NOT NULL,
	"serial2" varchar(80),
	"location_id" varchar(24),
	"status" text DEFAULT 'in_stock' NOT NULL,
	"unit_cost" numeric(21,6),
	"customer_id" varchar(24),
	"sale_id" varchar(24),
	"sold_at" timestamp with time zone,
	"warranty_until" date,
	"flagged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_serials_product_id_serial_key" UNIQUE("product_id","serial"),
	CONSTRAINT "stock_serials_status_check" CHECK ("status" in ('in_stock', 'in_transit', 'sold', 'returned_to_supplier', 'written_off')),
	CONSTRAINT "stock_serials_serial_check" CHECK ("serial" <> '' and ("serial2" is null or "serial2" <> '')),
	CONSTRAINT "stock_serials_in_stock_check" CHECK ("status" <> 'in_stock' or "location_id" is not null),
	CONSTRAINT "stock_serials_sold_check" CHECK ("status" <> 'sold' or "sold_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "customer_feedback" (
	"id" varchar(24) PRIMARY KEY,
	"sale_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"cashier_id" varchar(24),
	"rating" integer NOT NULL,
	"comment" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"handled_at" timestamp with time zone,
	"handled_by" varchar(24),
	CONSTRAINT "customer_feedback_rating_check" CHECK ("rating" between 1 and 5),
	CONSTRAINT "customer_feedback_comment_check" CHECK ("comment" is null or char_length("comment") <= 500),
	CONSTRAINT "customer_feedback_handled_check" CHECK ("handled_by" is null or "handled_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "customer_tasks" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"title" text NOT NULL,
	"note" text,
	"due_on" date NOT NULL,
	"assigned_to" varchar(24) NOT NULL,
	"location_id" varchar(24),
	"status" text DEFAULT 'open' NOT NULL,
	"source" text NOT NULL,
	"source_id" text,
	"created_by" varchar(24),
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_tasks_status_check" CHECK ("status" in ('open', 'done', 'cancelled')),
	CONSTRAINT "customer_tasks_source_check" CHECK ("source" in ('manual', 'feedback', 'due', 'quotation')),
	CONSTRAINT "customer_tasks_title_check" CHECK ("title" <> ''),
	CONSTRAINT "customer_tasks_source_id_check" CHECK ("source" = 'manual' or "source_id" is not null),
	CONSTRAINT "customer_tasks_done_check" CHECK (("status" = 'done') = ("done_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "promotions" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"rules" jsonb DEFAULT '{}' NOT NULL,
	"targets" jsonb DEFAULT '{}' NOT NULL,
	"excludes" jsonb DEFAULT '{}' NOT NULL,
	"location_ids" text[],
	"eligibility" jsonb DEFAULT '{"everyone":true}' NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"schedule" jsonb,
	"receipt_label" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promotions_type_check" CHECK ("type" in ('buy_x_get_y', 'quantity', 'spend', 'price')),
	CONSTRAINT "promotions_dates_check" CHECK ("starts_at" is null or "ends_at" is null or "ends_at" > "starts_at"),
	CONSTRAINT "promotions_names_check" CHECK ("name" <> '' and "receipt_label" <> '')
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "track_serials" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "warranty_months" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "scale_code" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "due_reminders_off" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "loyalty_last_activity_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "portal_token_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "feedback_opt_out" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "exclude_promoted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "push_devices_endpoint_key" ON "push_devices" ("endpoint");--> statement-breakpoint
CREATE INDEX "push_devices_user_id_is_active_idx" ON "push_devices" ("user_id","is_active");--> statement-breakpoint
CREATE INDEX "push_devices_session_id_idx" ON "push_devices" ("session_id") WHERE "session_id" is not null;--> statement-breakpoint
CREATE INDEX "report_schedules_is_active_hour_idx" ON "report_schedules" ("is_active","hour");--> statement-breakpoint
CREATE UNIQUE INDEX "products_scale_code_key" ON "products" ("scale_code") WHERE "scale_code" is not null;--> statement-breakpoint
CREATE INDEX "customers_loyalty_last_activity_at_idx" ON "customers" ("loyalty_last_activity_at") WHERE "balance_loyalty_points" > 0;--> statement-breakpoint
CREATE INDEX "stock_serial_events_serial_id_at_idx" ON "stock_serial_events" ("serial_id","at" DESC);--> statement-breakpoint
CREATE INDEX "stock_serial_events_ref_type_ref_id_idx" ON "stock_serial_events" ("ref_type","ref_id");--> statement-breakpoint
CREATE INDEX "stock_serials_serial_idx" ON "stock_serials" ("serial");--> statement-breakpoint
CREATE INDEX "stock_serials_serial2_idx" ON "stock_serials" ("serial2") WHERE "serial2" is not null;--> statement-breakpoint
CREATE INDEX "stock_serials_location_id_status_idx" ON "stock_serials" ("location_id","status");--> statement-breakpoint
CREATE INDEX "stock_serials_flagged_at_idx" ON "stock_serials" ("flagged_at") WHERE "flagged_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_feedback_sale_id_key" ON "customer_feedback" ("sale_id");--> statement-breakpoint
CREATE INDEX "customer_feedback_customer_id_at_idx" ON "customer_feedback" ("customer_id","at" DESC);--> statement-breakpoint
CREATE INDEX "customer_feedback_location_id_at_idx" ON "customer_feedback" ("location_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_tasks_open_source_key" ON "customer_tasks" ("source","source_id") WHERE "status" = 'open' and "source" <> 'manual';--> statement-breakpoint
CREATE INDEX "customer_tasks_assigned_to_status_due_on_idx" ON "customer_tasks" ("assigned_to","status","due_on");--> statement-breakpoint
CREATE INDEX "customer_tasks_status_due_on_idx" ON "customer_tasks" ("status","due_on");--> statement-breakpoint
CREATE INDEX "customer_tasks_customer_id_created_at_idx" ON "customer_tasks" ("customer_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "promotions_is_active_created_at_idx" ON "promotions" ("is_active","created_at" DESC);--> statement-breakpoint
CREATE INDEX "promotions_is_active_ends_at_idx" ON "promotions" ("is_active","ends_at");--> statement-breakpoint
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "stock_serial_events" ADD CONSTRAINT "stock_serial_events_serial_id_fkey" FOREIGN KEY ("serial_id") REFERENCES "stock_serials"("id");--> statement-breakpoint
ALTER TABLE "stock_serial_events" ADD CONSTRAINT "stock_serial_events_from_location_id_fkey" FOREIGN KEY ("from_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "stock_serial_events" ADD CONSTRAINT "stock_serial_events_to_location_id_fkey" FOREIGN KEY ("to_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "stock_serial_events" ADD CONSTRAINT "stock_serial_events_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "stock_serials" ADD CONSTRAINT "stock_serials_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "stock_serials" ADD CONSTRAINT "stock_serials_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "stock_serials" ADD CONSTRAINT "stock_serials_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "stock_serials" ADD CONSTRAINT "stock_serials_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "stock_serials" ADD CONSTRAINT "stock_serials_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "customer_feedback" ADD CONSTRAINT "customer_feedback_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "customer_feedback" ADD CONSTRAINT "customer_feedback_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_feedback" ADD CONSTRAINT "customer_feedback_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "customer_feedback" ADD CONSTRAINT "customer_feedback_cashier_id_fkey" FOREIGN KEY ("cashier_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_feedback" ADD CONSTRAINT "customer_feedback_handled_by_fkey" FOREIGN KEY ("handled_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_tasks" ADD CONSTRAINT "customer_tasks_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_tasks" ADD CONSTRAINT "customer_tasks_assigned_to_fkey" FOREIGN KEY ("assigned_to") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_tasks" ADD CONSTRAINT "customer_tasks_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "customer_tasks" ADD CONSTRAINT "customer_tasks_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_track_serials_check" CHECK (not "track_serials" or ("kind" = 'stock' and "track_stock" and not "track_batches"));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_warranty_months_check" CHECK ("warranty_months" is null or "warranty_months" between 1 and 600);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_scale_code_check" CHECK ("scale_code" ~ '^[0-9]{1,6}$');--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_portal_token_version_check" CHECK ("portal_token_version" >= 0);--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'quotation', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'hrApproval', 'attendanceWaiver', 'variablePayType', 'variablePayEntry', 'bonusTemplate', 'taxYear', 'taxDeclaration', 'providentFund', 'gratuity', 'payChange', 'letterTemplate', 'employeeLetter', 'appraisalForm', 'appraisalCycle', 'appraisal', 'training', 'employeeTraining', 'jobOpening', 'candidate', 'openShift', 'availability', 'expenseClaim', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon', 'promotion', 'customerTask', 'customerFeedback', 'reportSchedule', 'stockSerial'));--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check", ADD CONSTRAINT "notifications_type_check" CHECK ("type" in ('low_stock', 'purchase_due', 'bill_due', 'customer_due', 'register_left_open', 'oversold', 'sync_needs_review', 'cron_stale', 'system', 'store_credit_expiring', 'recurring_expense', 'out_of_stock', 'batch_expiring', 'hr_roster_published', 'hr_shift_changed', 'hr_leave_requested', 'hr_leave_decided', 'hr_missing_clock_out', 'hr_offline_punches', 'hr_document_expiring', 'hr_payslip_ready', 'hr_swap_requested', 'hr_swap_decided', 'hr_approval_needed', 'hr_approval_decided', 'hr_approval_reminder', 'hr_approval_escalated', 'hr_pay_run_returned', 'hr_probation_ending', 'hr_training_expiring', 'hr_open_shift_posted', 'hr_open_shift_assigned', 'hr_availability_decided', 'hr_appraisal_due', 'hr_appraisal_shared', 'hr_letter_issued', 'payment_received', 'points_expiring', 'feedback_request', 'low_feedback', 'customer_task_due', 'serial_conflict'));--> statement-breakpoint
ALTER TABLE "loyalty_transactions" DROP CONSTRAINT "loyalty_transactions_kind_check", ADD CONSTRAINT "loyalty_transactions_kind_check" CHECK ("kind" in ('earn', 'redeem', 'reverse', 'adjust', 'expire'));--> statement-breakpoint
-- Hand-written below (docs/CRM_PLAN.md §13.13 X0).
--
-- A serial's history is written once and never edited or deleted, as the
-- stock movements: the same guard as the append-only migration.
CREATE TRIGGER "stock_serial_events_append_only" BEFORE UPDATE OR DELETE ON "stock_serial_events"
FOR EACH ROW EXECUTE FUNCTION "append_only_guard"('Serial events are never edited or deleted: record what changed with a new event');
--> statement-breakpoint
-- Backfill (P30): each customer's last earn or redeem of points, which the
-- points' expiry counts from. Points given or taken off by hand (`adjust`)
-- and the reversals a return or a void writes leave it as it was.
-- `updated_at` is left as it was: no one edited the customer.
UPDATE "customers" AS c
SET "loyalty_last_activity_at" = t.last_at
FROM (
  SELECT "customer_id", max("at") AS last_at
  FROM "loyalty_transactions"
  WHERE "kind" IN ('earn', 'redeem')
  GROUP BY "customer_id"
) AS t
WHERE t."customer_id" = c."id";
