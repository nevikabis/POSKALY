CREATE TABLE "employee_availability" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"weekday" smallint,
	"day" date,
	"from_minute" smallint,
	"to_minute" smallint,
	"kind" text DEFAULT 'unavailable' NOT NULL,
	"from_day" date,
	"to_day" date,
	"status" text DEFAULT 'approved' NOT NULL,
	"note" varchar(500),
	"decided_by_user_id" varchar(24),
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_availability_kind_check" CHECK ("kind" in ('unavailable', 'prefer')),
	CONSTRAINT "employee_availability_status_check" CHECK ("status" in ('pending', 'approved', 'rejected')),
	CONSTRAINT "employee_availability_when_check" CHECK (("weekday" is null) <> ("day" is null)),
	CONSTRAINT "employee_availability_weekday_check" CHECK ("weekday" is null or "weekday" between 0 and 6),
	CONSTRAINT "employee_availability_minutes_check" CHECK (("from_minute" is null) = ("to_minute" is null)),
	CONSTRAINT "employee_availability_minute_range_check" CHECK ("from_minute" is null or ("from_minute" between 0 and 1439 and "to_minute" between 0 and 1439)),
	CONSTRAINT "employee_availability_days_check" CHECK ("from_day" is null or "to_day" is null or "to_day" >= "from_day")
);
--> statement-breakpoint
CREATE TABLE "employee_gratuity_ledger" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"pay_run_item_id" varchar(24),
	"note" varchar(500),
	"by_user_id" varchar(24),
	"by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"entry_key" varchar(200) NOT NULL,
	CONSTRAINT "employee_gratuity_ledger_kind_check" CHECK ("kind" in ('provision', 'payout', 'reverse', 'opening'))
);
--> statement-breakpoint
CREATE TABLE "employee_letters" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"employee_id" varchar(24) NOT NULL,
	"template_id" varchar(24),
	"title" varchar(200) NOT NULL,
	"rendered" text NOT NULL,
	"document_id" varchar(24),
	"issued_by_user_id" varchar(24),
	"issued_by_name" text,
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "employee_pf_ledger" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"pay_run_item_id" varchar(24),
	"note" varchar(500),
	"by_user_id" varchar(24),
	"by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"entry_key" varchar(200) NOT NULL,
	CONSTRAINT "employee_pf_ledger_kind_check" CHECK ("kind" in ('employee', 'employer', 'interest', 'payout', 'forfeit', 'opening', 'adjust'))
);
--> statement-breakpoint
CREATE TABLE "employee_tax_declarations" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"tax_year_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"name" varchar(120) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"document_id" varchar(24),
	"by_user_id" varchar(24),
	"by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_tax_declarations_kind_check" CHECK ("kind" in ('investment', 'other_income', 'exemption')),
	CONSTRAINT "employee_tax_declarations_amount_check" CHECK ("amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "employee_trainings" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"training_id" varchar(24) NOT NULL,
	"done_on" date NOT NULL,
	"expires_on" date,
	"document_id" varchar(24),
	"note" varchar(500),
	"expiry_warned_for" date,
	"by_user_id" varchar(24),
	"by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_trainings_expires_check" CHECK ("expires_on" is null or "expires_on" >= "done_on")
);
--> statement-breakpoint
CREATE TABLE "hr_appraisal_cycles" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"form_id" varchar(24) NOT NULL,
	"from_day" date NOT NULL,
	"to_day" date NOT NULL,
	"due_day" date,
	"self_review" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"applies_to" jsonb DEFAULT '{"everyone":true}' NOT NULL,
	"created_by_user_id" varchar(24),
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_appraisal_cycles_status_check" CHECK ("status" in ('draft', 'open', 'closed')),
	CONSTRAINT "hr_appraisal_cycles_days_check" CHECK ("to_day" >= "from_day")
);
--> statement-breakpoint
CREATE TABLE "hr_appraisal_forms" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"criteria" jsonb DEFAULT '[]' NOT NULL,
	"scale_max" smallint DEFAULT 5 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_appraisal_forms_scale_max_check" CHECK ("scale_max" between 2 and 10)
);
--> statement-breakpoint
CREATE TABLE "hr_appraisals" (
	"id" varchar(24) PRIMARY KEY,
	"cycle_id" varchar(24) NOT NULL,
	"employee_id" varchar(24) NOT NULL,
	"reviewer_employee_id" varchar(24),
	"self_scores" jsonb,
	"self_comment" text,
	"scores" jsonb,
	"comment" text,
	"final_score" numeric(6,2),
	"status" text DEFAULT 'self' NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"suggested_percent" numeric(9,4),
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_appraisals_status_check" CHECK ("status" in ('self', 'manager', 'hr', 'shared', 'acknowledged'))
);
--> statement-breakpoint
CREATE TABLE "hr_approvals" (
	"id" varchar(24) PRIMARY KEY,
	"subject_kind" text NOT NULL,
	"subject_id" varchar(24) NOT NULL,
	"step" smallint NOT NULL,
	"rule" text NOT NULL,
	"permission" varchar(80),
	"assignee_employee_id" varchar(24),
	"status" text DEFAULT 'waiting' NOT NULL,
	"decided_by_user_id" varchar(24),
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"note" varchar(500),
	"skip_reason" varchar(200),
	"remind_at" timestamp with time zone,
	"escalated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_approvals_subject_kind_check" CHECK ("subject_kind" in ('leave', 'pay_run', 'pay_change', 'expense_claim')),
	CONSTRAINT "hr_approvals_rule_check" CHECK ("rule" in ('manager_of_record', 'permission', 'owner')),
	CONSTRAINT "hr_approvals_status_check" CHECK ("status" in ('waiting', 'pending', 'approved', 'rejected', 'returned', 'skipped', 'cancelled')),
	CONSTRAINT "hr_approvals_step_check" CHECK ("step" >= 1),
	CONSTRAINT "hr_approvals_permission_check" CHECK ("rule" <> 'permission' or "permission" is not null)
);
--> statement-breakpoint
CREATE TABLE "hr_attendance_waivers" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"kind" text NOT NULL,
	"reason" varchar(500) NOT NULL,
	"by_user_id" varchar(24),
	"by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_attendance_waivers_kind_check" CHECK ("kind" in ('late', 'early', 'absent'))
);
--> statement-breakpoint
CREATE TABLE "hr_bonus_templates" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(80) NOT NULL,
	"basis" text NOT NULL,
	"value" numeric(19,4) NOT NULL,
	"min_service_months" smallint DEFAULT 0 NOT NULL,
	"prorate_by_service" boolean DEFAULT false NOT NULL,
	"include_probation" boolean DEFAULT false NOT NULL,
	"employment_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"applies_to" jsonb DEFAULT '{"everyone":true}' NOT NULL,
	"recover_advances" boolean DEFAULT false NOT NULL,
	"account_id" varchar(24),
	"taxable" boolean DEFAULT true NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_bonus_templates_basis_check" CHECK ("basis" in ('percent_basic', 'percent_gross', 'fixed')),
	CONSTRAINT "hr_bonus_templates_value_check" CHECK ("value" >= 0),
	CONSTRAINT "hr_bonus_templates_min_service_check" CHECK ("min_service_months" >= 0),
	CONSTRAINT "hr_bonus_templates_employment_types_check" CHECK ("employment_types" <@ array['full_time', 'part_time', 'casual', 'contract']::text[])
);
--> statement-breakpoint
CREATE TABLE "hr_candidate_events" (
	"id" varchar(24) PRIMARY KEY,
	"candidate_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"from_stage" varchar(60),
	"to_stage" varchar(60),
	"scores" jsonb,
	"note" varchar(2000),
	"by_user_id" varchar(24),
	"by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_candidate_events_kind_check" CHECK ("kind" in ('stage', 'note', 'interview'))
);
--> statement-breakpoint
CREATE TABLE "hr_candidates" (
	"id" varchar(24) PRIMARY KEY,
	"opening_id" varchar(24),
	"name" text NOT NULL,
	"phone" text,
	"email" text,
	"source" varchar(80),
	"stage" varchar(60) NOT NULL,
	"rating" smallint,
	"cv_document" jsonb,
	"rejected_reason" varchar(500),
	"employee_id" varchar(24),
	"erased_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"created_by_user_id" varchar(24),
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_candidates_rating_check" CHECK ("rating" is null or "rating" between 1 and 5)
);
--> statement-breakpoint
CREATE TABLE "hr_expense_claims" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"employee_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"category_account_id" varchar(24) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"description" varchar(1000),
	"receipt" jsonb,
	"status" text DEFAULT 'draft' NOT NULL,
	"pay_via" text,
	"one_off_id" varchar(24),
	"expense_id" varchar(24),
	"submitted_at" timestamp with time zone,
	"submitted_by_user_id" varchar(24),
	"submitted_by_name" text,
	"decided_by_user_id" varchar(24),
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_expense_claims_status_check" CHECK ("status" in ('draft', 'pending', 'approved', 'rejected', 'paid', 'cancelled')),
	CONSTRAINT "hr_expense_claims_pay_via_check" CHECK ("pay_via" in ('pay_run', 'direct')),
	CONSTRAINT "hr_expense_claims_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "hr_expense_claims_paid_once_check" CHECK ("one_off_id" is null or "expense_id" is null)
);
--> statement-breakpoint
CREATE TABLE "hr_job_openings" (
	"id" varchar(24) PRIMARY KEY,
	"title" varchar(120) NOT NULL,
	"location_id" varchar(24),
	"department_id" varchar(24),
	"headcount" smallint DEFAULT 1 NOT NULL,
	"employment_type" text DEFAULT 'full_time' NOT NULL,
	"description" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_by_user_id" varchar(24),
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_job_openings_status_check" CHECK ("status" in ('open', 'on_hold', 'closed')),
	CONSTRAINT "hr_job_openings_employment_type_check" CHECK ("employment_type" in ('full_time', 'part_time', 'casual', 'contract')),
	CONSTRAINT "hr_job_openings_headcount_check" CHECK ("headcount" >= 1)
);
--> statement-breakpoint
CREATE TABLE "hr_letter_templates" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"kind" text DEFAULT 'other' NOT NULL,
	"body" text NOT NULL,
	"needs_pay" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_letter_templates_kind_check" CHECK ("kind" in ('offer', 'appointment', 'confirmation', 'increment', 'experience', 'salary', 'warning', 'relieving', 'other'))
);
--> statement-breakpoint
CREATE TABLE "hr_open_shift_claims" (
	"id" varchar(24) PRIMARY KEY,
	"open_shift_id" varchar(24) NOT NULL,
	"employee_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'asked' NOT NULL,
	"shift_id" varchar(24),
	"decided_by_user_id" varchar(24),
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_open_shift_claims_status_check" CHECK ("status" in ('asked', 'assigned', 'declined', 'withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "hr_open_shifts" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"break_minutes" smallint DEFAULT 0 NOT NULL,
	"template_id" varchar(24),
	"label" varchar(60),
	"note" varchar(500),
	"needed" smallint DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"posted_at" timestamp with time zone,
	"created_by_user_id" varchar(24),
	"created_by_name" text,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_open_shifts_status_check" CHECK ("status" in ('draft', 'posted', 'filled', 'cancelled')),
	CONSTRAINT "hr_open_shifts_times_check" CHECK ("ends_at" > "starts_at"),
	CONSTRAINT "hr_open_shifts_break_minutes_check" CHECK ("break_minutes" between 0 and 720),
	CONSTRAINT "hr_open_shifts_needed_check" CHECK ("needed" >= 1)
);
--> statement-breakpoint
CREATE TABLE "hr_pay_change_batches" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"effective_from" date NOT NULL,
	"basis" text NOT NULL,
	"value" numeric(19,4) NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by_user_id" varchar(24),
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_pay_change_batches_basis_check" CHECK ("basis" in ('percent', 'fixed')),
	CONSTRAINT "hr_pay_change_batches_status_check" CHECK ("status" in ('draft', 'pending', 'approved', 'rejected', 'applied', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "hr_pay_changes" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"batch_id" varchar(24),
	"from_amount" numeric(19,4) NOT NULL,
	"to_amount" numeric(19,4) NOT NULL,
	"pay_type" text NOT NULL,
	"effective_from" date NOT NULL,
	"reason" varchar(500),
	"appraisal_id" varchar(24),
	"status" text DEFAULT 'draft' NOT NULL,
	"pay_rate_id" varchar(24),
	"arrears_one_off_id" varchar(24),
	"proposed_by_user_id" varchar(24),
	"proposed_by_name" text,
	"decided_by_user_id" varchar(24),
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_pay_changes_pay_type_check" CHECK ("pay_type" in ('monthly', 'hourly', 'daily')),
	CONSTRAINT "hr_pay_changes_status_check" CHECK ("status" in ('draft', 'pending', 'approved', 'rejected', 'applied', 'cancelled')),
	CONSTRAINT "hr_pay_changes_amounts_check" CHECK ("from_amount" >= 0 and "to_amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "hr_tax_slabs" (
	"id" varchar(24) PRIMARY KEY,
	"tax_year_id" varchar(24) NOT NULL,
	"position" smallint NOT NULL,
	"up_to" numeric(19,4),
	"rate" numeric(9,4) NOT NULL,
	CONSTRAINT "hr_tax_slabs_rate_check" CHECK ("rate" between 0 and 100),
	CONSTRAINT "hr_tax_slabs_up_to_check" CHECK ("up_to" is null or "up_to" > 0)
);
--> statement-breakpoint
CREATE TABLE "hr_tax_years" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(80) NOT NULL,
	"from_day" date NOT NULL,
	"to_day" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"rules" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_tax_years_status_check" CHECK ("status" in ('draft', 'active', 'closed')),
	CONSTRAINT "hr_tax_years_days_check" CHECK ("to_day" >= "from_day")
);
--> statement-breakpoint
CREATE TABLE "hr_trainings" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"valid_months" smallint,
	"required_for" jsonb DEFAULT '{"everyone":false}' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_trainings_valid_months_check" CHECK ("valid_months" is null or "valid_months" > 0)
);
--> statement-breakpoint
CREATE TABLE "hr_variable_pay_entries" (
	"id" varchar(24) PRIMARY KEY,
	"employee_id" varchar(24) NOT NULL,
	"type_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"quantity" numeric(12,4),
	"amount" numeric(19,4) NOT NULL,
	"note" varchar(500),
	"status" text DEFAULT 'pending' NOT NULL,
	"pay_run_item_id" varchar(24),
	"source" text DEFAULT 'manual' NOT NULL,
	"created_by_user_id" varchar(24),
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_variable_pay_entries_status_check" CHECK ("status" in ('pending', 'applied', 'cancelled')),
	CONSTRAINT "hr_variable_pay_entries_source_check" CHECK ("source" in ('manual', 'csv'))
);
--> statement-breakpoint
CREATE TABLE "hr_variable_pay_types" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(80) NOT NULL,
	"section" text DEFAULT 'earning' NOT NULL,
	"basis" text NOT NULL,
	"rate" numeric(19,4),
	"shift_label" varchar(60),
	"account_id" varchar(24),
	"taxable" boolean DEFAULT true NOT NULL,
	"pf_base" boolean DEFAULT false NOT NULL,
	"applies_to" jsonb DEFAULT '{"everyone":true}' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_variable_pay_types_section_check" CHECK ("section" in ('earning', 'deduction')),
	CONSTRAINT "hr_variable_pay_types_basis_check" CHECK ("basis" in ('per_day_present', 'per_shift_label', 'per_hour', 'manual')),
	CONSTRAINT "hr_variable_pay_types_rate_check" CHECK ("rate" is null or "rate" >= 0),
	CONSTRAINT "hr_variable_pay_types_shift_label_check" CHECK ("basis" <> 'per_shift_label' or "shift_label" is not null)
);
--> statement-breakpoint
ALTER TABLE "employee_one_off_items" ADD COLUMN "kind" text DEFAULT 'other' NOT NULL;--> statement-breakpoint
ALTER TABLE "employee_one_off_items" ADD COLUMN "source_id" varchar(24);--> statement-breakpoint
ALTER TABLE "employee_one_off_items" ADD COLUMN "taxable" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "employee_one_off_items" ADD COLUMN "pf_base" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "employee_pay_items" ADD COLUMN "taxable" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "employee_pay_items" ADD COLUMN "pf_base" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "probation_ends_on" date;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "probation_status" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "confirmed_on" date;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "pf_member_from" date;--> statement-breakpoint
ALTER TABLE "hr_leave_requests" ADD COLUMN "approval_step" smallint;--> statement-breakpoint
ALTER TABLE "hr_leave_requests" ADD COLUMN "approval_steps" smallint;--> statement-breakpoint
ALTER TABLE "pay_runs" ADD COLUMN "kind" text DEFAULT 'regular' NOT NULL;--> statement-breakpoint
ALTER TABLE "pay_runs" ADD COLUMN "title" varchar(120);--> statement-breakpoint
ALTER TABLE "pay_runs" ADD COLUMN "bonus_template_id" varchar(24);--> statement-breakpoint
ALTER TABLE "pay_runs" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pay_runs" ADD COLUMN "submitted_by_user_id" varchar(24);--> statement-breakpoint
ALTER TABLE "pay_runs" ADD COLUMN "submitted_by_name" text;--> statement-breakpoint
ALTER TABLE "pay_runs" ADD COLUMN "self_approved_reason" varchar(500);--> statement-breakpoint
CREATE INDEX "employee_availability_employee_id_idx" ON "employee_availability" ("employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "employee_gratuity_ledger_entry_key_key" ON "employee_gratuity_ledger" ("entry_key");--> statement-breakpoint
CREATE INDEX "employee_gratuity_ledger_employee_id_day_idx" ON "employee_gratuity_ledger" ("employee_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "employee_letters_number_key" ON "employee_letters" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "employee_letters_request_key_key" ON "employee_letters" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "employee_letters_employee_id_created_at_idx" ON "employee_letters" ("employee_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "employee_one_off_items_kind_source_id_idx" ON "employee_one_off_items" ("kind","source_id") WHERE "source_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "employee_pf_ledger_entry_key_key" ON "employee_pf_ledger" ("entry_key");--> statement-breakpoint
CREATE INDEX "employee_pf_ledger_employee_id_day_idx" ON "employee_pf_ledger" ("employee_id","day");--> statement-breakpoint
CREATE INDEX "employee_tax_declarations_employee_year_idx" ON "employee_tax_declarations" ("employee_id","tax_year_id");--> statement-breakpoint
CREATE INDEX "employee_trainings_employee_id_idx" ON "employee_trainings" ("employee_id","training_id");--> statement-breakpoint
CREATE INDEX "employee_trainings_expires_on_idx" ON "employee_trainings" ("expires_on") WHERE "expires_on" is not null;--> statement-breakpoint
CREATE INDEX "employees_probation_ends_on_idx" ON "employees" ("probation_ends_on") WHERE "probation_status" in ('on_probation', 'extended');--> statement-breakpoint
CREATE UNIQUE INDEX "hr_appraisals_cycle_id_employee_id_key" ON "hr_appraisals" ("cycle_id","employee_id");--> statement-breakpoint
CREATE INDEX "hr_appraisals_employee_id_idx" ON "hr_appraisals" ("employee_id");--> statement-breakpoint
CREATE INDEX "hr_appraisals_reviewer_employee_id_idx" ON "hr_appraisals" ("reviewer_employee_id") WHERE "reviewer_employee_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_approvals_subject_step_key" ON "hr_approvals" ("subject_kind","subject_id","step") WHERE "status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "hr_approvals_subject_idx" ON "hr_approvals" ("subject_kind","subject_id");--> statement-breakpoint
CREATE INDEX "hr_approvals_pending_idx" ON "hr_approvals" ("remind_at") WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX "hr_approvals_assignee_employee_id_idx" ON "hr_approvals" ("assignee_employee_id") WHERE "assignee_employee_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_attendance_waivers_employee_day_kind_key" ON "hr_attendance_waivers" ("employee_id","day","kind");--> statement-breakpoint
CREATE INDEX "hr_candidate_events_candidate_id_idx" ON "hr_candidate_events" ("candidate_id","created_at");--> statement-breakpoint
CREATE INDEX "hr_candidates_opening_id_stage_idx" ON "hr_candidates" ("opening_id","stage");--> statement-breakpoint
CREATE INDEX "hr_candidates_phone_idx" ON "hr_candidates" ("phone") WHERE "phone" is not null;--> statement-breakpoint
CREATE INDEX "hr_candidates_email_idx" ON "hr_candidates" (lower("email")) WHERE "email" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_expense_claims_number_key" ON "hr_expense_claims" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_expense_claims_request_key_key" ON "hr_expense_claims" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "hr_expense_claims_employee_id_day_idx" ON "hr_expense_claims" ("employee_id","day" DESC);--> statement-breakpoint
CREATE INDEX "hr_expense_claims_status_idx" ON "hr_expense_claims" ("status");--> statement-breakpoint
CREATE INDEX "hr_job_openings_status_idx" ON "hr_job_openings" ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_open_shift_claims_open_shift_id_employee_id_key" ON "hr_open_shift_claims" ("open_shift_id","employee_id");--> statement-breakpoint
CREATE INDEX "hr_open_shift_claims_employee_id_idx" ON "hr_open_shift_claims" ("employee_id");--> statement-breakpoint
CREATE INDEX "hr_open_shifts_location_id_day_idx" ON "hr_open_shifts" ("location_id","day");--> statement-breakpoint
CREATE INDEX "hr_pay_changes_employee_id_idx" ON "hr_pay_changes" ("employee_id","effective_from");--> statement-breakpoint
CREATE INDEX "hr_pay_changes_batch_id_idx" ON "hr_pay_changes" ("batch_id") WHERE "batch_id" is not null;--> statement-breakpoint
CREATE INDEX "hr_pay_changes_status_idx" ON "hr_pay_changes" ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_tax_slabs_tax_year_id_position_key" ON "hr_tax_slabs" ("tax_year_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_tax_years_active_key" ON "hr_tax_years" ("status") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "hr_variable_pay_entries_employee_id_status_idx" ON "hr_variable_pay_entries" ("employee_id","status","day");--> statement-breakpoint
CREATE INDEX "hr_variable_pay_entries_type_id_idx" ON "hr_variable_pay_entries" ("type_id");--> statement-breakpoint
CREATE INDEX "pay_runs_kind_idx" ON "pay_runs" ("kind");--> statement-breakpoint
ALTER TABLE "employee_availability" ADD CONSTRAINT "employee_availability_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "employee_availability" ADD CONSTRAINT "employee_availability_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employee_gratuity_ledger" ADD CONSTRAINT "employee_gratuity_ledger_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "employee_gratuity_ledger" ADD CONSTRAINT "employee_gratuity_ledger_pay_run_item_id_fkey" FOREIGN KEY ("pay_run_item_id") REFERENCES "pay_run_items"("id");--> statement-breakpoint
ALTER TABLE "employee_gratuity_ledger" ADD CONSTRAINT "employee_gratuity_ledger_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employee_letters" ADD CONSTRAINT "employee_letters_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "employee_letters" ADD CONSTRAINT "employee_letters_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "hr_letter_templates"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "employee_letters" ADD CONSTRAINT "employee_letters_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "employee_documents"("id");--> statement-breakpoint
ALTER TABLE "employee_letters" ADD CONSTRAINT "employee_letters_issued_by_user_id_fkey" FOREIGN KEY ("issued_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employee_pf_ledger" ADD CONSTRAINT "employee_pf_ledger_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "employee_pf_ledger" ADD CONSTRAINT "employee_pf_ledger_pay_run_item_id_fkey" FOREIGN KEY ("pay_run_item_id") REFERENCES "pay_run_items"("id");--> statement-breakpoint
ALTER TABLE "employee_pf_ledger" ADD CONSTRAINT "employee_pf_ledger_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employee_tax_declarations" ADD CONSTRAINT "employee_tax_declarations_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "employee_tax_declarations" ADD CONSTRAINT "employee_tax_declarations_tax_year_id_fkey" FOREIGN KEY ("tax_year_id") REFERENCES "hr_tax_years"("id");--> statement-breakpoint
ALTER TABLE "employee_tax_declarations" ADD CONSTRAINT "employee_tax_declarations_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "employee_documents"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "employee_tax_declarations" ADD CONSTRAINT "employee_tax_declarations_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employee_trainings" ADD CONSTRAINT "employee_trainings_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "employee_trainings" ADD CONSTRAINT "employee_trainings_training_id_fkey" FOREIGN KEY ("training_id") REFERENCES "hr_trainings"("id");--> statement-breakpoint
ALTER TABLE "employee_trainings" ADD CONSTRAINT "employee_trainings_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "employee_documents"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "employee_trainings" ADD CONSTRAINT "employee_trainings_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_appraisal_cycles" ADD CONSTRAINT "hr_appraisal_cycles_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "hr_appraisal_forms"("id");--> statement-breakpoint
ALTER TABLE "hr_appraisal_cycles" ADD CONSTRAINT "hr_appraisal_cycles_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_appraisals" ADD CONSTRAINT "hr_appraisals_cycle_id_fkey" FOREIGN KEY ("cycle_id") REFERENCES "hr_appraisal_cycles"("id");--> statement-breakpoint
ALTER TABLE "hr_appraisals" ADD CONSTRAINT "hr_appraisals_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "hr_appraisals" ADD CONSTRAINT "hr_appraisals_reviewer_employee_id_fkey" FOREIGN KEY ("reviewer_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "hr_approvals" ADD CONSTRAINT "hr_approvals_assignee_employee_id_fkey" FOREIGN KEY ("assignee_employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "hr_approvals" ADD CONSTRAINT "hr_approvals_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_attendance_waivers" ADD CONSTRAINT "hr_attendance_waivers_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "hr_attendance_waivers" ADD CONSTRAINT "hr_attendance_waivers_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_bonus_templates" ADD CONSTRAINT "hr_bonus_templates_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "hr_candidate_events" ADD CONSTRAINT "hr_candidate_events_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "hr_candidates"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "hr_candidate_events" ADD CONSTRAINT "hr_candidate_events_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_candidates" ADD CONSTRAINT "hr_candidates_opening_id_fkey" FOREIGN KEY ("opening_id") REFERENCES "hr_job_openings"("id");--> statement-breakpoint
ALTER TABLE "hr_candidates" ADD CONSTRAINT "hr_candidates_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "hr_candidates" ADD CONSTRAINT "hr_candidates_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_expense_claims" ADD CONSTRAINT "hr_expense_claims_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "hr_expense_claims" ADD CONSTRAINT "hr_expense_claims_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hr_expense_claims" ADD CONSTRAINT "hr_expense_claims_category_account_id_fkey" FOREIGN KEY ("category_account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "hr_expense_claims" ADD CONSTRAINT "hr_expense_claims_one_off_id_fkey" FOREIGN KEY ("one_off_id") REFERENCES "employee_one_off_items"("id");--> statement-breakpoint
ALTER TABLE "hr_expense_claims" ADD CONSTRAINT "hr_expense_claims_expense_id_fkey" FOREIGN KEY ("expense_id") REFERENCES "expenses"("id");--> statement-breakpoint
ALTER TABLE "hr_expense_claims" ADD CONSTRAINT "hr_expense_claims_submitted_by_user_id_fkey" FOREIGN KEY ("submitted_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_expense_claims" ADD CONSTRAINT "hr_expense_claims_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_job_openings" ADD CONSTRAINT "hr_job_openings_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hr_job_openings" ADD CONSTRAINT "hr_job_openings_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "hr_departments"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "hr_job_openings" ADD CONSTRAINT "hr_job_openings_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_open_shift_claims" ADD CONSTRAINT "hr_open_shift_claims_open_shift_id_fkey" FOREIGN KEY ("open_shift_id") REFERENCES "hr_open_shifts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "hr_open_shift_claims" ADD CONSTRAINT "hr_open_shift_claims_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "hr_open_shift_claims" ADD CONSTRAINT "hr_open_shift_claims_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "hr_shifts"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "hr_open_shift_claims" ADD CONSTRAINT "hr_open_shift_claims_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_open_shifts" ADD CONSTRAINT "hr_open_shifts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hr_open_shifts" ADD CONSTRAINT "hr_open_shifts_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "hr_shift_templates"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "hr_open_shifts" ADD CONSTRAINT "hr_open_shifts_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_pay_change_batches" ADD CONSTRAINT "hr_pay_change_batches_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_pay_changes" ADD CONSTRAINT "hr_pay_changes_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "hr_pay_changes" ADD CONSTRAINT "hr_pay_changes_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "hr_pay_change_batches"("id");--> statement-breakpoint
ALTER TABLE "hr_pay_changes" ADD CONSTRAINT "hr_pay_changes_appraisal_id_fkey" FOREIGN KEY ("appraisal_id") REFERENCES "hr_appraisals"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "hr_pay_changes" ADD CONSTRAINT "hr_pay_changes_pay_rate_id_fkey" FOREIGN KEY ("pay_rate_id") REFERENCES "employee_pay_rates"("id");--> statement-breakpoint
ALTER TABLE "hr_pay_changes" ADD CONSTRAINT "hr_pay_changes_arrears_one_off_id_fkey" FOREIGN KEY ("arrears_one_off_id") REFERENCES "employee_one_off_items"("id");--> statement-breakpoint
ALTER TABLE "hr_pay_changes" ADD CONSTRAINT "hr_pay_changes_proposed_by_user_id_fkey" FOREIGN KEY ("proposed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_pay_changes" ADD CONSTRAINT "hr_pay_changes_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_tax_slabs" ADD CONSTRAINT "hr_tax_slabs_tax_year_id_fkey" FOREIGN KEY ("tax_year_id") REFERENCES "hr_tax_years"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "hr_variable_pay_entries" ADD CONSTRAINT "hr_variable_pay_entries_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id");--> statement-breakpoint
ALTER TABLE "hr_variable_pay_entries" ADD CONSTRAINT "hr_variable_pay_entries_type_id_fkey" FOREIGN KEY ("type_id") REFERENCES "hr_variable_pay_types"("id");--> statement-breakpoint
ALTER TABLE "hr_variable_pay_entries" ADD CONSTRAINT "hr_variable_pay_entries_pay_run_item_id_fkey" FOREIGN KEY ("pay_run_item_id") REFERENCES "pay_run_items"("id");--> statement-breakpoint
ALTER TABLE "hr_variable_pay_entries" ADD CONSTRAINT "hr_variable_pay_entries_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "hr_variable_pay_types" ADD CONSTRAINT "hr_variable_pay_types_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_bonus_template_id_fkey" FOREIGN KEY ("bonus_template_id") REFERENCES "hr_bonus_templates"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_submitted_by_user_id_fkey" FOREIGN KEY ("submitted_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "employee_one_off_items" ADD CONSTRAINT "employee_one_off_items_kind_check" CHECK ("kind" in ('other', 'leave_encash', 'arrears', 'reimbursement', 'pf_payout', 'gratuity'));--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_probation_status_check" CHECK ("probation_status" in ('none', 'on_probation', 'extended', 'confirmed', 'failed'));--> statement-breakpoint
ALTER TABLE "pay_runs" ADD CONSTRAINT "pay_runs_kind_check" CHECK ("kind" in ('regular', 'bonus'));--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'hrApproval', 'attendanceWaiver', 'variablePayType', 'variablePayEntry', 'bonusTemplate', 'taxYear', 'taxDeclaration', 'providentFund', 'gratuity', 'payChange', 'letterTemplate', 'employeeLetter', 'appraisalForm', 'appraisalCycle', 'appraisal', 'training', 'employeeTraining', 'jobOpening', 'candidate', 'openShift', 'availability', 'expenseClaim', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon'));--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check", ADD CONSTRAINT "notifications_type_check" CHECK ("type" in ('low_stock', 'purchase_due', 'bill_due', 'customer_due', 'register_left_open', 'oversold', 'sync_needs_review', 'cron_stale', 'system', 'store_credit_expiring', 'recurring_expense', 'out_of_stock', 'batch_expiring', 'hr_roster_published', 'hr_shift_changed', 'hr_leave_requested', 'hr_leave_decided', 'hr_missing_clock_out', 'hr_offline_punches', 'hr_document_expiring', 'hr_payslip_ready', 'hr_swap_requested', 'hr_swap_decided', 'hr_approval_needed', 'hr_approval_decided', 'hr_approval_reminder', 'hr_approval_escalated', 'hr_pay_run_returned', 'hr_probation_ending', 'hr_training_expiring', 'hr_open_shift_posted', 'hr_open_shift_assigned', 'hr_availability_decided', 'hr_appraisal_due', 'hr_appraisal_shared', 'hr_letter_issued', 'payment_received'));--> statement-breakpoint
ALTER TABLE "journal_lines" DROP CONSTRAINT "journal_lines_system_key_check", ADD CONSTRAINT "journal_lines_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'income_tax_payable', 'provident_fund_payable', 'gratuity_provision', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'other_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense'));--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_system_key_check", ADD CONSTRAINT "ledger_accounts_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'income_tax_payable', 'provident_fund_payable', 'gratuity_provision', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'other_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense'));--> statement-breakpoint
ALTER TABLE "employee_documents" DROP CONSTRAINT "employee_documents_kind_check", ADD CONSTRAINT "employee_documents_kind_check" CHECK ("kind" in ('contract', 'id', 'certificate', 'other', 'letter', 'training', 'claim_receipt'));--> statement-breakpoint
ALTER TABLE "pay_run_items" DROP CONSTRAINT "pay_run_items_kind_check", ADD CONSTRAINT "pay_run_items_kind_check" CHECK ("kind" in ('basic', 'unpaid_leave', 'absence', 'overtime', 'holiday', 'paid_leave', 'commission', 'bonus', 'allowance', 'leave_encash', 'other', 'advance_recovery', 'contribution', 'late', 'early', 'variable', 'festival_bonus', 'tax', 'pf_employee', 'pf_employer', 'gratuity', 'gratuity_provision', 'pf_payout', 'arrears', 'reimbursement'));--> statement-breakpoint
ALTER TABLE "pay_runs" DROP CONSTRAINT "pay_runs_status_check", ADD CONSTRAINT "pay_runs_status_check" CHECK ("status" in ('draft', 'approved', 'part_paid', 'paid', 'void', 'in_review'));