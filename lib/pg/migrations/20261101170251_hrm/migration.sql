CREATE TABLE "commission_rules" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(80) NOT NULL,
	"kind" text NOT NULL,
	"applies_to" text NOT NULL,
	"role_id" varchar(24),
	"user_id" varchar(24),
	"scope" text DEFAULT 'all' NOT NULL,
	"scope_id" varchar(24),
	"rate" numeric(9,4),
	"period" text,
	"threshold" numeric(19,4),
	"bonus_amount" numeric(19,4),
	"bonus_rate" numeric(9,4),
	"effective_from" date NOT NULL,
	"effective_to" date,
	"is_active" boolean DEFAULT true NOT NULL,
	"by_user_id" varchar(24),
	"by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commission_rules_kind_check" CHECK ("kind" in ('rate', 'target_bonus')),
	CONSTRAINT "commission_rules_applies_to_check" CHECK ("applies_to" in ('everyone', 'role', 'person')),
	CONSTRAINT "commission_rules_scope_check" CHECK ("scope" in ('all', 'category', 'brand', 'product')),
	CONSTRAINT "commission_rules_period_check" CHECK ("period" in ('week', 'month')),
	CONSTRAINT "commission_rules_role_check" CHECK (("applies_to" = 'role') = ("role_id" is not null)),
	CONSTRAINT "commission_rules_person_check" CHECK (("applies_to" = 'person') = ("user_id" is not null)),
	CONSTRAINT "commission_rules_scope_id_check" CHECK (("scope" = 'all') = ("scope_id" is null)),
	CONSTRAINT "commission_rules_rate_check" CHECK ("kind" <> 'rate' or "rate" between 0 and 100),
	CONSTRAINT "commission_rules_bonus_check" CHECK ("kind" <> 'target_bonus' or "period" is not null),
	CONSTRAINT "commission_rules_dates_check" CHECK ("effective_to" is null or "effective_to" >= "effective_from")
);
--> statement-breakpoint
CREATE TABLE "employee_advance_recoveries" (
	"id" varchar(24) PRIMARY KEY,
	"advance_id" varchar(24) NOT NULL,
	"seq" integer NOT NULL,
	"source" text NOT NULL,
	"pay_run_item_id" varchar(24),
	"amount" numeric(19,4) NOT NULL,
	"day" date NOT NULL,
	"account_id" varchar(24),
	"account_location_id" varchar(24),
	"status" text DEFAULT 'posted' NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" text,
	"reversal_reason" varchar(500),
	"request_key" varchar(200),
	"by_user_id" varchar(24),
	"by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_advance_recoveries_seq_check" CHECK ("seq" >= 1),
	CONSTRAINT "employee_advance_recoveries_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "employee_advance_recoveries_source_check" CHECK ("source" in ('pay_run', 'cash', 'write_off')),
	CONSTRAINT "employee_advance_recoveries_status_check" CHECK ("status" in ('posted', 'reversed'))
);
--> statement-breakpoint
CREATE TABLE "employee_advances" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"employee_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"paid_account_id" varchar(24) NOT NULL,
	"account_location_id" varchar(24),
	"recovery" text NOT NULL,
	"per_run_amount" numeric(19,4),
	"recovered" numeric(19,4) DEFAULT '0' NOT NULL,
	"written_off" numeric(19,4) DEFAULT '0' NOT NULL,
	"repayment_seq" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"note" varchar(1000),
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" text,
	"reversal_reason" varchar(500),
	"request_key" varchar(200),
	"by_user_id" varchar(24),
	"by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_advances_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "employee_advances_recovery_check" CHECK ("recovery" in ('next_run', 'per_run', 'manual')),
	CONSTRAINT "employee_advances_per_run_check" CHECK ("recovery" <> 'per_run' or "per_run_amount" > 0),
	CONSTRAINT "employee_advances_status_check" CHECK ("status" in ('open', 'recovered', 'written_off', 'reversed')),
	CONSTRAINT "employee_advances_recovered_check" CHECK ("recovered" >= 0 and "written_off" >= 0 and "recovered" + "written_off" <= "amount"),
	CONSTRAINT "employee_advances_repayment_seq_check" CHECK ("repayment_seq" >= 0)
);
--> statement-breakpoint
CREATE TABLE "employee_checklist_items" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"list" text NOT NULL,
	"label" varchar(200) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"done_at" timestamp with time zone,
	"done_by_user_id" varchar(24),
	"done_by_name" text,
	CONSTRAINT "employee_checklist_items_list_check" CHECK ("list" in ('onboarding', 'offboarding'))
);
--> statement-breakpoint
CREATE TABLE "employee_documents" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"title" varchar(120) NOT NULL,
	"file_key" text NOT NULL,
	"file_name" varchar(255) NOT NULL,
	"content_type" varchar(100) NOT NULL,
	"size" integer NOT NULL,
	"expires_on" date,
	"expiry_warned_for" date,
	"uploaded_by_user_id" varchar(24),
	"uploaded_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "employee_documents_kind_check" CHECK ("kind" in ('contract', 'id', 'certificate', 'other')),
	CONSTRAINT "employee_documents_size_check" CHECK ("size" > 0)
);
--> statement-breakpoint
CREATE TABLE "employee_locations" (
	"employee_id" varchar(24),
	"location_id" varchar(24),
	"position" integer NOT NULL,
	CONSTRAINT "employee_locations_pkey" PRIMARY KEY("employee_id","location_id")
);
--> statement-breakpoint
CREATE TABLE "employee_notes" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"kind" text DEFAULT 'note' NOT NULL,
	"rating" smallint,
	"body" varchar(2000) NOT NULL,
	"by_user_id" varchar(24),
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_notes_kind_check" CHECK ("kind" in ('note', 'warning', 'praise', 'review')),
	CONSTRAINT "employee_notes_rating_check" CHECK ("rating" is null or ("kind" = 'review' and "rating" between 1 and 5))
);
--> statement-breakpoint
CREATE TABLE "employee_one_off_items" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"section" text NOT NULL,
	"name" varchar(80) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"account_id" varchar(24),
	"note" varchar(500),
	"status" text DEFAULT 'pending' NOT NULL,
	"pay_run_item_id" varchar(24),
	"created_by_user_id" varchar(24),
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_one_off_items_section_check" CHECK ("section" in ('earning', 'deduction', 'employer')),
	CONSTRAINT "employee_one_off_items_status_check" CHECK ("status" in ('pending', 'applied', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "employee_pay_items" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"section" text NOT NULL,
	"name" varchar(80) NOT NULL,
	"calc" text NOT NULL,
	"value" numeric(19,4) NOT NULL,
	"prorate" boolean NOT NULL,
	"account_id" varchar(24),
	"effective_from" date NOT NULL,
	"effective_to" date,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_pay_items_section_check" CHECK ("section" in ('earning', 'deduction', 'employer')),
	CONSTRAINT "employee_pay_items_calc_check" CHECK ("calc" in ('fixed', 'percent_of_basic', 'percent_of_gross')),
	CONSTRAINT "employee_pay_items_value_check" CHECK ("value" >= 0),
	CONSTRAINT "employee_pay_items_dates_check" CHECK ("effective_to" is null or "effective_to" >= "effective_from")
);
--> statement-breakpoint
CREATE TABLE "employee_pay_rates" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"effective_from" date NOT NULL,
	"pay_type" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"overtime_hourly_rate" numeric(19,4),
	"note" varchar(500),
	"set_by_user_id" varchar(24),
	"set_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_pay_rates_pay_type_check" CHECK ("pay_type" in ('monthly', 'hourly', 'daily')),
	CONSTRAINT "employee_pay_rates_amount_check" CHECK ("amount" >= 0),
	CONSTRAINT "employee_pay_rates_overtime_check" CHECK ("overtime_hourly_rate" is null or "overtime_hourly_rate" >= 0)
);
--> statement-breakpoint
CREATE TABLE "employees" (
	"id" varchar(24) PRIMARY KEY,
	"code" varchar(40) NOT NULL,
	"user_id" varchar(24),
	"name" text NOT NULL,
	"legal_given_name" text,
	"legal_family_name" text,
	"phone" text,
	"email" text,
	"job_title" text,
	"department_id" varchar(24),
	"manager_id" varchar(24),
	"home_location_id" varchar(24) NOT NULL,
	"employment_type" text DEFAULT 'full_time' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"hire_date" date NOT NULL,
	"end_date" date,
	"end_reason" varchar(200),
	"end_note" varchar(1000),
	"pay_frequency" text DEFAULT 'monthly' NOT NULL,
	"work_days" smallint[] DEFAULT '{1,2,3,4,5}'::smallint[] NOT NULL,
	"overtime_eligible" boolean DEFAULT true NOT NULL,
	"pin_hash" text,
	"pin_salt" text,
	"pin_set_at" timestamp with time zone,
	"pin_failed_attempts" integer DEFAULT 0 NOT NULL,
	"pin_locked_until" timestamp with time zone,
	"emergency_name" text,
	"emergency_phone" text,
	"emergency_relation" text,
	"date_of_birth" date,
	"address" text,
	"national_id" text,
	"bank_account_name" text,
	"bank_name" text,
	"bank_account_number" text,
	"bank_routing" text,
	"tax_id" text,
	"erased_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employees_employment_type_check" CHECK ("employment_type" in ('full_time', 'part_time', 'casual', 'contract')),
	CONSTRAINT "employees_status_check" CHECK ("status" in ('active', 'ended')),
	CONSTRAINT "employees_pay_frequency_check" CHECK ("pay_frequency" in ('monthly', 'biweekly', 'weekly')),
	CONSTRAINT "employees_work_days_check" CHECK ("work_days" <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]),
	CONSTRAINT "employees_end_date_check" CHECK ("end_date" is null or "end_date" >= "hire_date"),
	CONSTRAINT "employees_ended_check" CHECK ("status" <> 'ended' or "end_date" is not null),
	CONSTRAINT "employees_manager_check" CHECK ("manager_id" is null or "manager_id" <> "id"),
	CONSTRAINT "employees_pin_check" CHECK (("pin_hash" is null) = ("pin_salt" is null) and ("pin_hash" is null) = ("pin_set_at" is null)),
	CONSTRAINT "employees_pin_failed_attempts_check" CHECK ("pin_failed_attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "hr_departments" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(80) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hr_holidays" (
	"id" varchar(24) PRIMARY KEY,
	"day" date NOT NULL,
	"name" varchar(80) NOT NULL,
	"location_id" varchar(24),
	"paid" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hr_leave_ledger" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"leave_type_id" varchar(24) NOT NULL,
	"leave_year" date NOT NULL,
	"days" numeric(6,2) NOT NULL,
	"kind" text NOT NULL,
	"request_id" varchar(24),
	"pay_run_item_id" varchar(24),
	"note" varchar(500),
	"by_user_id" varchar(24),
	"by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"entry_key" varchar(200) NOT NULL,
	CONSTRAINT "hr_leave_ledger_kind_check" CHECK ("kind" in ('grant', 'accrual', 'taken', 'cancel', 'adjust', 'carry_over', 'expire', 'encash')),
	CONSTRAINT "hr_leave_ledger_half_days_check" CHECK (mod("days" * 2, 1) = 0)
);
--> statement-breakpoint
CREATE TABLE "hr_leave_requests" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"leave_type_id" varchar(24) NOT NULL,
	"from_day" date NOT NULL,
	"to_day" date NOT NULL,
	"starts_half" boolean DEFAULT false NOT NULL,
	"ends_half" boolean DEFAULT false NOT NULL,
	"days" numeric(6,2) NOT NULL,
	"reason" varchar(500),
	"status" text DEFAULT 'pending' NOT NULL,
	"document" jsonb,
	"requested_by_user_id" varchar(24),
	"requested_by_name" text,
	"decided_by_user_id" varchar(24),
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"decision_note" varchar(500),
	"version" integer DEFAULT 0 NOT NULL,
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_leave_requests_status_check" CHECK ("status" in ('pending', 'approved', 'rejected', 'cancelled')),
	CONSTRAINT "hr_leave_requests_days_check" CHECK ("to_day" >= "from_day" and "days" >= 0)
);
--> statement-breakpoint
CREATE TABLE "hr_leave_types" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(60) NOT NULL,
	"paid" boolean DEFAULT true NOT NULL,
	"yearly_days" numeric(6,2) DEFAULT '0' NOT NULL,
	"accrual" text DEFAULT 'upfront' NOT NULL,
	"carry_over_max_days" numeric(6,2),
	"allow_negative" boolean DEFAULT false NOT NULL,
	"document_after_days" smallint,
	"colour" text DEFAULT 'green' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_leave_types_accrual_check" CHECK ("accrual" in ('upfront', 'monthly')),
	CONSTRAINT "hr_leave_types_colour_check" CHECK ("colour" in ('gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple')),
	CONSTRAINT "hr_leave_types_yearly_days_check" CHECK ("yearly_days" >= 0),
	CONSTRAINT "hr_leave_types_carry_over_check" CHECK ("carry_over_max_days" is null or "carry_over_max_days" >= 0),
	CONSTRAINT "hr_leave_types_document_after_days_check" CHECK ("document_after_days" is null or "document_after_days" >= 0)
);
--> statement-breakpoint
CREATE TABLE "hr_shift_swaps" (
	"id" varchar(24) PRIMARY KEY,
	"shift_id" varchar(24) NOT NULL,
	"from_employee_id" varchar(24) NOT NULL,
	"to_employee_id" varchar(24),
	"kind" text NOT NULL,
	"to_shift_id" varchar(24),
	"status" text DEFAULT 'pending' NOT NULL,
	"note" varchar(500),
	"decided_by_user_id" varchar(24),
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_shift_swaps_kind_check" CHECK ("kind" in ('swap', 'give_away')),
	CONSTRAINT "hr_shift_swaps_status_check" CHECK ("status" in ('pending', 'accepted', 'approved', 'rejected', 'cancelled')),
	CONSTRAINT "hr_shift_swaps_to_shift_check" CHECK (("kind" = 'swap') = ("to_shift_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "hr_shift_templates" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(60) NOT NULL,
	"start_minute" smallint NOT NULL,
	"end_minute" smallint NOT NULL,
	"break_minutes" smallint DEFAULT 0 NOT NULL,
	"colour" text DEFAULT 'blue' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_shift_templates_start_minute_check" CHECK ("start_minute" between 0 and 1439),
	CONSTRAINT "hr_shift_templates_end_minute_check" CHECK ("end_minute" between 0 and 1439),
	CONSTRAINT "hr_shift_templates_break_minutes_check" CHECK ("break_minutes" between 0 and 720),
	CONSTRAINT "hr_shift_templates_colour_check" CHECK ("colour" in ('gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple'))
);
--> statement-breakpoint
CREATE TABLE "hr_shifts" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"employee_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"break_minutes" smallint DEFAULT 0 NOT NULL,
	"template_id" varchar(24),
	"label" varchar(60),
	"note" varchar(500),
	"status" text DEFAULT 'draft' NOT NULL,
	"published_at" timestamp with time zone,
	"published_by_user_id" varchar(24),
	"published_by_name" text,
	"notified_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_shifts_status_check" CHECK ("status" in ('draft', 'published', 'cancelled')),
	CONSTRAINT "hr_shifts_times_check" CHECK ("ends_at" > "starts_at"),
	CONSTRAINT "hr_shifts_break_minutes_check" CHECK ("break_minutes" between 0 and 720)
);
--> statement-breakpoint
CREATE TABLE "hr_time_breaks" (
	"id" varchar(24) PRIMARY KEY,
	"time_entry_id" varchar(24) NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"source" text DEFAULT 'till' NOT NULL,
	"start_request_key" varchar(200),
	"end_request_key" varchar(200),
	CONSTRAINT "hr_time_breaks_source_check" CHECK ("source" in ('till', 'offline', 'manual')),
	CONSTRAINT "hr_time_breaks_ends_at_check" CHECK ("ends_at" is null or "ends_at" >= "starts_at")
);
--> statement-breakpoint
CREATE TABLE "hr_time_entries" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"register_id" varchar(24),
	"day" date NOT NULL,
	"clock_in_at" timestamp with time zone NOT NULL,
	"clock_out_at" timestamp with time zone,
	"status" text DEFAULT 'open' NOT NULL,
	"in_source" text DEFAULT 'till' NOT NULL,
	"out_source" text,
	"unconfirmed" boolean DEFAULT false NOT NULL,
	"confirmed_by_user_id" varchar(24),
	"confirmed_by_name" text,
	"confirmed_at" timestamp with time zone,
	"shift_id" varchar(24),
	"in_by_user_id" varchar(24),
	"in_by_name" text,
	"out_by_user_id" varchar(24),
	"out_by_name" text,
	"edited" boolean DEFAULT false NOT NULL,
	"note" varchar(500),
	"approved_at" timestamp with time zone,
	"approved_by_user_id" varchar(24),
	"approved_by_name" text,
	"pay_run_id" varchar(24),
	"missing_notified_at" timestamp with time zone,
	"in_request_key" varchar(200),
	"out_request_key" varchar(200),
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_time_entries_status_check" CHECK ("status" in ('open', 'closed', 'missing_out')),
	CONSTRAINT "hr_time_entries_in_source_check" CHECK ("in_source" in ('till', 'offline', 'manual')),
	CONSTRAINT "hr_time_entries_out_source_check" CHECK ("out_source" in ('till', 'offline', 'manual')),
	CONSTRAINT "hr_time_entries_clock_out_check" CHECK ("clock_out_at" is null or "clock_out_at" >= "clock_in_at"),
	CONSTRAINT "hr_time_entries_closed_check" CHECK (("status" = 'closed') = ("clock_out_at" is not null)),
	CONSTRAINT "hr_time_entries_out_check" CHECK (("clock_out_at" is null) = ("out_source" is null))
);
--> statement-breakpoint
CREATE TABLE "pay_run_items" (
	"id" varchar(24) PRIMARY KEY,
	"pay_run_line_id" varchar(24) NOT NULL,
	"section" text NOT NULL,
	"kind" text NOT NULL,
	"name" varchar(120) NOT NULL,
	"quantity" numeric(12,4),
	"rate" numeric(21,6),
	"amount" numeric(19,4) NOT NULL,
	"account_id" varchar(24),
	"advance_id" varchar(24),
	"one_off_id" varchar(24),
	"source" text DEFAULT 'auto' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "pay_run_items_section_check" CHECK ("section" in ('earning', 'deduction', 'employer')),
	CONSTRAINT "pay_run_items_kind_check" CHECK ("kind" in ('basic', 'unpaid_leave', 'absence', 'overtime', 'holiday', 'paid_leave', 'commission', 'bonus', 'allowance', 'leave_encash', 'other', 'advance_recovery', 'contribution')),
	CONSTRAINT "pay_run_items_source_check" CHECK ("source" in ('auto', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "pay_run_lines" (
	"id" varchar(24) PRIMARY KEY,
	"pay_run_id" varchar(24) NOT NULL,
	"employee_id" varchar(24) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"period_key" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"employee_name" text NOT NULL,
	"employee_code" varchar(40) NOT NULL,
	"job_title" text,
	"department_name" text,
	"location_id" varchar(24) NOT NULL,
	"pay_type" text NOT NULL,
	"base_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"days_in_period" numeric(6,2) DEFAULT '0' NOT NULL,
	"days_paid" numeric(6,2) DEFAULT '0' NOT NULL,
	"worked_minutes" integer DEFAULT 0 NOT NULL,
	"overtime_minutes" integer DEFAULT 0 NOT NULL,
	"holiday_minutes" integer DEFAULT 0 NOT NULL,
	"unpaid_leave_days" numeric(6,2) DEFAULT '0' NOT NULL,
	"absent_days" numeric(6,2) DEFAULT '0' NOT NULL,
	"gross" numeric(19,4) DEFAULT '0' NOT NULL,
	"deductions" numeric(19,4) DEFAULT '0' NOT NULL,
	"net" numeric(19,4) DEFAULT '0' NOT NULL,
	"employer_cost" numeric(19,4) DEFAULT '0' NOT NULL,
	"paid" numeric(19,4) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'unpaid' NOT NULL,
	"bank" jsonb,
	"warnings" jsonb DEFAULT '[]' NOT NULL,
	"payslip_sent_at" timestamp with time zone,
	CONSTRAINT "pay_run_lines_pay_type_check" CHECK ("pay_type" in ('monthly', 'hourly', 'daily')),
	CONSTRAINT "pay_run_lines_status_check" CHECK ("status" in ('unpaid', 'part_paid', 'paid')),
	CONSTRAINT "pay_run_lines_paid_check" CHECK ("paid" >= 0)
);
--> statement-breakpoint
CREATE TABLE "pay_run_payments" (
	"id" varchar(24) PRIMARY KEY,
	"pay_run_id" varchar(24) NOT NULL,
	"pay_run_line_id" varchar(24) NOT NULL,
	"seq" integer NOT NULL,
	"day" date NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"account_id" varchar(24) NOT NULL,
	"account_location_id" varchar(24),
	"reference" varchar(120),
	"status" text DEFAULT 'posted' NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" text,
	"reversal_reason" varchar(500),
	"request_key" varchar(200),
	"by_user_id" varchar(24),
	"by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_run_payments_seq_check" CHECK ("seq" >= 1),
	CONSTRAINT "pay_run_payments_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "pay_run_payments_status_check" CHECK ("status" in ('posted', 'reversed'))
);
--> statement-breakpoint
CREATE TABLE "pay_runs" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"frequency" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"pay_day" date NOT NULL,
	"location_id" varchar(24),
	"status" text DEFAULT 'draft' NOT NULL,
	"gross" numeric(19,4) DEFAULT '0' NOT NULL,
	"deductions" numeric(19,4) DEFAULT '0' NOT NULL,
	"net" numeric(19,4) DEFAULT '0' NOT NULL,
	"employer_cost" numeric(19,4) DEFAULT '0' NOT NULL,
	"paid" numeric(19,4) DEFAULT '0' NOT NULL,
	"warnings" jsonb DEFAULT '[]' NOT NULL,
	"payment_seq" integer DEFAULT 0 NOT NULL,
	"created_by_user_id" varchar(24),
	"created_by_name" text,
	"approved_by_user_id" varchar(24),
	"approved_by_name" text,
	"approved_at" timestamp with time zone,
	"voided_by_user_id" varchar(24),
	"voided_by_name" text,
	"voided_at" timestamp with time zone,
	"void_reason" varchar(500),
	"version" integer DEFAULT 0 NOT NULL,
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_runs_frequency_check" CHECK ("frequency" in ('monthly', 'biweekly', 'weekly')),
	CONSTRAINT "pay_runs_status_check" CHECK ("status" in ('draft', 'approved', 'part_paid', 'paid', 'void')),
	CONSTRAINT "pay_runs_period_check" CHECK ("period_end" >= "period_start"),
	CONSTRAINT "pay_runs_paid_check" CHECK ("paid" >= 0),
	CONSTRAINT "pay_runs_payment_seq_check" CHECK ("payment_seq" >= 0)
);
--> statement-breakpoint
CREATE TABLE "pay_templates" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(80) NOT NULL,
	"pay_type" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"items" jsonb DEFAULT '[]' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_templates_pay_type_check" CHECK ("pay_type" in ('monthly', 'hourly', 'daily')),
	CONSTRAINT "pay_templates_amount_check" CHECK ("amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payroll_liability_payments" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"day" date NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"account_id" varchar(24) NOT NULL,
	"account_location_id" varchar(24),
	"liability_account_id" varchar(24),
	"reference" varchar(120),
	"note" varchar(1000),
	"status" text DEFAULT 'posted' NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" text,
	"reversal_reason" varchar(500),
	"request_key" varchar(200),
	"by_user_id" varchar(24),
	"by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_liability_payments_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "payroll_liability_payments_status_check" CHECK ("status" in ('posted', 'reversed'))
);
--> statement-breakpoint
CREATE TABLE "staff_commission_rates" (
	"user_id" varchar(24),
	"effective_from" date,
	"rate" numeric(9,4),
	"set_by_user_id" varchar(24),
	"set_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_commission_rates_pkey" PRIMARY KEY("user_id","effective_from"),
	CONSTRAINT "staff_commission_rates_rate_check" CHECK ("rate" is null or "rate" between 0 and 100)
);
--> statement-breakpoint
ALTER TABLE "roles" ADD COLUMN "sign_in_by_roster" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "roles" ADD COLUMN "sign_in_roster_margin_minutes" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "hr" jsonb DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE INDEX "commission_rules_active_idx" ON "commission_rules" ("is_active","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "employee_advance_recoveries_advance_id_seq_key" ON "employee_advance_recoveries" ("advance_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "employee_advance_recoveries_request_key_key" ON "employee_advance_recoveries" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "employee_advances_number_key" ON "employee_advances" ("number");--> statement-breakpoint
CREATE INDEX "employee_advances_employee_id_status_idx" ON "employee_advances" ("employee_id","status");--> statement-breakpoint
CREATE INDEX "employee_advances_day_idx" ON "employee_advances" ("day" DESC,"id" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "employee_advances_request_key_key" ON "employee_advances" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "employee_checklist_items_employee_id_list_idx" ON "employee_checklist_items" ("employee_id","list","position");--> statement-breakpoint
CREATE UNIQUE INDEX "employee_documents_file_key_key" ON "employee_documents" ("file_key");--> statement-breakpoint
CREATE INDEX "employee_documents_employee_id_created_at_idx" ON "employee_documents" ("employee_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "employee_documents_expires_on_idx" ON "employee_documents" ("expires_on") WHERE "expires_on" is not null and "deleted_at" is null;--> statement-breakpoint
CREATE INDEX "employee_locations_location_id_idx" ON "employee_locations" ("location_id");--> statement-breakpoint
CREATE INDEX "employee_notes_employee_id_created_at_idx" ON "employee_notes" ("employee_id","created_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "employee_one_off_items_employee_id_status_idx" ON "employee_one_off_items" ("employee_id","status");--> statement-breakpoint
CREATE INDEX "employee_pay_items_employee_id_idx" ON "employee_pay_items" ("employee_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "employee_pay_rates_employee_id_effective_from_key" ON "employee_pay_rates" ("employee_id","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "employees_code_key" ON "employees" ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "employees_user_id_key" ON "employees" ("user_id");--> statement-breakpoint
CREATE INDEX "employees_status_name_idx" ON "employees" ("status","name");--> statement-breakpoint
CREATE INDEX "employees_home_location_id_idx" ON "employees" ("home_location_id");--> statement-breakpoint
CREATE INDEX "employees_department_id_idx" ON "employees" ("department_id");--> statement-breakpoint
CREATE INDEX "employees_manager_id_idx" ON "employees" ("manager_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_departments_name_key" ON "hr_departments" (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "hr_holidays_day_location_key" ON "hr_holidays" ("day",coalesce("location_id", ''));--> statement-breakpoint
CREATE UNIQUE INDEX "hr_leave_ledger_entry_key_key" ON "hr_leave_ledger" ("entry_key");--> statement-breakpoint
CREATE INDEX "hr_leave_ledger_employee_type_year_idx" ON "hr_leave_ledger" ("employee_id","leave_type_id","leave_year");--> statement-breakpoint
CREATE INDEX "hr_leave_ledger_request_id_idx" ON "hr_leave_ledger" ("request_id") WHERE "request_id" is not null;--> statement-breakpoint
CREATE INDEX "hr_leave_requests_employee_id_from_day_idx" ON "hr_leave_requests" ("employee_id","from_day");--> statement-breakpoint
CREATE INDEX "hr_leave_requests_status_from_day_idx" ON "hr_leave_requests" ("status","from_day");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_leave_requests_request_key_key" ON "hr_leave_requests" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "hr_shift_swaps_shift_id_idx" ON "hr_shift_swaps" ("shift_id");--> statement-breakpoint
CREATE INDEX "hr_shift_swaps_status_created_at_idx" ON "hr_shift_swaps" ("status","created_at" DESC);--> statement-breakpoint
CREATE INDEX "hr_shifts_location_id_day_idx" ON "hr_shifts" ("location_id","day");--> statement-breakpoint
CREATE INDEX "hr_shifts_employee_id_day_idx" ON "hr_shifts" ("employee_id","day");--> statement-breakpoint
CREATE INDEX "hr_time_breaks_time_entry_id_idx" ON "hr_time_breaks" ("time_entry_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_time_breaks_start_request_key_key" ON "hr_time_breaks" ("start_request_key") WHERE "start_request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_time_breaks_end_request_key_key" ON "hr_time_breaks" ("end_request_key") WHERE "end_request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_time_entries_open_key" ON "hr_time_entries" ("employee_id") WHERE "status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "hr_time_entries_in_request_key_key" ON "hr_time_entries" ("in_request_key") WHERE "in_request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_time_entries_out_request_key_key" ON "hr_time_entries" ("out_request_key") WHERE "out_request_key" is not null;--> statement-breakpoint
CREATE INDEX "hr_time_entries_employee_id_day_idx" ON "hr_time_entries" ("employee_id","day");--> statement-breakpoint
CREATE INDEX "hr_time_entries_location_id_day_idx" ON "hr_time_entries" ("location_id","day");--> statement-breakpoint
CREATE INDEX "hr_time_entries_pay_run_id_idx" ON "hr_time_entries" ("pay_run_id") WHERE "pay_run_id" is not null;--> statement-breakpoint
CREATE INDEX "hr_time_entries_open_clock_in_at_idx" ON "hr_time_entries" ("clock_in_at") WHERE "status" = 'open';--> statement-breakpoint
CREATE INDEX "hr_time_entries_unconfirmed_idx" ON "hr_time_entries" ("location_id") WHERE "unconfirmed";--> statement-breakpoint
CREATE INDEX "pay_run_items_pay_run_line_id_idx" ON "pay_run_items" ("pay_run_line_id","position");--> statement-breakpoint
CREATE INDEX "pay_run_items_advance_id_idx" ON "pay_run_items" ("advance_id") WHERE "advance_id" is not null;--> statement-breakpoint
CREATE INDEX "pay_run_lines_pay_run_id_idx" ON "pay_run_lines" ("pay_run_id","position");--> statement-breakpoint
CREATE INDEX "pay_run_lines_employee_id_idx" ON "pay_run_lines" ("employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pay_run_lines_employee_period_key" ON "pay_run_lines" ("employee_id","period_key") WHERE "active";--> statement-breakpoint
CREATE UNIQUE INDEX "pay_run_payments_pay_run_id_seq_key" ON "pay_run_payments" ("pay_run_id","seq");--> statement-breakpoint
CREATE INDEX "pay_run_payments_pay_run_line_id_idx" ON "pay_run_payments" ("pay_run_line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pay_run_payments_request_key_key" ON "pay_run_payments" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "pay_runs_number_key" ON "pay_runs" ("number");--> statement-breakpoint
CREATE INDEX "pay_runs_period_idx" ON "pay_runs" ("period_end" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "pay_runs_status_idx" ON "pay_runs" ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "pay_runs_request_key_key" ON "pay_runs" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_liability_payments_number_key" ON "payroll_liability_payments" ("number");--> statement-breakpoint
CREATE INDEX "payroll_liability_payments_day_idx" ON "payroll_liability_payments" ("day" DESC,"id" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_liability_payments_request_key_key" ON "payroll_liability_payments" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "employee_advance_recoveries" ADD CONSTRAINT "employee_advance_recoveries_advance_id_fkey" FOREIGN KEY ("advance_id") REFERENCES "employee_advances"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "employee_advance_recoveries" ADD CONSTRAINT "employee_advance_recoveries_pay_run_item_id_fkey" FOREIGN KEY ("pay_run_item_id") REFERENCES "pay_run_items"("id");--> statement-breakpoint
ALTER TABLE "employee_advance_recoveries" ADD CONSTRAINT "employee_advance_recoveries_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "employee_advance_recoveries" ADD CONSTRAINT "employee_advance_recoveries_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "employee_advance_recoveries" ADD CONSTRAINT "employee_advance_recoveries_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employee_advance_recoveries" ADD CONSTRAINT "employee_advance_recoveries_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employee_advances" ADD CONSTRAINT "employee_advances_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "employee_advances" ADD CONSTRAINT "employee_advances_paid_account_id_fkey" FOREIGN KEY ("paid_account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "employee_advances" ADD CONSTRAINT "employee_advances_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "employee_advances" ADD CONSTRAINT "employee_advances_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employee_advances" ADD CONSTRAINT "employee_advances_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employee_checklist_items" ADD CONSTRAINT "employee_checklist_items_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "employee_checklist_items" ADD CONSTRAINT "employee_checklist_items_done_by_user_id_fkey" FOREIGN KEY ("done_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employee_documents" ADD CONSTRAINT "employee_documents_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "employee_documents" ADD CONSTRAINT "employee_documents_uploaded_by_user_id_fkey" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employee_locations" ADD CONSTRAINT "employee_locations_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "employee_locations" ADD CONSTRAINT "employee_locations_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "employee_notes" ADD CONSTRAINT "employee_notes_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "employee_one_off_items" ADD CONSTRAINT "employee_one_off_items_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "employee_one_off_items" ADD CONSTRAINT "employee_one_off_items_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "employee_one_off_items" ADD CONSTRAINT "employee_one_off_items_pay_run_item_id_fkey" FOREIGN KEY ("pay_run_item_id") REFERENCES "pay_run_items"("id");--> statement-breakpoint
ALTER TABLE "employee_one_off_items" ADD CONSTRAINT "employee_one_off_items_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employee_pay_items" ADD CONSTRAINT "employee_pay_items_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "employee_pay_items" ADD CONSTRAINT "employee_pay_items_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "employee_pay_rates" ADD CONSTRAINT "employee_pay_rates_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "employee_pay_rates" ADD CONSTRAINT "employee_pay_rates_set_by_user_id_fkey" FOREIGN KEY ("set_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "hr_departments"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_manager_id_fkey" FOREIGN KEY ("manager_id") REFERENCES "employees"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_home_location_id_fkey" FOREIGN KEY ("home_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hr_holidays" ADD CONSTRAINT "hr_holidays_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hr_leave_ledger" ADD CONSTRAINT "hr_leave_ledger_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "hr_leave_ledger" ADD CONSTRAINT "hr_leave_ledger_leave_type_id_fkey" FOREIGN KEY ("leave_type_id") REFERENCES "hr_leave_types"("id");--> statement-breakpoint
ALTER TABLE "hr_leave_ledger" ADD CONSTRAINT "hr_leave_ledger_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "hr_leave_requests"("id");--> statement-breakpoint
ALTER TABLE "hr_leave_ledger" ADD CONSTRAINT "hr_leave_ledger_pay_run_item_id_fkey" FOREIGN KEY ("pay_run_item_id") REFERENCES "pay_run_items"("id");--> statement-breakpoint
ALTER TABLE "hr_leave_ledger" ADD CONSTRAINT "hr_leave_ledger_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_leave_requests" ADD CONSTRAINT "hr_leave_requests_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "hr_leave_requests" ADD CONSTRAINT "hr_leave_requests_leave_type_id_fkey" FOREIGN KEY ("leave_type_id") REFERENCES "hr_leave_types"("id");--> statement-breakpoint
ALTER TABLE "hr_leave_requests" ADD CONSTRAINT "hr_leave_requests_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_leave_requests" ADD CONSTRAINT "hr_leave_requests_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_shift_swaps" ADD CONSTRAINT "hr_shift_swaps_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "hr_shifts"("id");--> statement-breakpoint
ALTER TABLE "hr_shift_swaps" ADD CONSTRAINT "hr_shift_swaps_from_employee_id_fkey" FOREIGN KEY ("from_employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "hr_shift_swaps" ADD CONSTRAINT "hr_shift_swaps_to_employee_id_fkey" FOREIGN KEY ("to_employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "hr_shift_swaps" ADD CONSTRAINT "hr_shift_swaps_to_shift_id_fkey" FOREIGN KEY ("to_shift_id") REFERENCES "hr_shifts"("id");--> statement-breakpoint
ALTER TABLE "hr_shift_swaps" ADD CONSTRAINT "hr_shift_swaps_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_shifts" ADD CONSTRAINT "hr_shifts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hr_shifts" ADD CONSTRAINT "hr_shifts_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "hr_shifts" ADD CONSTRAINT "hr_shifts_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "hr_shift_templates"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "hr_shifts" ADD CONSTRAINT "hr_shifts_published_by_user_id_fkey" FOREIGN KEY ("published_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_time_breaks" ADD CONSTRAINT "hr_time_breaks_time_entry_id_fkey" FOREIGN KEY ("time_entry_id") REFERENCES "hr_time_entries"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "hr_time_entries" ADD CONSTRAINT "hr_time_entries_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "hr_time_entries" ADD CONSTRAINT "hr_time_entries_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hr_time_entries" ADD CONSTRAINT "hr_time_entries_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "hr_time_entries" ADD CONSTRAINT "hr_time_entries_confirmed_by_user_id_fkey" FOREIGN KEY ("confirmed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_time_entries" ADD CONSTRAINT "hr_time_entries_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "hr_shifts"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "hr_time_entries" ADD CONSTRAINT "hr_time_entries_in_by_user_id_fkey" FOREIGN KEY ("in_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_time_entries" ADD CONSTRAINT "hr_time_entries_out_by_user_id_fkey" FOREIGN KEY ("out_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_time_entries" ADD CONSTRAINT "hr_time_entries_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_time_entries" ADD CONSTRAINT "hr_time_entries_pay_run_id_fkey" FOREIGN KEY ("pay_run_id") REFERENCES "pay_runs"("id");--> statement-breakpoint
ALTER TABLE "pay_run_items" ADD CONSTRAINT "pay_run_items_pay_run_line_id_fkey" FOREIGN KEY ("pay_run_line_id") REFERENCES "pay_run_lines"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "pay_run_items" ADD CONSTRAINT "pay_run_items_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "pay_run_items" ADD CONSTRAINT "pay_run_items_advance_id_fkey" FOREIGN KEY ("advance_id") REFERENCES "employee_advances"("id");--> statement-breakpoint
ALTER TABLE "pay_run_items" ADD CONSTRAINT "pay_run_items_one_off_id_fkey" FOREIGN KEY ("one_off_id") REFERENCES "employee_one_off_items"("id");--> statement-breakpoint
ALTER TABLE "pay_run_lines" ADD CONSTRAINT "pay_run_lines_pay_run_id_fkey" FOREIGN KEY ("pay_run_id") REFERENCES "pay_runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "pay_run_lines" ADD CONSTRAINT "pay_run_lines_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "pay_run_lines" ADD CONSTRAINT "pay_run_lines_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "pay_run_payments" ADD CONSTRAINT "pay_run_payments_pay_run_id_fkey" FOREIGN KEY ("pay_run_id") REFERENCES "pay_runs"("id");--> statement-breakpoint
ALTER TABLE "pay_run_payments" ADD CONSTRAINT "pay_run_payments_pay_run_line_id_fkey" FOREIGN KEY ("pay_run_line_id") REFERENCES "pay_run_lines"("id");--> statement-breakpoint
ALTER TABLE "pay_run_payments" ADD CONSTRAINT "pay_run_payments_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "pay_run_payments" ADD CONSTRAINT "pay_run_payments_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "pay_run_payments" ADD CONSTRAINT "pay_run_payments_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "pay_run_payments" ADD CONSTRAINT "pay_run_payments_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_voided_by_user_id_fkey" FOREIGN KEY ("voided_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "payroll_liability_payments" ADD CONSTRAINT "payroll_liability_payments_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "payroll_liability_payments" ADD CONSTRAINT "payroll_liability_payments_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "payroll_liability_payments" ADD CONSTRAINT "payroll_liability_payments_liability_account_id_fkey" FOREIGN KEY ("liability_account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "payroll_liability_payments" ADD CONSTRAINT "payroll_liability_payments_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "payroll_liability_payments" ADD CONSTRAINT "payroll_liability_payments_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "staff_commission_rates" ADD CONSTRAINT "staff_commission_rates_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_sign_in_roster_margin_minutes_check" CHECK ("sign_in_roster_margin_minutes" between 0 and 240);--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon'));--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check", ADD CONSTRAINT "notifications_type_check" CHECK ("type" in ('low_stock', 'purchase_due', 'bill_due', 'customer_due', 'register_left_open', 'oversold', 'sync_needs_review', 'cron_stale', 'system', 'store_credit_expiring', 'recurring_expense', 'out_of_stock', 'batch_expiring', 'hr_roster_published', 'hr_shift_changed', 'hr_leave_requested', 'hr_leave_decided', 'hr_missing_clock_out', 'hr_offline_punches', 'hr_document_expiring', 'hr_payslip_ready', 'hr_swap_requested', 'hr_swap_decided', 'payment_received'));--> statement-breakpoint
ALTER TABLE "journal_lines" DROP CONSTRAINT "journal_lines_system_key_check", ADD CONSTRAINT "journal_lines_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'other_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense'));--> statement-breakpoint
ALTER TABLE "journal_lines" DROP CONSTRAINT "journal_lines_party_type_check", ADD CONSTRAINT "journal_lines_party_type_check" CHECK ("party_type" is null or "party_type" in ('customer', 'supplier', 'employee'));--> statement-breakpoint
ALTER TABLE "journals" DROP CONSTRAINT "journals_source_kind_check", ADD CONSTRAINT "journals_source_kind_check" CHECK ("source_kind" in ('sale', 'sale_return', 'register_session', 'loyalty', 'gift_card', 'store_credit', 'goods_receipt', 'supplier_bill', 'supplier_payment', 'purchase_return', 'stock_adjustment', 'stock_count', 'opening_stock', 'transfer', 'customer_receipt', 'expense', 'fund_transfer', 'opening_balance', 'opening_due', 'fixed_asset', 'customer_write_off', 'owner_money', 'loan', 'tax_settlement', 'pay_run', 'pay_run_payment', 'payroll_liability_payment', 'employee_advance', 'manual'));--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_system_key_check", ADD CONSTRAINT "ledger_accounts_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'other_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense'));