CREATE TABLE "device_models" (
	"id" varchar(24) PRIMARY KEY,
	"brand_id" varchar(24),
	"name" varchar(120) NOT NULL,
	"code" varchar(60),
	"released_on" date,
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_models_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "device_models_name_check" CHECK (length(btrim("name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "model_accessories" (
	"id" varchar(24) PRIMARY KEY,
	"model_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_products" (
	"id" varchar(24) PRIMARY KEY,
	"model_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cross_sell_links" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"suggested_product_id" varchar(24) NOT NULL,
	"sort" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cross_sell_links_self_check" CHECK ("product_id" <> "suggested_product_id")
);
--> statement-breakpoint
CREATE TABLE "device_activations" (
	"id" varchar(24) PRIMARY KEY,
	"serial_id" varchar(24) NOT NULL,
	"activated_on" date NOT NULL,
	"source" text NOT NULL,
	"note" varchar(300),
	"recorded_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_activations_source_check" CHECK ("source" in ('store', 'customer', 'manufacturer', 'warranty_claim', 'other'))
);
--> statement-breakpoint
CREATE TABLE "grade_prices" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"grade" text NOT NULL,
	"price" numeric(19,4) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "grade_prices_item_grade_key" UNIQUE NULLS NOT DISTINCT("product_id","variant_id","grade"),
	CONSTRAINT "grade_prices_grade_check" CHECK ("grade" in ('A', 'B', 'C')),
	CONSTRAINT "grade_prices_price_check" CHECK ("price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "unit_grades" (
	"id" varchar(24) PRIMARY KEY,
	"serial_id" varchar(24) NOT NULL,
	"grade" text NOT NULL,
	"battery_health" smallint,
	"screen" text,
	"body" text,
	"box_included" boolean DEFAULT false NOT NULL,
	"charger_included" boolean DEFAULT false NOT NULL,
	"note" varchar(500),
	"graded_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unit_grades_grade_check" CHECK ("grade" in ('A', 'B', 'C')),
	CONSTRAINT "unit_grades_battery_check" CHECK ("battery_health" is null or "battery_health" between 0 and 100),
	CONSTRAINT "unit_grades_screen_check" CHECK ("screen" is null or "screen" in ('perfect', 'light_marks', 'scratched', 'cracked')),
	CONSTRAINT "unit_grades_body_check" CHECK ("body" is null or "body" in ('perfect', 'light_marks', 'scratched', 'dented'))
);
--> statement-breakpoint
CREATE TABLE "device_profiles" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"subtype" text NOT NULL,
	"imei_slots" smallint DEFAULT 0 NOT NULL,
	"warranty_basis" text DEFAULT 'sale' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_profiles_subtype_check" CHECK ("subtype" in ('mobile', 'tablet', 'laptop', 'desktop', 'tv', 'audio', 'camera', 'wearable', 'appliance', 'accessory', 'other')),
	CONSTRAINT "device_profiles_imei_slots_check" CHECK ("imei_slots" between 0 and 2),
	CONSTRAINT "device_profiles_warranty_basis_check" CHECK ("warranty_basis" in ('sale', 'activation'))
);
--> statement-breakpoint
CREATE TABLE "warranty_cards" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"sale_id" varchar(24) NOT NULL,
	"sale_line_id" varchar(24) NOT NULL,
	"unit_key" varchar(24) DEFAULT '' NOT NULL,
	"serial_id" varchar(24),
	"serial" varchar(80),
	"serial2" varchar(80),
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"item_name" varchar(400) NOT NULL,
	"qty" numeric(20,6) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"customer_id" varchar(24),
	"customer_name" varchar(200),
	"purchase_day" date NOT NULL,
	"warranty_months" integer NOT NULL,
	"warranty_from" date,
	"expires_on" date NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"print_count" integer DEFAULT 0 NOT NULL,
	"last_printed_at" timestamp with time zone,
	"issued_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "warranty_cards_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "warranty_cards_months_check" CHECK ("warranty_months" between 1 and 600),
	CONSTRAINT "warranty_cards_days_check" CHECK ("expires_on" >= "purchase_day"),
	CONSTRAINT "warranty_cards_print_count_check" CHECK ("print_count" >= 0),
	CONSTRAINT "warranty_cards_unit_check" CHECK (("unit_key" = '' and "serial_id" is null) or ("unit_key" <> '' and "serial_id" = "unit_key"))
);
--> statement-breakpoint
CREATE TABLE "unit_photos" (
	"id" varchar(24) PRIMARY KEY,
	"serial_id" varchar(24) NOT NULL,
	"file_id" varchar(24) NOT NULL,
	"caption" varchar(120),
	"sort" smallint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"added_by" varchar(24),
	"voided_at" timestamp with time zone,
	"voided_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unit_photos_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "unit_photos_void_check" CHECK (("status" = 'void') = ("voided_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "installment_applications" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"step" smallint DEFAULT 1 NOT NULL,
	"customer_id" varchar(24),
	"location_id" varchar(24),
	"plan_id" varchar(24),
	"goods" jsonb DEFAULT '[]' NOT NULL,
	"goods_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"down_payment" numeric(19,4) DEFAULT '0' NOT NULL,
	"first_due_on" date,
	"id_number" varchar(60),
	"address" varchar(300),
	"checks" jsonb DEFAULT '[]' NOT NULL,
	"checks_passed" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp with time zone,
	"signature_file_id" varchar(24),
	"signed_on_paper" boolean DEFAULT false NOT NULL,
	"signed_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"submitted_by" varchar(24),
	"decided_at" timestamp with time zone,
	"decided_by" varchar(24),
	"decision_reason" varchar(500),
	"decline_reasons" jsonb DEFAULT '[]' NOT NULL,
	"auto_approved" boolean DEFAULT false NOT NULL,
	"contract_id" varchar(24),
	"note" varchar(500),
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installment_applications_status_check" CHECK ("status" in ('draft', 'submitted', 'approved', 'declined', 'withdrawn')),
	CONSTRAINT "installment_applications_step_check" CHECK ("step" between 1 and 6),
	CONSTRAINT "installment_applications_money_check" CHECK ("goods_total" >= 0 and "down_payment" >= 0 and "down_payment" <= "goods_total"),
	CONSTRAINT "installment_applications_submitted_check" CHECK ("status" in ('draft', 'withdrawn') or ("customer_id" is not null and "location_id" is not null and "plan_id" is not null and "goods_total" > 0)),
	CONSTRAINT "installment_applications_approved_check" CHECK ("status" <> 'approved' or "contract_id" is not null),
	CONSTRAINT "installment_applications_goods_check" CHECK (jsonb_typeof("goods") = 'array' and jsonb_array_length("goods") <= 30),
	CONSTRAINT "installment_applications_version_check" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE TABLE "installment_contracts" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"status" text DEFAULT 'awaiting_deposit' NOT NULL,
	"channel" text DEFAULT 'backoffice' NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"plan_id" varchar(24) NOT NULL,
	"application_id" varchar(24),
	"sale_id" varchar(24),
	"goods" jsonb DEFAULT '[]' NOT NULL,
	"goods_total" numeric(19,4) NOT NULL,
	"down_payment" numeric(19,4) NOT NULL,
	"financed" numeric(19,4) NOT NULL,
	"fee_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"security_deposit" numeric(19,4) DEFAULT '0' NOT NULL,
	"terms" jsonb NOT NULL,
	"first_due_on" date NOT NULL,
	"schedule_version" integer DEFAULT 1 NOT NULL,
	"balance" numeric(19,4) DEFAULT '0' NOT NULL,
	"paid_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"late_fees_charged" numeric(19,4) DEFAULT '0' NOT NULL,
	"next_due_on" date,
	"days_late" integer DEFAULT 0 NOT NULL,
	"deposit_held" numeric(19,4) DEFAULT '0' NOT NULL,
	"signature_file_id" varchar(24),
	"signed_on_paper" boolean DEFAULT false NOT NULL,
	"approved_by" varchar(24),
	"approved_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"goods_released_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"defaulted_at" timestamp with time zone,
	"written_off_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"close_reason" varchar(500),
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installment_contracts_status_check" CHECK ("status" in ('awaiting_deposit', 'current', 'late', 'defaulted', 'paid', 'written_off', 'cancelled')),
	CONSTRAINT "installment_contracts_channel_check" CHECK ("channel" in ('backoffice', 'till')),
	CONSTRAINT "installment_contracts_money_check" CHECK ("goods_total" > 0 and "down_payment" >= 0 and "financed" > 0 and "financed" = "goods_total" - "down_payment"),
	CONSTRAINT "installment_contracts_amounts_check" CHECK ("fee_total" >= 0 and "security_deposit" >= 0 and "balance" >= 0 and "paid_total" >= 0 and "late_fees_charged" >= 0 and "deposit_held" >= 0 and "days_late" >= 0),
	CONSTRAINT "installment_contracts_sold_check" CHECK ("status" in ('awaiting_deposit', 'cancelled') or "sale_id" is not null),
	CONSTRAINT "installment_contracts_version_check" CHECK ("version" > 0 and "schedule_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "installment_documents" (
	"id" varchar(24) PRIMARY KEY,
	"application_id" varchar(24),
	"contract_id" varchar(24),
	"slot" varchar(40) NOT NULL,
	"label" varchar(80) NOT NULL,
	"file_id" varchar(24) NOT NULL,
	"removed_at" timestamp with time zone,
	"added_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installment_documents_owner_check" CHECK ("application_id" is not null or "contract_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "installment_events" (
	"id" varchar(24) PRIMARY KEY,
	"contract_id" varchar(24),
	"application_id" varchar(24),
	"line_id" varchar(24),
	"kind" text NOT NULL,
	"amount" numeric(19,4),
	"key" varchar(200),
	"note" varchar(1000),
	"data" jsonb DEFAULT '{}' NOT NULL,
	"by_user_id" varchar(24),
	"by_name" varchar(120),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installment_events_kind_check" CHECK ("kind" in ('created', 'saved', 'checked', 'submitted', 'approved', 'declined', 'withdrawn', 'sent_back', 'contract_created', 'activated', 'goods_released', 'payment', 'due', 'late', 'defaulted', 'paid_off', 'cancelled', 'rescheduled', 'refinanced', 'written_off', 'recovered', 'deposit_refunded', 'payment_reversed', 'document_added', 'fee_charged', 'late_fee', 'fee_waived', 'fee_refunded', 'reminder', 'call', 'promise', 'note', 'link_sent')),
	CONSTRAINT "installment_events_owner_check" CHECK ("contract_id" is not null or "application_id" is not null),
	CONSTRAINT "installment_events_amount_check" CHECK ("amount" is null or "amount" >= 0),
	CONSTRAINT "installment_events_charge_check" CHECK ("kind" not in ('fee_charged', 'late_fee', 'fee_waived', 'fee_refunded', 'written_off') or ("amount" is not null and "contract_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "installment_guarantors" (
	"id" varchar(24) PRIMARY KEY,
	"application_id" varchar(24),
	"contract_id" varchar(24),
	"full_name" varchar(120) NOT NULL,
	"phone" varchar(40),
	"relation" text DEFAULT 'other' NOT NULL,
	"id_number" varchar(60),
	"address" varchar(300),
	"id_file_id" varchar(24),
	"signature_file_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installment_guarantors_relation_check" CHECK ("relation" in ('family', 'employer', 'friend', 'other')),
	CONSTRAINT "installment_guarantors_name_check" CHECK (btrim("full_name") <> ''),
	CONSTRAINT "installment_guarantors_owner_check" CHECK ("application_id" is not null or "contract_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "installment_payments" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"contract_id" varchar(24) NOT NULL,
	"kind" text DEFAULT 'payment' NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"method" varchar(20) NOT NULL,
	"account_id" varchar(24),
	"reference" varchar(120),
	"paid_on" date NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"channel" text DEFAULT 'backoffice' NOT NULL,
	"allocation" jsonb DEFAULT '[]' NOT NULL,
	"late_fee_part" numeric(19,4) DEFAULT '0' NOT NULL,
	"fee_part" numeric(19,4) DEFAULT '0' NOT NULL,
	"principal_part" numeric(19,4) DEFAULT '0' NOT NULL,
	"payment_request_id" varchar(24),
	"sale_id" varchar(24),
	"posted_by_sale" boolean DEFAULT false NOT NULL,
	"idempotency_key" varchar(200) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"created_by" varchar(24),
	"created_by_name" varchar(120),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by" varchar(24),
	"reversed_by_name" varchar(120),
	"reversal_reason" varchar(500),
	CONSTRAINT "installment_payments_kind_check" CHECK ("kind" in ('payment', 'down_payment', 'payoff', 'recovery', 'deposit', 'deposit_refund')),
	CONSTRAINT "installment_payments_channel_check" CHECK ("channel" in ('backoffice', 'till', 'portal', 'android', 'link')),
	CONSTRAINT "installment_payments_amount_check" CHECK ("amount" > 0 and "late_fee_part" >= 0 and "fee_part" >= 0 and "principal_part" >= 0 and "late_fee_part" + "fee_part" + "principal_part" <= "amount"),
	CONSTRAINT "installment_payments_account_check" CHECK ("posted_by_sale" or "account_id" is not null),
	CONSTRAINT "installment_payments_allocation_check" CHECK (jsonb_typeof("allocation") = 'array'),
	CONSTRAINT "installment_payments_reversal_check" CHECK ("reversed_at" is null or ("reversal_reason" is not null and "kind" in ('payment', 'payoff', 'recovery')))
);
--> statement-breakpoint
CREATE TABLE "installment_plans" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"description" varchar(500),
	"min_total" numeric(19,4),
	"max_total" numeric(19,4),
	"product_scope" text DEFAULT 'all' NOT NULL,
	"category_ids" jsonb DEFAULT '[]' NOT NULL,
	"down_percent" numeric(9,4) DEFAULT '0' NOT NULL,
	"down_minimum" numeric(19,4) DEFAULT '0' NOT NULL,
	"payment_count" integer NOT NULL,
	"frequency" text DEFAULT 'monthly' NOT NULL,
	"grace_days" integer DEFAULT 0 NOT NULL,
	"last_payment" text DEFAULT 'same' NOT NULL,
	"balloon_percent" numeric(9,4),
	"rounding" text DEFAULT 'whole' NOT NULL,
	"fee_kind" text DEFAULT 'none' NOT NULL,
	"fee_amount" numeric(19,4),
	"fee_percent" numeric(9,4),
	"fee_when" text DEFAULT 'with_down' NOT NULL,
	"late_fee_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"late_fee_cap" numeric(19,4),
	"refund_unearned_fee" boolean DEFAULT false NOT NULL,
	"security_deposit" numeric(19,4) DEFAULT '0' NOT NULL,
	"check_credit_limit" boolean DEFAULT true NOT NULL,
	"max_open_contracts" integer,
	"max_days_late" integer,
	"documents" jsonb DEFAULT '[]' NOT NULL,
	"guarantor" text DEFAULT 'not_asked' NOT NULL,
	"auto_approve" boolean DEFAULT false NOT NULL,
	"auto_approve_under" numeric(19,4),
	"release" text DEFAULT 'on_deposit' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" varchar(24),
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installment_plans_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "installment_plans_scope_check" CHECK ("product_scope" in ('all', 'categories')),
	CONSTRAINT "installment_plans_frequency_check" CHECK ("frequency" in ('daily', 'weekly', 'monthly')),
	CONSTRAINT "installment_plans_last_payment_check" CHECK ("last_payment" in ('same', 'balloon')),
	CONSTRAINT "installment_plans_rounding_check" CHECK ("rounding" in ('whole', 'minor')),
	CONSTRAINT "installment_plans_fee_kind_check" CHECK ("fee_kind" in ('none', 'fixed', 'percent')),
	CONSTRAINT "installment_plans_fee_when_check" CHECK ("fee_when" in ('with_down', 'spread')),
	CONSTRAINT "installment_plans_guarantor_check" CHECK ("guarantor" in ('not_asked', 'optional', 'required')),
	CONSTRAINT "installment_plans_release_check" CHECK ("release" in ('on_deposit', 'on_payoff')),
	CONSTRAINT "installment_plans_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "installment_plans_count_check" CHECK ("payment_count" between 1 and 36),
	CONSTRAINT "installment_plans_grace_check" CHECK ("grace_days" between 0 and 30),
	CONSTRAINT "installment_plans_down_check" CHECK ("down_percent" >= 0 and "down_percent" < 100 and "down_minimum" >= 0),
	CONSTRAINT "installment_plans_totals_check" CHECK (("min_total" is null or "min_total" >= 0) and ("max_total" is null or "max_total" > 0) and ("min_total" is null or "max_total" is null or "min_total" <= "max_total")),
	CONSTRAINT "installment_plans_balloon_check" CHECK (("last_payment" = 'same' and "balloon_percent" is null) or ("last_payment" = 'balloon' and "balloon_percent" > 0 and "balloon_percent" < 100)),
	CONSTRAINT "installment_plans_fee_check" CHECK (("fee_kind" = 'none' and "fee_amount" is null and "fee_percent" is null) or ("fee_kind" = 'fixed' and "fee_amount" > 0 and "fee_percent" is null) or ("fee_kind" = 'percent' and "fee_percent" > 0 and "fee_percent" <= 100 and "fee_amount" is null)),
	CONSTRAINT "installment_plans_late_fee_check" CHECK ("late_fee_amount" >= 0 and ("late_fee_cap" is null or "late_fee_cap" >= "late_fee_amount")),
	CONSTRAINT "installment_plans_deposit_check" CHECK ("security_deposit" >= 0),
	CONSTRAINT "installment_plans_open_check" CHECK ("max_open_contracts" is null or "max_open_contracts" between 1 and 100),
	CONSTRAINT "installment_plans_days_late_check" CHECK ("max_days_late" is null or "max_days_late" between 0 and 365),
	CONSTRAINT "installment_plans_auto_check" CHECK ("auto_approve_under" is null or "auto_approve_under" > 0),
	CONSTRAINT "installment_plans_documents_check" CHECK (jsonb_typeof("documents") = 'array' and jsonb_array_length("documents") <= 12),
	CONSTRAINT "installment_plans_categories_check" CHECK (jsonb_typeof("category_ids") = 'array'),
	CONSTRAINT "installment_plans_version_check" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE TABLE "installment_schedule_lines" (
	"id" varchar(24) PRIMARY KEY,
	"contract_id" varchar(24) NOT NULL,
	"schedule_version" integer DEFAULT 1 NOT NULL,
	"number" integer NOT NULL,
	"due_on" date NOT NULL,
	"principal" numeric(19,4) NOT NULL,
	"fee" numeric(19,4) DEFAULT '0' NOT NULL,
	"late_fee" numeric(19,4) DEFAULT '0' NOT NULL,
	"paid_principal" numeric(19,4) DEFAULT '0' NOT NULL,
	"paid_fee" numeric(19,4) DEFAULT '0' NOT NULL,
	"paid_late_fee" numeric(19,4) DEFAULT '0' NOT NULL,
	"waived_fee" numeric(19,4) DEFAULT '0' NOT NULL,
	"waived_late_fee" numeric(19,4) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"late_fee_charged_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installment_schedule_lines_status_check" CHECK ("status" in ('open', 'part_paid', 'paid', 'waived', 'written_off', 'superseded')),
	CONSTRAINT "installment_schedule_lines_number_check" CHECK ("number" >= 1 and "schedule_version" >= 1),
	CONSTRAINT "installment_schedule_lines_money_check" CHECK ("principal" >= 0 and "fee" >= 0 and "late_fee" >= 0 and "paid_principal" >= 0 and "paid_principal" <= "principal" and "paid_fee" >= 0 and "paid_late_fee" >= 0),
	CONSTRAINT "installment_schedule_lines_fee_check" CHECK ("waived_fee" >= 0 and "paid_fee" + "waived_fee" <= "fee"),
	CONSTRAINT "installment_schedule_lines_late_fee_check" CHECK ("waived_late_fee" >= 0 and "paid_late_fee" + "waived_late_fee" <= "late_fee")
);
--> statement-breakpoint
CREATE TABLE "installment_settings" (
	"id" varchar(24) PRIMARY KEY,
	"remind_before" boolean DEFAULT true NOT NULL,
	"remind_on_day" boolean DEFAULT true NOT NULL,
	"remind_late3" boolean DEFAULT true NOT NULL,
	"remind_late7" boolean DEFAULT true NOT NULL,
	"channels" jsonb DEFAULT '["sms"]' NOT NULL,
	"default_after_days" integer DEFAULT 90 NOT NULL,
	"late_fee_hour" smallint DEFAULT 6 NOT NULL,
	"sign_on_reschedule" boolean DEFAULT true NOT NULL,
	"contract_terms" text,
	"till_plan_id" varchar(24),
	"offer_at_till" boolean DEFAULT true NOT NULL,
	"contract_prefix" varchar(10) DEFAULT 'IC-' NOT NULL,
	"application_prefix" varchar(10) DEFAULT 'IA-' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installment_settings_default_check" CHECK ("default_after_days" between 1 and 3650),
	CONSTRAINT "installment_settings_hour_check" CHECK ("late_fee_hour" between 0 and 23),
	CONSTRAINT "installment_settings_channels_check" CHECK (jsonb_typeof("channels") = 'array'),
	CONSTRAINT "installment_settings_prefix_check" CHECK (btrim("contract_prefix") <> '' and btrim("application_prefix") <> '')
);
--> statement-breakpoint
CREATE TABLE "job_attachments" (
	"id" varchar(24) PRIMARY KEY,
	"job_id" varchar(24) NOT NULL,
	"visit_id" varchar(24),
	"tag" text NOT NULL,
	"kind" text DEFAULT 'image' NOT NULL,
	"storage_key" text NOT NULL,
	"name" varchar(200) NOT NULL,
	"content_type" varchar(120),
	"size" integer DEFAULT 0 NOT NULL,
	"added_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_attachments_tag_check" CHECK ("tag" in ('before', 'fault', 'after', 'proof')),
	CONSTRAINT "job_attachments_kind_check" CHECK ("kind" in ('image', 'file'))
);
--> statement-breakpoint
CREATE TABLE "job_events" (
	"id" varchar(24) PRIMARY KEY,
	"job_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"stage" text,
	"text" text NOT NULL,
	"actor_id" varchar(24),
	"actor_name" varchar(160),
	"channel" varchar(20),
	"meta" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_events_kind_check" CHECK ("kind" in ('intake', 'stage', 'assigned', 'line', 'quote_sent', 'quote_answer', 'payment', 'message', 'visit', 'note', 'handover', 'cancelled', 'edited'))
);
--> statement-breakpoint
CREATE TABLE "job_lines" (
	"id" varchar(24) PRIMARY KEY,
	"job_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"product_id" varchar(24),
	"variant_id" varchar(24),
	"label" varchar(200) NOT NULL,
	"qty" numeric(20,6) NOT NULL,
	"unit_price" numeric(19,4) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"after_approval" boolean DEFAULT false NOT NULL,
	"added_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_lines_kind_check" CHECK ("kind" in ('part', 'labour')),
	CONSTRAINT "job_lines_amounts_check" CHECK ("qty" > 0 and "unit_price" >= 0),
	CONSTRAINT "job_lines_part_product_check" CHECK ("kind" <> 'part' or "product_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "job_quotes" (
	"id" varchar(24) PRIMARY KEY,
	"job_id" varchar(24) NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"token" varchar(48) NOT NULL,
	"lines" jsonb NOT NULL,
	"total" numeric(19,4) NOT NULL,
	"valid_until" timestamp with time zone,
	"deposit_required" numeric(19,4) DEFAULT '0' NOT NULL,
	"note" text,
	"sent_via" jsonb DEFAULT '[]' NOT NULL,
	"sent_at" timestamp with time zone,
	"viewed_at" timestamp with time zone,
	"answered_at" timestamp with time zone,
	"answered_via" text,
	"signature" jsonb,
	"signer_name" varchar(160),
	"answer_note" text,
	"decline_reason" text,
	"created_by" varchar(24),
	"answered_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_quotes_status_check" CHECK ("status" in ('draft', 'sent', 'viewed', 'approved', 'declined', 'expired', 'replaced')),
	CONSTRAINT "job_quotes_amounts_check" CHECK ("total" >= 0 and "deposit_required" >= 0),
	CONSTRAINT "job_quotes_via_check" CHECK ("answered_via" is null or "answered_via" in ('link', 'in_person', 'phone'))
);
--> statement-breakpoint
CREATE TABLE "job_settings" (
	"id" varchar(24) PRIMARY KEY,
	"normal_hours" integer DEFAULT 48 NOT NULL,
	"high_hours" integer DEFAULT 24 NOT NULL,
	"urgent_hours" integer DEFAULT 8 NOT NULL,
	"quote_valid_days" integer DEFAULT 7 NOT NULL,
	"check_fee" numeric(19,4) DEFAULT '0' NOT NULL,
	"online_approval" boolean DEFAULT true NOT NULL,
	"ask_signature" boolean DEFAULT false NOT NULL,
	"default_warranty_days" integer DEFAULT 0 NOT NULL,
	"terms" text,
	"print_qr" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_settings_hours_check" CHECK ("normal_hours" between 1 and 2160 and "high_hours" between 1 and 2160 and "urgent_hours" between 1 and 2160),
	CONSTRAINT "job_settings_quote_check" CHECK ("quote_valid_days" between 1 and 365 and "check_fee" >= 0 and "default_warranty_days" between 0 and 3650)
);
--> statement-breakpoint
CREATE TABLE "job_timers" (
	"id" varchar(24) PRIMARY KEY,
	"job_id" varchar(24) NOT NULL,
	"staff_id" varchar(24) NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"note" text,
	"billed_line_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_timers_order_check" CHECK ("ended_at" is null or "ended_at" >= "started_at")
);
--> statement-breakpoint
CREATE TABLE "job_visits" (
	"id" varchar(24) PRIMARY KEY,
	"job_id" varchar(24) NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"technician_id" varchar(24),
	"address" text,
	"note" text,
	"status" text DEFAULT 'planned' NOT NULL,
	"checked_in_at" timestamp with time zone,
	"checked_out_at" timestamp with time zone,
	"check_in_lat" text,
	"check_in_lng" text,
	"signature" jsonb,
	"notified_at" timestamp with time zone,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_visits_status_check" CHECK ("status" in ('planned', 'on_site', 'done', 'missed', 'cancelled')),
	CONSTRAINT "job_visits_window_check" CHECK ("ends_at" > "starts_at")
);
--> statement-breakpoint
CREATE TABLE "service_jobs" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"label" varchar(200) NOT NULL,
	"stage" text DEFAULT 'received' NOT NULL,
	"price" numeric(19,4) NOT NULL,
	"pickup_at" timestamp with time zone NOT NULL,
	"notes" text,
	"deposit_sale_id" varchar(24),
	"balance_sale_id" varchar(24),
	"created_by" varchar(24) NOT NULL,
	"actor_kind" text,
	"request_key" text,
	"stage_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"collected_at" timestamp with time zone,
	"item_name" varchar(200),
	"product_id" varchar(24),
	"origin_sale_id" varchar(24),
	"serial" varchar(120),
	"accessories" jsonb DEFAULT '[]' NOT NULL,
	"item_condition" text,
	"complaint" text,
	"fault" text,
	"diagnosis" text,
	"priority" text DEFAULT 'normal' NOT NULL,
	"due_at" timestamp with time zone,
	"sla_hours" integer,
	"sla_breached_at" timestamp with time zone,
	"technician_id" varchar(24),
	"is_field" boolean DEFAULT false NOT NULL,
	"address" text,
	"warranty_claim_id" varchar(24),
	"deposit_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"deposit_receipt_id" varchar(24),
	"approved_total" numeric(19,4),
	"outcome" text,
	"cancel_reason" text,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" varchar(24),
	"track_token" varchar(48),
	"handed_over_at" timestamp with time zone,
	"handover_warranty_days" integer,
	"handover_signature" jsonb,
	"handover_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_jobs_stage_check" CHECK ("stage" in ('received', 'diagnosing', 'awaiting_approval', 'waiting_parts', 'in_progress', 'ready', 'collected', 'cancelled')),
	CONSTRAINT "service_jobs_priority_check" CHECK ("priority" in ('normal', 'high', 'urgent')),
	CONSTRAINT "service_jobs_outcome_check" CHECK ("outcome" is null or "outcome" in ('repaired', 'not_repaired')),
	CONSTRAINT "service_jobs_price_check" CHECK ("price" >= 0 and "deposit_amount" >= 0),
	CONSTRAINT "service_jobs_one_sale_check" CHECK ("deposit_sale_id" is null or "balance_sale_id" is null),
	CONSTRAINT "service_jobs_collected_check" CHECK (("stage" = 'collected') = ("collected_at" is not null)),
	CONSTRAINT "service_jobs_cancelled_check" CHECK (("stage" = 'cancelled') = ("cancelled_at" is not null)),
	CONSTRAINT "service_jobs_actor_kind_check" CHECK ("actor_kind" is null or "actor_kind" in ('member', 'operator', 'device', 'customer', 'api_key', 'webhook', 'system'))
);
--> statement-breakpoint
CREATE TABLE "trade_ins" (
	"id" varchar(24) PRIMARY KEY,
	"sale_id" varchar(24) NOT NULL,
	"sale_number" varchar(60) NOT NULL,
	"tender_position" integer NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"customer_id" varchar(24),
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"product_name" varchar(200) NOT NULL,
	"variant_name" varchar(200),
	"sku" varchar(80),
	"qty" numeric(20,6) NOT NULL,
	"value" numeric(19,4) NOT NULL,
	"unit_cost" numeric(21,6) NOT NULL,
	"serial_id" varchar(24),
	"serial" varchar(80),
	"serial_before" jsonb,
	"condition" text NOT NULL,
	"condition_note" varchar(500),
	"status" text DEFAULT 'in_stock' NOT NULL,
	"movement_key" varchar(240) NOT NULL,
	"taken_by_user_id" varchar(24),
	"taken_by_name" varchar(120),
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reversed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trade_ins_sale_id_tender_position_unique" UNIQUE("sale_id","tender_position"),
	CONSTRAINT "trade_ins_condition_check" CHECK ("condition" in ('as_new', 'good', 'fair', 'poor')),
	CONSTRAINT "trade_ins_status_check" CHECK ("status" in ('in_stock', 'reversed')),
	CONSTRAINT "trade_ins_amounts_check" CHECK ("qty" > 0 and "value" > 0 and "unit_cost" >= 0),
	CONSTRAINT "trade_ins_reversed_check" CHECK (("status" = 'reversed') = ("reversed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "warranty_claim_events" (
	"id" varchar(24) PRIMARY KEY,
	"claim_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"faulty_state" text,
	"note" varchar(1000),
	"by_user_id" varchar(24),
	"by_name" varchar(120),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "warranty_claim_events_kind_check" CHECK ("kind" in ('status', 'note', 'faulty')),
	CONSTRAINT "warranty_claim_events_status_check" CHECK (("from_status" is null or "from_status" in ('received', 'with_supplier', 'repaired', 'replaced', 'refunded', 'rejected', 'returned')) and ("to_status" is null or "to_status" in ('received', 'with_supplier', 'repaired', 'replaced', 'refunded', 'rejected', 'returned'))),
	CONSTRAINT "warranty_claim_events_faulty_state_check" CHECK ("faulty_state" is null or "faulty_state" in ('held', 'to_supplier', 'written_off', 'restocked'))
);
--> statement-breakpoint
CREATE TABLE "warranty_claims" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL CONSTRAINT "warranty_claims_number_unique" UNIQUE,
	"status" text DEFAULT 'received' NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"customer_id" varchar(24),
	"customer_name" varchar(200),
	"customer_phone" varchar(40),
	"sale_id" varchar(24),
	"sale_line_id" varchar(24),
	"sale_number" varchar(60),
	"sold_at" timestamp with time zone,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"product_name" varchar(200) NOT NULL,
	"variant_name" varchar(200),
	"sku" varchar(80),
	"serial_id" varchar(24),
	"serial" varchar(80),
	"warranty_until" date,
	"in_warranty" boolean NOT NULL,
	"fault" varchar(1000) NOT NULL,
	"condition" varchar(500),
	"supplier_id" varchar(24),
	"goodwill_note" varchar(500),
	"replacement_serial_id" varchar(24),
	"faulty_state" text,
	"purchase_return_id" varchar(24),
	"adjustment_id" varchar(24),
	"sale_return_id" varchar(24),
	"resolved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "warranty_claims_status_check" CHECK ("status" in ('received', 'with_supplier', 'repaired', 'replaced', 'refunded', 'rejected', 'returned')),
	CONSTRAINT "warranty_claims_faulty_state_check" CHECK ("faulty_state" is null or "faulty_state" in ('held', 'to_supplier', 'written_off', 'restocked')),
	CONSTRAINT "warranty_claims_fault_check" CHECK (length(trim("fault")) > 0),
	CONSTRAINT "warranty_claims_replaced_check" CHECK ("status" <> 'replaced' or "faulty_state" is not null),
	CONSTRAINT "warranty_claims_refunded_check" CHECK ("status" <> 'refunded' or "sale_return_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "installment_eligible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "device_models_brand_name_key" ON "device_models" (coalesce("brand_id", ''),lower("name"));--> statement-breakpoint
CREATE INDEX "device_models_released_idx" ON "device_models" ("released_on");--> statement-breakpoint
CREATE UNIQUE INDEX "model_accessories_pair_key" ON "model_accessories" ("model_id","product_id");--> statement-breakpoint
CREATE INDEX "model_accessories_product_idx" ON "model_accessories" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "model_products_product_key" ON "model_products" ("product_id");--> statement-breakpoint
CREATE INDEX "model_products_model_idx" ON "model_products" ("model_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cross_sell_links_pair_key" ON "cross_sell_links" ("product_id","suggested_product_id");--> statement-breakpoint
CREATE INDEX "cross_sell_links_suggested_idx" ON "cross_sell_links" ("suggested_product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_activations_serial_id_key" ON "device_activations" ("serial_id");--> statement-breakpoint
CREATE UNIQUE INDEX "unit_grades_serial_id_key" ON "unit_grades" ("serial_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_profiles_product_id_key" ON "device_profiles" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "warranty_cards_number_key" ON "warranty_cards" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "warranty_cards_unit_key" ON "warranty_cards" ("sale_line_id","unit_key");--> statement-breakpoint
CREATE INDEX "warranty_cards_sale_idx" ON "warranty_cards" ("sale_id");--> statement-breakpoint
CREATE INDEX "warranty_cards_serial_idx" ON "warranty_cards" ("serial") WHERE "serial" is not null;--> statement-breakpoint
CREATE INDEX "unit_photos_serial_idx" ON "unit_photos" ("serial_id","sort");--> statement-breakpoint
CREATE UNIQUE INDEX "installment_applications_number_key" ON "installment_applications" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "installment_applications_contract_key" ON "installment_applications" ("contract_id") WHERE "contract_id" is not null;--> statement-breakpoint
CREATE INDEX "installment_applications_status_idx" ON "installment_applications" ("status","updated_at");--> statement-breakpoint
CREATE INDEX "installment_applications_customer_idx" ON "installment_applications" ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "installment_contracts_number_key" ON "installment_contracts" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "installment_contracts_sale_key" ON "installment_contracts" ("sale_id") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "installment_contracts_application_key" ON "installment_contracts" ("application_id") WHERE "application_id" is not null;--> statement-breakpoint
CREATE INDEX "installment_contracts_status_idx" ON "installment_contracts" ("status","next_due_on");--> statement-breakpoint
CREATE INDEX "installment_contracts_customer_idx" ON "installment_contracts" ("customer_id","status");--> statement-breakpoint
CREATE INDEX "installment_contracts_location_idx" ON "installment_contracts" ("location_id","status");--> statement-breakpoint
CREATE INDEX "installment_documents_application_idx" ON "installment_documents" ("application_id");--> statement-breakpoint
CREATE INDEX "installment_documents_contract_idx" ON "installment_documents" ("contract_id");--> statement-breakpoint
CREATE UNIQUE INDEX "installment_events_key" ON "installment_events" ("key") WHERE "key" is not null;--> statement-breakpoint
CREATE INDEX "installment_events_contract_idx" ON "installment_events" ("contract_id","at");--> statement-breakpoint
CREATE INDEX "installment_events_application_idx" ON "installment_events" ("application_id","at");--> statement-breakpoint
CREATE INDEX "installment_events_kind_idx" ON "installment_events" ("kind","at");--> statement-breakpoint
CREATE UNIQUE INDEX "installment_guarantors_application_key" ON "installment_guarantors" ("application_id") WHERE "application_id" is not null;--> statement-breakpoint
CREATE INDEX "installment_guarantors_contract_idx" ON "installment_guarantors" ("contract_id");--> statement-breakpoint
CREATE UNIQUE INDEX "installment_payments_number_key" ON "installment_payments" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "installment_payments_key" ON "installment_payments" ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "installment_payments_request_key" ON "installment_payments" ("payment_request_id") WHERE "payment_request_id" is not null;--> statement-breakpoint
CREATE INDEX "installment_payments_contract_idx" ON "installment_payments" ("contract_id","paid_at");--> statement-breakpoint
CREATE INDEX "installment_payments_day_idx" ON "installment_payments" ("paid_on");--> statement-breakpoint
CREATE UNIQUE INDEX "installment_plans_name_key" ON "installment_plans" (lower("name"));--> statement-breakpoint
CREATE INDEX "installment_plans_status_idx" ON "installment_plans" ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "installment_schedule_lines_number_key" ON "installment_schedule_lines" ("contract_id","schedule_version","number");--> statement-breakpoint
CREATE INDEX "installment_schedule_lines_due_idx" ON "installment_schedule_lines" ("status","due_on");--> statement-breakpoint
CREATE INDEX "installment_schedule_lines_contract_idx" ON "installment_schedule_lines" ("contract_id","due_on");--> statement-breakpoint
CREATE UNIQUE INDEX "installment_settings_singleton_key" ON "installment_settings" ((true));--> statement-breakpoint
CREATE INDEX "job_attachments_job_idx" ON "job_attachments" ("job_id","tag");--> statement-breakpoint
CREATE INDEX "job_events_job_idx" ON "job_events" ("job_id","at");--> statement-breakpoint
CREATE INDEX "job_lines_job_idx" ON "job_lines" ("job_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "job_quotes_version_key" ON "job_quotes" ("job_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "job_quotes_token_key" ON "job_quotes" ("token");--> statement-breakpoint
CREATE UNIQUE INDEX "job_quotes_live_key" ON "job_quotes" ("job_id") WHERE "status" in ('draft', 'sent', 'viewed');--> statement-breakpoint
CREATE UNIQUE INDEX "job_settings_singleton_key" ON "job_settings" ((true));--> statement-breakpoint
CREATE INDEX "job_timers_job_idx" ON "job_timers" ("job_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "job_timers_running_key" ON "job_timers" ("staff_id") WHERE "ended_at" is null;--> statement-breakpoint
CREATE INDEX "job_visits_job_idx" ON "job_visits" ("job_id","starts_at");--> statement-breakpoint
CREATE INDEX "job_visits_technician_idx" ON "job_visits" ("technician_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "service_jobs_number_key" ON "service_jobs" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "service_jobs_deposit_sale_id_key" ON "service_jobs" ("deposit_sale_id") WHERE "deposit_sale_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "service_jobs_balance_sale_id_key" ON "service_jobs" ("balance_sale_id") WHERE "balance_sale_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "service_jobs_created_by_request_key_key" ON "service_jobs" ("created_by","request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "service_jobs_track_token_key" ON "service_jobs" ("track_token") WHERE "track_token" is not null;--> statement-breakpoint
CREATE INDEX "service_jobs_location_stage_idx" ON "service_jobs" ("location_id","stage","id");--> statement-breakpoint
CREATE INDEX "service_jobs_customer_idx" ON "service_jobs" ("customer_id");--> statement-breakpoint
CREATE INDEX "service_jobs_technician_idx" ON "service_jobs" ("technician_id","stage");--> statement-breakpoint
CREATE INDEX "service_jobs_due_idx" ON "service_jobs" ("due_at") WHERE "stage" not in ('collected', 'cancelled');--> statement-breakpoint
CREATE INDEX "trade_ins_taken_at_index" ON "trade_ins" ("taken_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "trade_ins_location_id_taken_at_index" ON "trade_ins" ("location_id","taken_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "trade_ins_product_id_index" ON "trade_ins" ("product_id","variant_id");--> statement-breakpoint
CREATE INDEX "warranty_claim_events_claim_id_at_index" ON "warranty_claim_events" ("claim_id","at");--> statement-breakpoint
CREATE INDEX "warranty_claims_status_created_at_index" ON "warranty_claims" ("status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "warranty_claims_location_id_created_at_index" ON "warranty_claims" ("location_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "warranty_claims_sale_id_index" ON "warranty_claims" ("sale_id") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE INDEX "warranty_claims_serial_id_index" ON "warranty_claims" ("serial_id") WHERE "serial_id" is not null;--> statement-breakpoint
CREATE INDEX "warranty_claims_customer_id_index" ON "warranty_claims" ("customer_id") WHERE "customer_id" is not null;--> statement-breakpoint
CREATE INDEX "warranty_claims_product_id_variant_id_index" ON "warranty_claims" ("product_id","variant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "warranty_claims_request_key_index" ON "warranty_claims" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
ALTER TABLE "device_models" ADD CONSTRAINT "device_models_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id");--> statement-breakpoint
ALTER TABLE "model_accessories" ADD CONSTRAINT "model_accessories_model_id_fkey" FOREIGN KEY ("model_id") REFERENCES "device_models"("id");--> statement-breakpoint
ALTER TABLE "model_accessories" ADD CONSTRAINT "model_accessories_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "model_products" ADD CONSTRAINT "model_products_model_id_fkey" FOREIGN KEY ("model_id") REFERENCES "device_models"("id");--> statement-breakpoint
ALTER TABLE "model_products" ADD CONSTRAINT "model_products_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "cross_sell_links" ADD CONSTRAINT "cross_sell_links_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "cross_sell_links" ADD CONSTRAINT "cross_sell_links_suggested_product_id_fkey" FOREIGN KEY ("suggested_product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "device_activations" ADD CONSTRAINT "device_activations_serial_id_fkey" FOREIGN KEY ("serial_id") REFERENCES "stock_serials"("id");--> statement-breakpoint
ALTER TABLE "grade_prices" ADD CONSTRAINT "grade_prices_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "grade_prices" ADD CONSTRAINT "grade_prices_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "unit_grades" ADD CONSTRAINT "unit_grades_serial_id_fkey" FOREIGN KEY ("serial_id") REFERENCES "stock_serials"("id");--> statement-breakpoint
ALTER TABLE "device_profiles" ADD CONSTRAINT "device_profiles_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "warranty_cards" ADD CONSTRAINT "warranty_cards_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "warranty_cards" ADD CONSTRAINT "warranty_cards_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "unit_photos" ADD CONSTRAINT "unit_photos_serial_id_fkey" FOREIGN KEY ("serial_id") REFERENCES "stock_serials"("id");--> statement-breakpoint
ALTER TABLE "installment_applications" ADD CONSTRAINT "installment_applications_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "installment_applications" ADD CONSTRAINT "installment_applications_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "installment_applications" ADD CONSTRAINT "installment_applications_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "installment_plans"("id");--> statement-breakpoint
ALTER TABLE "installment_applications" ADD CONSTRAINT "installment_applications_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "installment_applications" ADD CONSTRAINT "installment_applications_submitted_by_fkey" FOREIGN KEY ("submitted_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "installment_applications" ADD CONSTRAINT "installment_applications_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "installment_contracts" ADD CONSTRAINT "installment_contracts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "installment_contracts" ADD CONSTRAINT "installment_contracts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "installment_contracts" ADD CONSTRAINT "installment_contracts_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "installment_plans"("id");--> statement-breakpoint
ALTER TABLE "installment_contracts" ADD CONSTRAINT "installment_contracts_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "installment_applications"("id");--> statement-breakpoint
ALTER TABLE "installment_contracts" ADD CONSTRAINT "installment_contracts_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "installment_contracts" ADD CONSTRAINT "installment_contracts_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "installment_contracts" ADD CONSTRAINT "installment_contracts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "installment_documents" ADD CONSTRAINT "installment_documents_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "installment_applications"("id");--> statement-breakpoint
ALTER TABLE "installment_documents" ADD CONSTRAINT "installment_documents_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "installment_contracts"("id");--> statement-breakpoint
ALTER TABLE "installment_documents" ADD CONSTRAINT "installment_documents_added_by_fkey" FOREIGN KEY ("added_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "installment_events" ADD CONSTRAINT "installment_events_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "installment_contracts"("id");--> statement-breakpoint
ALTER TABLE "installment_events" ADD CONSTRAINT "installment_events_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "installment_applications"("id");--> statement-breakpoint
ALTER TABLE "installment_guarantors" ADD CONSTRAINT "installment_guarantors_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "installment_applications"("id");--> statement-breakpoint
ALTER TABLE "installment_guarantors" ADD CONSTRAINT "installment_guarantors_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "installment_contracts"("id");--> statement-breakpoint
ALTER TABLE "installment_payments" ADD CONSTRAINT "installment_payments_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "installment_contracts"("id");--> statement-breakpoint
ALTER TABLE "installment_payments" ADD CONSTRAINT "installment_payments_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "installment_payments" ADD CONSTRAINT "installment_payments_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "installment_payments" ADD CONSTRAINT "installment_payments_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "installment_payments" ADD CONSTRAINT "installment_payments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "installment_payments" ADD CONSTRAINT "installment_payments_reversed_by_fkey" FOREIGN KEY ("reversed_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "installment_plans" ADD CONSTRAINT "installment_plans_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "installment_plans" ADD CONSTRAINT "installment_plans_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "installment_schedule_lines" ADD CONSTRAINT "installment_schedule_lines_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "installment_contracts"("id");--> statement-breakpoint
ALTER TABLE "installment_settings" ADD CONSTRAINT "installment_settings_till_plan_fkey" FOREIGN KEY ("till_plan_id") REFERENCES "installment_plans"("id");--> statement-breakpoint
ALTER TABLE "installment_settings" ADD CONSTRAINT "installment_settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "job_attachments" ADD CONSTRAINT "job_attachments_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "service_jobs"("id");--> statement-breakpoint
ALTER TABLE "job_events" ADD CONSTRAINT "job_events_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "service_jobs"("id");--> statement-breakpoint
ALTER TABLE "job_lines" ADD CONSTRAINT "job_lines_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "service_jobs"("id");--> statement-breakpoint
ALTER TABLE "job_lines" ADD CONSTRAINT "job_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "job_quotes" ADD CONSTRAINT "job_quotes_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "service_jobs"("id");--> statement-breakpoint
ALTER TABLE "job_timers" ADD CONSTRAINT "job_timers_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "service_jobs"("id");--> statement-breakpoint
ALTER TABLE "job_timers" ADD CONSTRAINT "job_timers_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "job_visits" ADD CONSTRAINT "job_visits_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "service_jobs"("id");--> statement-breakpoint
ALTER TABLE "job_visits" ADD CONSTRAINT "job_visits_technician_id_fkey" FOREIGN KEY ("technician_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_deposit_sale_id_fkey" FOREIGN KEY ("deposit_sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_balance_sale_id_fkey" FOREIGN KEY ("balance_sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_technician_id_fkey" FOREIGN KEY ("technician_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_origin_sale_id_fkey" FOREIGN KEY ("origin_sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "trade_ins" ADD CONSTRAINT "trade_ins_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "trade_ins" ADD CONSTRAINT "trade_ins_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "trade_ins" ADD CONSTRAINT "trade_ins_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "trade_ins" ADD CONSTRAINT "trade_ins_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "trade_ins" ADD CONSTRAINT "trade_ins_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "trade_ins" ADD CONSTRAINT "trade_ins_serial_id_fkey" FOREIGN KEY ("serial_id") REFERENCES "stock_serials"("id");--> statement-breakpoint
ALTER TABLE "trade_ins" ADD CONSTRAINT "trade_ins_taken_by_user_id_fkey" FOREIGN KEY ("taken_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "warranty_claim_events" ADD CONSTRAINT "warranty_claim_events_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "warranty_claims"("id");--> statement-breakpoint
ALTER TABLE "warranty_claim_events" ADD CONSTRAINT "warranty_claim_events_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_sale_line_id_fkey" FOREIGN KEY ("sale_line_id") REFERENCES "sale_lines"("id");--> statement-breakpoint
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_serial_id_fkey" FOREIGN KEY ("serial_id") REFERENCES "stock_serials"("id");--> statement-breakpoint
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_replacement_serial_id_fkey" FOREIGN KEY ("replacement_serial_id") REFERENCES "stock_serials"("id");--> statement-breakpoint
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_purchase_return_id_fkey" FOREIGN KEY ("purchase_return_id") REFERENCES "purchase_returns"("id");--> statement-breakpoint
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_adjustment_id_fkey" FOREIGN KEY ("adjustment_id") REFERENCES "stock_adjustments"("id");--> statement-breakpoint
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_sale_return_id_fkey" FOREIGN KEY ("sale_return_id") REFERENCES "sale_returns"("id");--> statement-breakpoint
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'quotation', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'hrApproval', 'attendanceWaiver', 'variablePayType', 'variablePayEntry', 'bonusTemplate', 'taxYear', 'taxDeclaration', 'providentFund', 'gratuity', 'payChange', 'letterTemplate', 'employeeLetter', 'appraisalForm', 'appraisalCycle', 'appraisal', 'training', 'employeeTraining', 'jobOpening', 'candidate', 'openShift', 'availability', 'expenseClaim', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon', 'promotion', 'customerTask', 'customerFeedback', 'reportSchedule', 'stockSerial', 'restaurantFloor', 'kitchenStation', 'modifierGroup', 'menuWindow', 'restaurantTab', 'kitchenTicket', 'restaurantBooking', 'restaurantWaitlist', 'restaurantChannels', 'restaurantDelivery', 'appointment', 'serviceJob', 'serviceJobSettings', 'warrantyClaim', 'installmentPlan', 'installmentApplication', 'installmentContract', 'installmentPayment'));--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind_check", ADD CONSTRAINT "stock_movements_kind_check" CHECK ("kind" in ('opening', 'sale', 'sale_return', 'purchase_receipt', 'purchase_return', 'adjustment', 'count', 'transfer_out', 'transfer_in', 'trade_in', 'warranty'));--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_source_kind_check", ADD CONSTRAINT "stock_movements_source_kind_check" CHECK ("source_kind" in ('sale', 'sale_return', 'goods_receipt', 'purchase_return', 'stock_adjustment', 'stock_count', 'transfer', 'opening_import', 'trade_in', 'warranty_claim', 'manual'));--> statement-breakpoint
ALTER TABLE "stock_serial_events" DROP CONSTRAINT "stock_serial_events_kind_check", ADD CONSTRAINT "stock_serial_events_kind_check" CHECK ("kind" in ('in_stock', 'in_transit', 'sold', 'returned_to_supplier', 'written_off', 'faulty', 'flagged', 'unflagged', 'edited'));--> statement-breakpoint
ALTER TABLE "stock_serial_events" DROP CONSTRAINT "stock_serial_events_ref_type_check", ADD CONSTRAINT "stock_serial_events_ref_type_check" CHECK ("ref_type" in ('receipt', 'sale', 'sale_return', 'void', 'transfer_out', 'transfer_in', 'supplier_return', 'adjustment', 'count', 'trade_in', 'warranty_claim', 'manual'));--> statement-breakpoint
ALTER TABLE "stock_serials" DROP CONSTRAINT "stock_serials_status_check", ADD CONSTRAINT "stock_serials_status_check" CHECK ("status" in ('in_stock', 'in_transit', 'sold', 'returned_to_supplier', 'written_off', 'faulty'));--> statement-breakpoint
ALTER TABLE "sale_tenders" DROP CONSTRAINT "sale_tenders_method_check", ADD CONSTRAINT "sale_tenders_method_check" CHECK ("method" in ('cash', 'card', 'bank', 'manual', 'store_credit', 'loyalty', 'gift_card', 'trade_in', 'installment', 'credit'));--> statement-breakpoint
ALTER TABLE "journals" DROP CONSTRAINT "journals_source_kind_check", ADD CONSTRAINT "journals_source_kind_check" CHECK ("source_kind" in ('sale', 'sale_return', 'register_session', 'loyalty', 'gift_card', 'store_credit', 'goods_receipt', 'supplier_bill', 'supplier_payment', 'purchase_return', 'stock_adjustment', 'stock_count', 'opening_stock', 'transfer', 'customer_receipt', 'expense', 'fund_transfer', 'opening_balance', 'opening_due', 'fixed_asset', 'customer_write_off', 'owner_money', 'loan', 'tax_settlement', 'pay_run', 'pay_run_payment', 'payroll_liability_payment', 'employee_advance', 'installment_payment', 'installment_charge', 'manual'));