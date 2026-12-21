CREATE TABLE "appointment_change_requests" (
	"id" varchar(24) PRIMARY KEY,
	"appointment_id" varchar(24) NOT NULL,
	"requested_starts_at" timestamp with time zone NOT NULL,
	"requested_employee_id" varchar(24),
	"note" varchar(500),
	"status" text DEFAULT 'open' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" varchar(24),
	"decline_message" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointment_change_requests_status_check" CHECK ("status" in ('open', 'accepted', 'declined', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "appointment_items" (
	"id" varchar(24) PRIMARY KEY,
	"appointment_id" varchar(24) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"name" varchar(200) NOT NULL,
	"employee_id" varchar(24),
	"resource_id" varchar(24),
	"level_id" varchar(24),
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"busy_from" timestamp with time zone NOT NULL,
	"busy_until" timestamp with time zone NOT NULL,
	"price" numeric(19,4) NOT NULL,
	"capacity" smallint DEFAULT 1 NOT NULL,
	"holding_id" varchar(24),
	"visit_kind" text,
	"follow_up_of" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointment_items_times_check" CHECK ("ends_at" > "starts_at" and "busy_from" <= "starts_at" and "busy_until" >= "ends_at"),
	CONSTRAINT "appointment_items_price_check" CHECK ("price" >= 0),
	CONSTRAINT "appointment_items_visit_kind_check" CHECK ("visit_kind" is null or "visit_kind" in ('new', 'follow_up', 'report')),
	CONSTRAINT "appointment_items_follow_up_check" CHECK ("follow_up_of" is null or "visit_kind" in ('follow_up', 'report'))
);
--> statement-breakpoint
CREATE TABLE "appointment_recurrences" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"frequency" text NOT NULL,
	"ends_after" integer,
	"ends_on" date,
	"anchor_starts_at" timestamp with time zone NOT NULL,
	"items" jsonb DEFAULT '[]' NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointment_recurrences_frequency_check" CHECK ("frequency" in ('weekly', 'biweekly', 'monthly')),
	CONSTRAINT "appointment_recurrences_end_check" CHECK (("ends_after" is not null) <> ("ends_on" is not null)),
	CONSTRAINT "appointment_recurrences_count_check" CHECK ("ends_after" is null or "ends_after" between 2 and 52)
);
--> statement-breakpoint
CREATE TABLE "appointment_waitlist" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"employee_id" varchar(24),
	"weekdays" jsonb DEFAULT '[]' NOT NULL,
	"from_day" date,
	"to_day" date,
	"time_of_day" text DEFAULT 'any' NOT NULL,
	"note" varchar(500),
	"status" text DEFAULT 'waiting' NOT NULL,
	"offered_starts_at" timestamp with time zone,
	"offered_employee_id" varchar(24),
	"offered_until" timestamp with time zone,
	"offer_token" varchar(40),
	"appointment_id" varchar(24),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointment_waitlist_status_check" CHECK ("status" in ('waiting', 'offered', 'booked', 'expired')),
	CONSTRAINT "appointment_waitlist_time_check" CHECK ("time_of_day" in ('any', 'morning', 'afternoon', 'evening')),
	CONSTRAINT "appointment_waitlist_days_check" CHECK ("from_day" is null or "to_day" is null or "to_day" >= "from_day"),
	CONSTRAINT "appointment_waitlist_offer_check" CHECK ("status" <> 'offered' or ("offered_starts_at" is not null and "offered_until" is not null))
);
--> statement-breakpoint
CREATE TABLE "appointments" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(20) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'confirmed' NOT NULL,
	"source" text DEFAULT 'staff' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"total" numeric(19,4) DEFAULT '0' NOT NULL,
	"note" varchar(1000),
	"staff_note" varchar(1000),
	"recurrence_id" varchar(24),
	"recurrence_index" integer,
	"deposit_status" text,
	"deposit_amount" numeric(19,4),
	"deposit_request_id" varchar(24),
	"deposit_receipt_id" varchar(24),
	"deposit_settled_at" timestamp with time zone,
	"hold_expires_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"checked_in_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"no_show_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" varchar(24),
	"cancelled_by_customer" boolean DEFAULT false NOT NULL,
	"cancel_reason" varchar(200),
	"policy_outcome" text,
	"fee_amount" numeric(19,4),
	"fee_kept" numeric(19,4),
	"fee_sale_id" varchar(24),
	"sale_id" varchar(24),
	"confirmation_sent_at" timestamp with time zone,
	"reminder24_sent_at" timestamp with time zone,
	"reminder2_sent_at" timestamp with time zone,
	"request_key" varchar(64),
	"public_token" varchar(40),
	"created_by" varchar(24),
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointments_status_check" CHECK ("status" in ('requested', 'confirmed', 'checked_in', 'in_progress', 'completed', 'no_show', 'cancelled')),
	CONSTRAINT "appointments_source_check" CHECK ("source" in ('staff', 'booking_page', 'portal')),
	CONSTRAINT "appointments_times_check" CHECK ("ends_at" > "starts_at"),
	CONSTRAINT "appointments_total_check" CHECK ("total" >= 0),
	CONSTRAINT "appointments_deposit_status_check" CHECK ("deposit_status" is null or "deposit_status" in ('due', 'paid', 'kept', 'refunded')),
	CONSTRAINT "appointments_deposit_amount_check" CHECK (("deposit_status" is null) = ("deposit_amount" is null) and ("deposit_amount" is null or "deposit_amount" > 0)),
	CONSTRAINT "appointments_policy_outcome_check" CHECK ("policy_outcome" is null or "policy_outcome" in ('free', 'late', 'no_show')),
	CONSTRAINT "appointments_cancelled_check" CHECK ("status" <> 'cancelled' or "cancelled_at" is not null),
	CONSTRAINT "appointments_version_check" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE TABLE "resources" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(80) NOT NULL,
	"resource_type" varchar(40) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"capacity" smallint DEFAULT 1 NOT NULL,
	"colour" varchar(16),
	"is_bookable" boolean DEFAULT true NOT NULL,
	"blocks" jsonb DEFAULT '[]' NOT NULL,
	"guard_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resources_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "resources_capacity_check" CHECK ("capacity" between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "service_level_prices" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"level_id" varchar(24) NOT NULL,
	"price" numeric(19,4) NOT NULL,
	"duration_minutes" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_level_prices_price_check" CHECK ("price" >= 0),
	CONSTRAINT "service_level_prices_duration_check" CHECK ("duration_minutes" is null or "duration_minutes" between 5 and 480)
);
--> statement-breakpoint
CREATE TABLE "service_resources" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"resource_id" varchar(24),
	"resource_type" varchar(40),
	"quantity" smallint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_resources_target_check" CHECK (("resource_id" is not null) <> ("resource_type" is not null)),
	CONSTRAINT "service_resources_quantity_check" CHECK ("quantity" between 1 and 20)
);
--> statement-breakpoint
CREATE TABLE "service_settings" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"is_bookable" boolean DEFAULT false NOT NULL,
	"duration_minutes" integer DEFAULT 30 NOT NULL,
	"buffer_before_minutes" smallint DEFAULT 0 NOT NULL,
	"buffer_after_minutes" smallint DEFAULT 0 NOT NULL,
	"capacity" smallint DEFAULT 1 NOT NULL,
	"colour" varchar(16),
	"skills_needed" jsonb DEFAULT '[]' NOT NULL,
	"level_pricing" boolean DEFAULT false NOT NULL,
	"bookable_online" boolean DEFAULT false NOT NULL,
	"deposit_kind" text DEFAULT 'none' NOT NULL,
	"deposit_value" numeric(19,4),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_settings_duration_check" CHECK ("duration_minutes" between 5 and 480),
	CONSTRAINT "service_settings_buffers_check" CHECK ("buffer_before_minutes" between 0 and 240 and "buffer_after_minutes" between 0 and 240),
	CONSTRAINT "service_settings_capacity_check" CHECK ("capacity" between 1 and 200),
	CONSTRAINT "service_settings_deposit_kind_check" CHECK ("deposit_kind" in ('none', 'fixed', 'percent')),
	CONSTRAINT "service_settings_deposit_value_check" CHECK (("deposit_kind" = 'none' and "deposit_value" is null) or ("deposit_kind" = 'fixed' and "deposit_value" > 0) or ("deposit_kind" = 'percent' and "deposit_value" > 0 and "deposit_value" <= 100))
);
--> statement-breakpoint
CREATE TABLE "staff_service_levels" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"level_id" varchar(24),
	"is_bookable" boolean DEFAULT false NOT NULL,
	"bookable_online" boolean DEFAULT true NOT NULL,
	"guard_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "staff_skills" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"skill" varchar(60),
	"product_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_skills_kind_check" CHECK ("kind" in ('skill', 'service')),
	CONSTRAINT "staff_skills_shape_check" CHECK (("kind" = 'skill' and "skill" is not null and "product_id" is null) or ("kind" = 'service' and "product_id" is not null and "skill" is null))
);
--> statement-breakpoint
CREATE TABLE "doctor_profiles" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"display_name" varchar(80),
	"specialty" varchar(80),
	"degrees" varchar(200),
	"registration_no" varchar(40),
	"chambers" jsonb DEFAULT '[]' NOT NULL,
	"consultation_product_id" varchar(24),
	"new_fee" numeric(19,4),
	"follow_up_fee" numeric(19,4),
	"follow_up_days" smallint,
	"report_fee" numeric(19,4),
	"report_days" smallint,
	"own_serial" boolean DEFAULT false NOT NULL,
	"consultation_share_pct" numeric(9,4),
	"lab_share_pct" numeric(9,4),
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doctor_profiles_fees_check" CHECK (coalesce("new_fee", 0) >= 0 and coalesce("follow_up_fee", 0) >= 0 and coalesce("report_fee", 0) >= 0),
	CONSTRAINT "doctor_profiles_windows_check" CHECK (("follow_up_fee" is null) = ("follow_up_days" is null) and ("report_fee" is null) = ("report_days" is null) and coalesce("follow_up_days", 1) between 1 and 90 and coalesce("report_days", 1) between 1 and 90),
	CONSTRAINT "doctor_profiles_share_check" CHECK (coalesce("consultation_share_pct", 0) between 0 and 100 and coalesce("lab_share_pct", 0) between 0 and 100),
	CONSTRAINT "doctor_profiles_fee_needs_service_check" CHECK ("new_fee" is null or "consultation_product_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "clinical_encounters" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"appointment_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"doctor_employee_id" varchar(24),
	"status" text DEFAULT 'open' NOT NULL,
	"visit_at" timestamp with time zone DEFAULT now() NOT NULL,
	"complaint" varchar(1000),
	"bp_systolic" smallint,
	"bp_diastolic" smallint,
	"pulse" smallint,
	"temperature_c" numeric(4,1),
	"weight_kg" numeric(6,2),
	"vitals_by" varchar(24),
	"vitals_at" timestamp with time zone,
	"diagnosis" varchar(1000),
	"note" varchar(4000),
	"plan" varchar(2000),
	"follow_up_on" date,
	"referral" varchar(500),
	"prescription" jsonb DEFAULT '[]' NOT NULL,
	"note_by" varchar(24),
	"note_at" timestamp with time zone,
	"signed_by" varchar(24),
	"signed_at" timestamp with time zone,
	"voided_by" varchar(24),
	"voided_at" timestamp with time zone,
	"void_reason" varchar(200),
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clinical_encounters_status_check" CHECK ("status" in ('open', 'signed', 'void')),
	CONSTRAINT "clinical_encounters_signed_check" CHECK (("status" = 'open') or ("status" = 'void') or ("signed_at" is not null and "signed_by" is not null)),
	CONSTRAINT "clinical_encounters_vitals_check" CHECK (coalesce("bp_systolic", 100) between 30 and 300 and coalesce("bp_diastolic", 60) between 10 and 200 and coalesce("pulse", 70) between 10 and 300 and coalesce("temperature_c", 37) between 25 and 45 and coalesce("weight_kg", 1) between 0.2 and 500)
);
--> statement-breakpoint
CREATE TABLE "clinical_record_revisions" (
	"id" varchar(24) PRIMARY KEY,
	"encounter_id" varchar(24) NOT NULL,
	"revision" integer NOT NULL,
	"kind" text NOT NULL,
	"actor_user_id" varchar(24),
	"actor_name" varchar(200) NOT NULL,
	"reason" varchar(200),
	"before" jsonb,
	"after" jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clinical_record_revisions_kind_check" CHECK ("kind" in ('vitals', 'note', 'sign', 'amend', 'void'))
);
--> statement-breakpoint
CREATE TABLE "doctor_settlements" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"month" date NOT NULL,
	"consultation_billed" numeric(19,4) NOT NULL,
	"lab_billed" numeric(19,4) NOT NULL,
	"refunds" numeric(19,4) NOT NULL,
	"share" numeric(19,4) NOT NULL,
	"retained" numeric(19,4) NOT NULL,
	"consultation_rate" numeric(9,4) NOT NULL,
	"lab_rate" numeric(9,4) NOT NULL,
	"lines" jsonb NOT NULL,
	"status" text DEFAULT 'closed' NOT NULL,
	"closed_by" varchar(24),
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_by" varchar(24),
	"paid_at" timestamp with time zone,
	"paid_reference" varchar(120),
	"voided_by" varchar(24),
	"voided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doctor_settlements_status_check" CHECK ("status" in ('closed', 'paid', 'void')),
	CONSTRAINT "doctor_settlements_balance_check" CHECK ("consultation_billed" + "lab_billed" - "refunds" = "share" + "retained"),
	CONSTRAINT "doctor_settlements_paid_check" CHECK ("status" <> 'paid' or "paid_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "lab_order_items" (
	"id" varchar(24) PRIMARY KEY,
	"order_id" varchar(24) NOT NULL,
	"position" smallint NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"name" varchar(300) NOT NULL,
	"price" numeric(19,4) NOT NULL,
	"status" text DEFAULT 'ordered' NOT NULL,
	"sale_id" varchar(24),
	"billed_at" timestamp with time zone,
	"collected_at" timestamp with time zone,
	"collected_by" varchar(24),
	"result_text" varchar(4000),
	"result_file_id" varchar(24),
	"resulted_at" timestamp with time zone,
	"resulted_by" varchar(24),
	"released_at" timestamp with time zone,
	"released_by" varchar(24),
	"notified_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lab_order_items_status_check" CHECK ("status" in ('ordered', 'collected', 'resulted', 'released', 'cancelled')),
	CONSTRAINT "lab_order_items_price_check" CHECK ("price" >= 0),
	CONSTRAINT "lab_order_items_billed_check" CHECK (("sale_id" is null) = ("billed_at" is null)),
	CONSTRAINT "lab_order_items_result_check" CHECK ("status" not in ('resulted', 'released') or ("resulted_at" is not null and ("result_text" is not null or "result_file_id" is not null)))
);
--> statement-breakpoint
CREATE TABLE "lab_orders" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"encounter_id" varchar(24),
	"ordered_by_employee_id" varchar(24),
	"status" text DEFAULT 'open' NOT NULL,
	"note" varchar(500),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lab_orders_status_check" CHECK ("status" in ('open', 'completed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "queue_branch_settings" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"reset_at" varchar(5) DEFAULT '00:00' NOT NULL,
	"ask_phone" boolean DEFAULT false NOT NULL,
	"print_tickets" boolean DEFAULT false NOT NULL,
	"printer_id" varchar(24),
	"ticket_header" varchar(200),
	"ticket_footer" varchar(200),
	"speak_numbers" boolean DEFAULT true NOT NULL,
	"voice_language" varchar(16),
	"no_show_minutes" integer DEFAULT 3 NOT NULL,
	"max_recalls" integer DEFAULT 2 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "queue_branch_settings_reset_check" CHECK ("reset_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "queue_branch_settings_calling_check" CHECK ("no_show_minutes" between 1 and 120 and "max_recalls" between 0 and 10)
);
--> statement-breakpoint
CREATE TABLE "queue_counters" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"name" varchar(80) NOT NULL,
	"board_label" varchar(8) NOT NULL,
	"service_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'closed' NOT NULL,
	"staff_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "queue_counters_status_check" CHECK ("status" in ('open', 'closed', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "queue_services" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"letter" varchar(1) NOT NULL,
	"name" varchar(80) NOT NULL,
	"avg_minutes" integer DEFAULT 5 NOT NULL,
	"colour" varchar(16),
	"note" varchar(160),
	"status" text DEFAULT 'active' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"employee_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "queue_services_status_check" CHECK ("status" in ('active', 'paused', 'archived')),
	CONSTRAINT "queue_services_letter_check" CHECK ("letter" ~ '^[A-Z]$'),
	CONSTRAINT "queue_services_minutes_check" CHECK ("avg_minutes" between 1 and 240)
);
--> statement-breakpoint
CREATE TABLE "queue_tickets" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"service_id" varchar(24) NOT NULL,
	"business_date" varchar(10) NOT NULL,
	"seq" integer NOT NULL,
	"label" varchar(12) NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"source" text DEFAULT 'kiosk' NOT NULL,
	"phone" varchar(32),
	"public_token" varchar(32) NOT NULL,
	"counter_id" varchar(24),
	"called_by" varchar(24),
	"issued_at" timestamp with time zone NOT NULL,
	"queued_at" timestamp with time zone NOT NULL,
	"called_at" timestamp with time zone,
	"served_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"recalls" integer DEFAULT 0 NOT NULL,
	"transferred_from_service_id" varchar(24),
	"appointment_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "queue_tickets_status_check" CHECK ("status" in ('waiting', 'called', 'serving', 'served', 'no_show', 'transferred', 'left')),
	CONSTRAINT "queue_tickets_source_check" CHECK ("source" in ('kiosk', 'page', 'counter')),
	CONSTRAINT "queue_tickets_seq_check" CHECK ("seq" between 1 and 9999 and "recalls" >= 0)
);
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "appointments" jsonb DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE INDEX "appointment_change_requests_open_idx" ON "appointment_change_requests" ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "appointment_change_requests_one_open_key" ON "appointment_change_requests" ("appointment_id") WHERE "status" = 'open';--> statement-breakpoint
CREATE INDEX "appointment_items_appointment_idx" ON "appointment_items" ("appointment_id","position");--> statement-breakpoint
CREATE INDEX "appointment_items_employee_idx" ON "appointment_items" ("employee_id","busy_from") WHERE "employee_id" is not null;--> statement-breakpoint
CREATE INDEX "appointment_items_resource_idx" ON "appointment_items" ("resource_id","busy_from") WHERE "resource_id" is not null;--> statement-breakpoint
CREATE INDEX "appointment_items_product_idx" ON "appointment_items" ("product_id","starts_at");--> statement-breakpoint
CREATE INDEX "appointment_items_follow_up_of_idx" ON "appointment_items" ("follow_up_of") WHERE "follow_up_of" is not null;--> statement-breakpoint
CREATE INDEX "appointment_waitlist_open_idx" ON "appointment_waitlist" ("location_id","product_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "appointment_waitlist_offer_token_key" ON "appointment_waitlist" ("offer_token") WHERE "offer_token" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "appointments_number_key" ON "appointments" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "appointments_request_key" ON "appointments" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "appointments_public_token_key" ON "appointments" ("public_token") WHERE "public_token" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "appointments_deposit_request_key" ON "appointments" ("deposit_request_id") WHERE "deposit_request_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "appointments_sale_key" ON "appointments" ("sale_id") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "appointments_fee_sale_key" ON "appointments" ("fee_sale_id") WHERE "fee_sale_id" is not null;--> statement-breakpoint
CREATE INDEX "appointments_location_starts_idx" ON "appointments" ("location_id","starts_at");--> statement-breakpoint
CREATE INDEX "appointments_customer_idx" ON "appointments" ("customer_id","starts_at");--> statement-breakpoint
CREATE INDEX "appointments_status_starts_idx" ON "appointments" ("status","starts_at");--> statement-breakpoint
CREATE INDEX "appointments_series_idx" ON "appointments" ("recurrence_id","recurrence_index") WHERE "recurrence_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "resources_name_key" ON "resources" ("location_id",lower("name"));--> statement-breakpoint
CREATE INDEX "resources_type_idx" ON "resources" ("location_id","resource_type");--> statement-breakpoint
CREATE UNIQUE INDEX "service_level_prices_key" ON "service_level_prices" ("product_id","level_id");--> statement-breakpoint
CREATE INDEX "service_resources_product_idx" ON "service_resources" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_settings_product_key" ON "service_settings" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_service_levels_employee_key" ON "staff_service_levels" ("employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_skills_key" ON "staff_skills" ("employee_id","kind",coalesce(lower("skill"), ''),coalesce("product_id", ''));--> statement-breakpoint
CREATE INDEX "staff_skills_product_idx" ON "staff_skills" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "doctor_profiles_employee_key" ON "doctor_profiles" ("employee_id");--> statement-breakpoint
CREATE INDEX "doctor_profiles_consultation_product_idx" ON "doctor_profiles" ("consultation_product_id") WHERE "consultation_product_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "clinical_encounters_appointment_key" ON "clinical_encounters" ("appointment_id") WHERE "appointment_id" is not null and "status" <> 'void';--> statement-breakpoint
CREATE INDEX "clinical_encounters_customer_visit_idx" ON "clinical_encounters" ("customer_id","visit_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "clinical_encounters_doctor_visit_idx" ON "clinical_encounters" ("doctor_employee_id","visit_at" DESC NULLS LAST) WHERE "doctor_employee_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "clinical_record_revisions_key" ON "clinical_record_revisions" ("encounter_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "doctor_settlements_month_key" ON "doctor_settlements" ("employee_id","month") WHERE "status" <> 'void';--> statement-breakpoint
CREATE UNIQUE INDEX "lab_order_items_position_key" ON "lab_order_items" ("order_id","position");--> statement-breakpoint
CREATE INDEX "lab_order_items_sale_idx" ON "lab_order_items" ("sale_id") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE INDEX "lab_order_items_status_idx" ON "lab_order_items" ("status") WHERE "status" in ('ordered', 'collected', 'resulted');--> statement-breakpoint
CREATE INDEX "lab_orders_customer_idx" ON "lab_orders" ("customer_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "lab_orders_encounter_idx" ON "lab_orders" ("encounter_id") WHERE "encounter_id" is not null;--> statement-breakpoint
CREATE INDEX "lab_orders_open_idx" ON "lab_orders" ("location_id","created_at") WHERE "status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "queue_branch_settings_location_key" ON "queue_branch_settings" ("location_id");--> statement-breakpoint
CREATE INDEX "queue_counters_location_idx" ON "queue_counters" ("location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "queue_services_letter_key" ON "queue_services" ("location_id","letter") WHERE "status" <> 'archived';--> statement-breakpoint
CREATE UNIQUE INDEX "queue_services_employee_key" ON "queue_services" ("location_id","employee_id") WHERE "employee_id" is not null and "status" <> 'archived';--> statement-breakpoint
CREATE INDEX "queue_services_employee_idx" ON "queue_services" ("employee_id") WHERE "employee_id" is not null;--> statement-breakpoint
CREATE INDEX "queue_services_location_idx" ON "queue_services" ("location_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "queue_tickets_number_key" ON "queue_tickets" ("service_id","business_date","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "queue_tickets_public_token_key" ON "queue_tickets" ("public_token");--> statement-breakpoint
CREATE UNIQUE INDEX "queue_tickets_appointment_key" ON "queue_tickets" ("appointment_id") WHERE "appointment_id" is not null;--> statement-breakpoint
CREATE INDEX "queue_tickets_waiting_idx" ON "queue_tickets" ("location_id","service_id","queued_at") WHERE "status" = 'waiting';--> statement-breakpoint
CREATE INDEX "queue_tickets_counter_idx" ON "queue_tickets" ("counter_id","status");--> statement-breakpoint
CREATE INDEX "queue_tickets_location_day_idx" ON "queue_tickets" ("location_id","business_date","issued_at");--> statement-breakpoint
ALTER TABLE "appointment_change_requests" ADD CONSTRAINT "appointment_change_requests_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id");--> statement-breakpoint
ALTER TABLE "appointment_change_requests" ADD CONSTRAINT "appointment_change_requests_employee_id_fkey" FOREIGN KEY ("requested_employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "appointment_change_requests" ADD CONSTRAINT "appointment_change_requests_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "appointment_items" ADD CONSTRAINT "appointment_items_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id");--> statement-breakpoint
ALTER TABLE "appointment_items" ADD CONSTRAINT "appointment_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "appointment_items" ADD CONSTRAINT "appointment_items_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "appointment_items" ADD CONSTRAINT "appointment_items_resource_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "resources"("id");--> statement-breakpoint
ALTER TABLE "appointment_items" ADD CONSTRAINT "appointment_items_follow_up_of_fkey" FOREIGN KEY ("follow_up_of") REFERENCES "appointments"("id");--> statement-breakpoint
ALTER TABLE "appointment_recurrences" ADD CONSTRAINT "appointment_recurrences_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "appointment_recurrences" ADD CONSTRAINT "appointment_recurrences_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "appointment_recurrences" ADD CONSTRAINT "appointment_recurrences_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "appointment_waitlist" ADD CONSTRAINT "appointment_waitlist_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "appointment_waitlist" ADD CONSTRAINT "appointment_waitlist_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "appointment_waitlist" ADD CONSTRAINT "appointment_waitlist_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "appointment_waitlist" ADD CONSTRAINT "appointment_waitlist_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "appointment_waitlist" ADD CONSTRAINT "appointment_waitlist_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id");--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_recurrence_id_fkey" FOREIGN KEY ("recurrence_id") REFERENCES "appointment_recurrences"("id");--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_deposit_receipt_id_fkey" FOREIGN KEY ("deposit_receipt_id") REFERENCES "customer_receipts"("id");--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_fee_sale_id_fkey" FOREIGN KEY ("fee_sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "resources" ADD CONSTRAINT "resources_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "service_level_prices" ADD CONSTRAINT "service_level_prices_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "service_resources" ADD CONSTRAINT "service_resources_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "service_resources" ADD CONSTRAINT "service_resources_resource_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "resources"("id");--> statement-breakpoint
ALTER TABLE "service_settings" ADD CONSTRAINT "service_settings_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "staff_service_levels" ADD CONSTRAINT "staff_service_levels_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "staff_skills" ADD CONSTRAINT "staff_skills_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "staff_skills" ADD CONSTRAINT "staff_skills_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "doctor_profiles" ADD CONSTRAINT "doctor_profiles_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "doctor_profiles" ADD CONSTRAINT "doctor_profiles_consultation_product_id_fkey" FOREIGN KEY ("consultation_product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "clinical_encounters" ADD CONSTRAINT "clinical_encounters_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "clinical_encounters" ADD CONSTRAINT "clinical_encounters_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id");--> statement-breakpoint
ALTER TABLE "clinical_encounters" ADD CONSTRAINT "clinical_encounters_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "clinical_encounters" ADD CONSTRAINT "clinical_encounters_doctor_employee_id_fkey" FOREIGN KEY ("doctor_employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "clinical_encounters" ADD CONSTRAINT "clinical_encounters_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "clinical_record_revisions" ADD CONSTRAINT "clinical_record_revisions_encounter_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "clinical_encounters"("id");--> statement-breakpoint
ALTER TABLE "doctor_settlements" ADD CONSTRAINT "doctor_settlements_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "lab_orders"("id");--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_encounter_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "clinical_encounters"("id");--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_ordered_by_employee_id_fkey" FOREIGN KEY ("ordered_by_employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "queue_branch_settings" ADD CONSTRAINT "queue_branch_settings_location_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "queue_counters" ADD CONSTRAINT "queue_counters_location_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "queue_counters" ADD CONSTRAINT "queue_counters_staff_fkey" FOREIGN KEY ("staff_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "queue_services" ADD CONSTRAINT "queue_services_employee_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "queue_services" ADD CONSTRAINT "queue_services_location_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "queue_tickets" ADD CONSTRAINT "queue_tickets_location_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "queue_tickets" ADD CONSTRAINT "queue_tickets_service_fkey" FOREIGN KEY ("service_id") REFERENCES "queue_services"("id");--> statement-breakpoint
ALTER TABLE "queue_tickets" ADD CONSTRAINT "queue_tickets_counter_fkey" FOREIGN KEY ("counter_id") REFERENCES "queue_counters"("id");--> statement-breakpoint
ALTER TABLE "queue_tickets" ADD CONSTRAINT "queue_tickets_called_by_fkey" FOREIGN KEY ("called_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'quotation', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'hrApproval', 'attendanceWaiver', 'variablePayType', 'variablePayEntry', 'bonusTemplate', 'taxYear', 'taxDeclaration', 'providentFund', 'gratuity', 'payChange', 'letterTemplate', 'employeeLetter', 'appraisalForm', 'appraisalCycle', 'appraisal', 'training', 'employeeTraining', 'jobOpening', 'candidate', 'openShift', 'availability', 'expenseClaim', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon', 'promotion', 'customerTask', 'customerFeedback', 'reportSchedule', 'stockSerial', 'appointment'));--> statement-breakpoint
ALTER TABLE "commission_rules" DROP CONSTRAINT "commission_rules_kind_check", ADD CONSTRAINT "commission_rules_kind_check" CHECK ("kind" in ('rate', 'target_bonus', 'service'));