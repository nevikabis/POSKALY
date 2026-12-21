CREATE TABLE "tag_events" (
	"id" varchar(24) PRIMARY KEY,
	"tag_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"location_id" varchar(24),
	"other_tag_id" varchar(24),
	"print_job_id" varchar(24),
	"details" jsonb,
	"note" varchar(500),
	"by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tag_events_kind_check" CHECK ("kind" in ('issued', 'reissued', 'lost', 'retired', 'printed', 'scanned'))
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" varchar(24) PRIMARY KEY,
	"code" varchar(64) NOT NULL,
	"kind" text NOT NULL,
	"subject_type" varchar(40) NOT NULL,
	"subject_id" varchar(24),
	"subject_label" varchar(200),
	"status" text DEFAULT 'active' NOT NULL,
	"location_id" varchar(24),
	"replaces_id" varchar(24),
	"replaced_by_id" varchar(24),
	"numbered" boolean DEFAULT true NOT NULL,
	"prints" integer DEFAULT 0 NOT NULL,
	"note" varchar(500),
	"issued_by" varchar(24),
	"ended_at" timestamp with time zone,
	"ended_by" varchar(24),
	"end_reason" varchar(500),
	"last_scanned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tags_kind_check" CHECK ("kind" in ('member_card', 'garment', 'room_key', 'other')),
	CONSTRAINT "tags_status_check" CHECK ("status" in ('active', 'replaced', 'lost', 'retired')),
	CONSTRAINT "tags_code_check" CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_./:-]{0,63}$'),
	CONSTRAINT "tags_subject_type_check" CHECK ("subject_type" ~ '^[a-z][a-z_]{1,39}$'),
	CONSTRAINT "tags_prints_check" CHECK ("prints" >= 0),
	CONSTRAINT "tags_replaces_check" CHECK ("replaces_id" is null or "replaces_id" <> "id"),
	CONSTRAINT "tags_ended_check" CHECK (("status" = 'active') = ("ended_at" is null))
);
--> statement-breakpoint
CREATE TABLE "asset_downtimes" (
	"id" varchar(24) PRIMARY KEY,
	"asset_id" varchar(24) NOT NULL,
	"ticket_id" varchar(24),
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"reason" varchar(500) NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resource_id" varchar(24),
	"resource_block_id" varchar(40),
	"notes" jsonb DEFAULT '[]' NOT NULL,
	"created_by" varchar(24),
	"ended_at" timestamp with time zone,
	"ended_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_downtimes_status_check" CHECK ("status" in ('open', 'ended', 'cancelled')),
	CONSTRAINT "asset_downtimes_window_check" CHECK ("ends_at" is null or "ends_at" > "starts_at"),
	CONSTRAINT "asset_downtimes_reason_check" CHECK (btrim("reason") <> '')
);
--> statement-breakpoint
CREATE TABLE "asset_maintenance_costs" (
	"id" varchar(24) PRIMARY KEY,
	"ticket_id" varchar(24) NOT NULL,
	"asset_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"paid_with" text NOT NULL,
	"location_id" varchar(24),
	"reverses_id" varchar(24),
	"vendor_name" varchar(200),
	"posted_at" timestamp with time zone,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_maintenance_costs_kind_check" CHECK ("kind" in ('cost', 'reversal')),
	CONSTRAINT "asset_maintenance_costs_paid_with_check" CHECK ("paid_with" in ('cash', 'bank', 'payable')),
	CONSTRAINT "asset_maintenance_costs_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "asset_maintenance_costs_reversal_check" CHECK (("kind" = 'reversal') = ("reverses_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "asset_maintenance_tickets" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"asset_id" varchar(24) NOT NULL,
	"location_id" varchar(24),
	"status" text DEFAULT 'open' NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"title" varchar(200) NOT NULL,
	"problem" varchar(2000),
	"technician_id" varchar(24),
	"technician_name" varchar(200),
	"notes" varchar(4000),
	"service_plan_id" varchar(24),
	"cost" numeric(19,4) DEFAULT '0' NOT NULL,
	"paid_with" text,
	"vendor_name" varchar(200),
	"opened_by" varchar(24),
	"closed_at" timestamp with time zone,
	"closed_by" varchar(24),
	"close_note" varchar(1000),
	"reopen_count" integer DEFAULT 0 NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" varchar(24),
	"request_key" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_maintenance_tickets_status_check" CHECK ("status" in ('open', 'closed', 'cancelled')),
	CONSTRAINT "asset_maintenance_tickets_priority_check" CHECK ("priority" in ('low', 'normal', 'high', 'urgent')),
	CONSTRAINT "asset_maintenance_tickets_paid_with_check" CHECK ("paid_with" is null or "paid_with" in ('cash', 'bank', 'payable')),
	CONSTRAINT "asset_maintenance_tickets_cost_check" CHECK ("cost" >= 0),
	CONSTRAINT "asset_maintenance_tickets_title_check" CHECK (btrim("title") <> ''),
	CONSTRAINT "asset_maintenance_tickets_closed_check" CHECK (("status" = 'closed') = ("closed_at" is not null)),
	CONSTRAINT "asset_maintenance_tickets_reopen_check" CHECK ("reopen_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "asset_resource_links" (
	"id" varchar(24) PRIMARY KEY,
	"asset_id" varchar(24) NOT NULL,
	"resource_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" varchar(24),
	"unlinked_at" timestamp with time zone,
	"unlinked_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_resource_links_status_check" CHECK ("status" in ('active', 'unlinked'))
);
--> statement-breakpoint
CREATE TABLE "asset_service_plans" (
	"id" varchar(24) PRIMARY KEY,
	"asset_id" varchar(24) NOT NULL,
	"title" varchar(200) NOT NULL,
	"every_days" integer NOT NULL,
	"last_done_day" date,
	"next_due_day" date NOT NULL,
	"reminded_due_day" date,
	"status" text DEFAULT 'active' NOT NULL,
	"note" varchar(500),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_service_plans_status_check" CHECK ("status" in ('active', 'paused', 'ended')),
	CONSTRAINT "asset_service_plans_every_days_check" CHECK ("every_days" between 1 and 3650),
	CONSTRAINT "asset_service_plans_title_check" CHECK (btrim("title") <> '')
);
--> statement-breakpoint
CREATE TABLE "asset_warranties" (
	"id" varchar(24) PRIMARY KEY,
	"asset_id" varchar(24) NOT NULL,
	"provider" varchar(200) NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"terms" varchar(2000),
	"reference" varchar(100),
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" varchar(24),
	"voided_at" timestamp with time zone,
	"voided_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_warranties_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "asset_warranties_days_check" CHECK ("ends_on" >= "starts_on"),
	CONSTRAINT "asset_warranties_provider_check" CHECK (btrim("provider") <> '')
);
--> statement-breakpoint
CREATE TABLE "customer_packages" (
	"id" varchar(24) PRIMARY KEY,
	"package_plan_id" varchar(24),
	"membership_id" varchar(24),
	"name" varchar(120) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"sale_id" varchar(24) NOT NULL,
	"sale_line_id" varchar(24) NOT NULL,
	"ordinal" integer DEFAULT 1 NOT NULL,
	"sale_number" varchar(40) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"value" numeric(19,4) DEFAULT '0' NOT NULL,
	"recognised" numeric(19,4) DEFAULT '0' NOT NULL,
	"total_uses" integer NOT NULL,
	"used_uses" integer DEFAULT 0 NOT NULL,
	"items" jsonb NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"status" text DEFAULT 'active' NOT NULL,
	"schedule_id" varchar(24),
	"reminded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_packages_status_check" CHECK ("status" in ('active', 'used_up', 'expired', 'cancelled')),
	CONSTRAINT "customer_packages_uses_check" CHECK ("total_uses" > 0 and "used_uses" >= 0 and "used_uses" <= "total_uses"),
	CONSTRAINT "customer_packages_value_check" CHECK ("value" >= 0 and "recognised" >= 0 and "recognised" <= "value"),
	CONSTRAINT "customer_packages_dates_check" CHECK ("ends_on" is null or "ends_on" >= "starts_on"),
	CONSTRAINT "customer_packages_source_check" CHECK ("package_plan_id" is not null or "membership_id" is not null),
	CONSTRAINT "customer_packages_items_check" CHECK (jsonb_typeof("items") = 'array')
);
--> statement-breakpoint
CREATE TABLE "membership_events" (
	"id" varchar(24) PRIMARY KEY,
	"holding_kind" text NOT NULL,
	"holding_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"summary" varchar(500) NOT NULL,
	"reason" varchar(500),
	"by_user_id" varchar(24),
	"by_name" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "membership_events_holding_kind_check" CHECK ("holding_kind" in ('package', 'membership')),
	CONSTRAINT "membership_events_kind_check" CHECK ("kind" in ('bought', 'used', 'given_back', 'extended', 'paused', 'resumed', 'cancelled', 'expired', 'reminded'))
);
--> statement-breakpoint
CREATE TABLE "membership_plans" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"description" varchar(500),
	"product_id" varchar(24),
	"length_months" integer NOT NULL,
	"remind_days_before" integer,
	"benefit_kind" text DEFAULT 'none' NOT NULL,
	"price_list_id" varchar(24),
	"discount_percent" numeric(9,4),
	"discount_scope" text,
	"discount_category_ids" jsonb DEFAULT '[]' NOT NULL,
	"points_multiplier" numeric(9,4) DEFAULT '1' NOT NULL,
	"included_items" jsonb DEFAULT '[]' NOT NULL,
	"is_on_sale" boolean DEFAULT true NOT NULL,
	"sell_in_portal" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" varchar(24),
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "membership_plans_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "membership_plans_length_check" CHECK ("length_months" between 1 and 120),
	CONSTRAINT "membership_plans_remind_check" CHECK ("remind_days_before" is null or "remind_days_before" between 1 and 365),
	CONSTRAINT "membership_plans_benefit_check" CHECK ("benefit_kind" in ('none', 'price_list', 'discount')),
	CONSTRAINT "membership_plans_benefit_shape_check" CHECK (("benefit_kind" = 'none') or ("benefit_kind" = 'price_list' and "price_list_id" is not null) or ("benefit_kind" = 'discount' and "discount_percent" > 0 and "discount_percent" <= 100 and "discount_scope" is not null)),
	CONSTRAINT "membership_plans_scope_check" CHECK ("discount_scope" is null or "discount_scope" in ('services', 'categories', 'everything')),
	CONSTRAINT "membership_plans_points_check" CHECK ("points_multiplier" >= 1 and "points_multiplier" <= 10),
	CONSTRAINT "membership_plans_version_check" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE TABLE "memberships" (
	"id" varchar(24) PRIMARY KEY,
	"plan_id" varchar(24) NOT NULL,
	"plan_name" varchar(120) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"sale_id" varchar(24) NOT NULL,
	"sale_line_id" varchar(24) NOT NULL,
	"ordinal" integer DEFAULT 1 NOT NULL,
	"sale_number" varchar(40) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"value" numeric(19,4) DEFAULT '0' NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"paused_at" timestamp with time zone,
	"benefits" jsonb NOT NULL,
	"saved_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"points_earned" integer DEFAULT 0 NOT NULL,
	"reminded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memberships_status_check" CHECK ("status" in ('active', 'paused', 'expired', 'cancelled')),
	CONSTRAINT "memberships_dates_check" CHECK ("ends_on" >= "starts_on"),
	CONSTRAINT "memberships_paused_check" CHECK (("status" = 'paused') = ("paused_at" is not null)),
	CONSTRAINT "memberships_value_check" CHECK ("value" >= 0 and "saved_total" >= 0 and "points_earned" >= 0)
);
--> statement-breakpoint
CREATE TABLE "package_plan_items" (
	"id" varchar(24) PRIMARY KEY,
	"package_plan_id" varchar(24) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"uses" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "package_plan_items_uses_check" CHECK ("uses" between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "package_plans" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"description" varchar(500),
	"product_id" varchar(24),
	"valid_months" integer,
	"remind_days_before" integer,
	"is_on_sale" boolean DEFAULT true NOT NULL,
	"sell_in_portal" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" varchar(24),
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "package_plans_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "package_plans_valid_months_check" CHECK ("valid_months" is null or "valid_months" between 1 and 120),
	CONSTRAINT "package_plans_remind_check" CHECK ("remind_days_before" is null or "remind_days_before" between 1 and 365),
	CONSTRAINT "package_plans_version_check" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE TABLE "package_redemptions" (
	"id" varchar(24) PRIMARY KEY,
	"package_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"kind" text DEFAULT 'use' NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"uses" integer NOT NULL,
	"sale_id" varchar(24),
	"sale_line_id" varchar(24),
	"sale_number" varchar(40),
	"appointment_id" varchar(24),
	"reverses_id" varchar(24),
	"value" numeric(19,4) DEFAULT '0' NOT NULL,
	"used_after" integer NOT NULL,
	"left_after" integer NOT NULL,
	"recognised_at" timestamp with time zone,
	"by_user_id" varchar(24),
	"by_name" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "package_redemptions_kind_check" CHECK ("kind" in ('use', 'give_back')),
	CONSTRAINT "package_redemptions_uses_check" CHECK ("uses" > 0 and "used_after" >= 0 and "left_after" >= 0),
	CONSTRAINT "package_redemptions_reverses_check" CHECK (("kind" = 'give_back') = ("reverses_id" is not null)),
	CONSTRAINT "package_redemptions_value_check" CHECK ("value" >= 0)
);
--> statement-breakpoint
CREATE TABLE "gym_committee_members" (
	"id" varchar(24) PRIMARY KEY,
	"committee_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_committee_members_role_check" CHECK ("role" in ('president', 'vice_president', 'secretary', 'joint_secretary', 'treasurer', 'member')),
	CONSTRAINT "gym_committee_members_status_check" CHECK ("status" in ('active', 'removed'))
);
--> statement-breakpoint
CREATE TABLE "gym_committees" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(160) NOT NULL,
	"term_starts_on" date NOT NULL,
	"term_ends_on" date NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"note" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_committees_status_check" CHECK ("status" in ('active', 'ended')),
	CONSTRAINT "gym_committees_term_check" CHECK ("term_ends_on" > "term_starts_on")
);
--> statement-breakpoint
CREATE TABLE "gym_deposits" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"membership_id" varchar(24),
	"purpose" varchar(160) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"method" varchar(40) NOT NULL,
	"refunded_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"forfeited_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'held' NOT NULL,
	"request_key" varchar(200),
	"settled_at" timestamp with time zone,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_deposits_status_check" CHECK ("status" in ('held', 'refunded', 'forfeited', 'settled')),
	CONSTRAINT "gym_deposits_amount_check" CHECK ("amount" > 0 and "refunded_amount" >= 0 and "forfeited_amount" >= 0 and "refunded_amount" + "forfeited_amount" <= "amount")
);
--> statement-breakpoint
CREATE TABLE "gym_diet_plans" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"name" varchar(160) NOT NULL,
	"calories_target" integer,
	"protein_grams" integer,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"meals" jsonb DEFAULT '[]' NOT NULL,
	"note" varchar(1000),
	"by_user_id" varchar(24),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_diet_plans_status_check" CHECK ("status" in ('active', 'ended')),
	CONSTRAINT "gym_diet_plans_dates_check" CHECK ("ends_on" is null or "ends_on" >= "starts_on"),
	CONSTRAINT "gym_diet_plans_numbers_check" CHECK (("calories_target" is null or "calories_target" between 300 and 10000) and ("protein_grams" is null or "protein_grams" between 0 and 1000)),
	CONSTRAINT "gym_diet_plans_meals_check" CHECK (jsonb_typeof("meals") = 'array')
);
--> statement-breakpoint
CREATE TABLE "gym_event_registrations" (
	"id" varchar(24) PRIMARY KEY,
	"event_id" varchar(24) NOT NULL,
	"customer_id" varchar(24),
	"guest_name" varchar(200),
	"guest_phone" varchar(40),
	"ticket_no" varchar(40) NOT NULL,
	"fee" numeric(19,4) DEFAULT '0' NOT NULL,
	"sale_id" varchar(24),
	"status" text DEFAULT 'registered' NOT NULL,
	"attended_at" timestamp with time zone,
	"by_user_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_event_registrations_status_check" CHECK ("status" in ('registered', 'attended', 'no_show', 'cancelled')),
	CONSTRAINT "gym_event_registrations_who_check" CHECK ("customer_id" is not null or "guest_name" is not null),
	CONSTRAINT "gym_event_registrations_attended_check" CHECK (("status" = 'attended') = ("attended_at" is not null)),
	CONSTRAINT "gym_event_registrations_fee_check" CHECK ("fee" >= 0)
);
--> statement-breakpoint
CREATE TABLE "gym_events" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(200) NOT NULL,
	"kind" text DEFAULT 'other' NOT NULL,
	"code" varchar(20) NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"location_id" varchar(24) NOT NULL,
	"venue" varchar(200),
	"capacity" integer NOT NULL,
	"member_fee" numeric(19,4) DEFAULT '0' NOT NULL,
	"guest_fee" numeric(19,4),
	"ticket_product_id" varchar(24),
	"description" varchar(1000),
	"status" text DEFAULT 'open' NOT NULL,
	"registered_count" integer DEFAULT 0 NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_events_kind_check" CHECK ("kind" in ('tournament', 'class', 'social', 'seminar', 'trip', 'other')),
	CONSTRAINT "gym_events_status_check" CHECK ("status" in ('open', 'closed', 'cancelled', 'done')),
	CONSTRAINT "gym_events_capacity_check" CHECK ("capacity" between 1 and 100000 and "registered_count" >= 0 and "registered_count" <= "capacity"),
	CONSTRAINT "gym_events_fee_check" CHECK ("member_fee" >= 0 and ("guest_fee" is null or "guest_fee" >= 0)),
	CONSTRAINT "gym_events_dates_check" CHECK ("ends_at" is null or "ends_at" >= "starts_at")
);
--> statement-breakpoint
CREATE TABLE "gym_group_members" (
	"id" varchar(24) PRIMARY KEY,
	"group_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"relation" text DEFAULT 'other' NOT NULL,
	"added_on" date NOT NULL,
	"removed_on" date,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_group_members_relation_check" CHECK ("relation" in ('holder', 'spouse', 'partner', 'child', 'parent', 'sibling', 'employee', 'other')),
	CONSTRAINT "gym_group_members_status_check" CHECK ("status" in ('active', 'removed')),
	CONSTRAINT "gym_group_members_removed_check" CHECK (("status" = 'removed') = ("removed_on" is not null))
);
--> statement-breakpoint
CREATE TABLE "gym_guest_passes" (
	"id" varchar(24) PRIMARY KEY,
	"host_customer_id" varchar(24) NOT NULL,
	"membership_id" varchar(24),
	"guest_name" varchar(200) NOT NULL,
	"guest_phone" varchar(40),
	"visit_on" date NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"fee" numeric(19,4) DEFAULT '0' NOT NULL,
	"sale_id" varchar(24),
	"status" text NOT NULL,
	"note" varchar(300),
	"by_user_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_guest_passes_status_check" CHECK ("status" in ('free', 'due', 'paid', 'cancelled')),
	CONSTRAINT "gym_guest_passes_fee_check" CHECK ("fee" >= 0 and ("status" <> 'free' or "fee" = 0) and ("status" not in ('due', 'paid') or "fee" > 0) and ("status" <> 'paid' or "sale_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "gym_measurements" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"measured_on" date NOT NULL,
	"weight_kg" numeric(20,6),
	"height_cm" numeric(20,6),
	"bmi" numeric(20,6),
	"body_fat_percent" numeric(9,4),
	"chest_cm" numeric(20,6),
	"waist_cm" numeric(20,6),
	"hip_cm" numeric(20,6),
	"arm_cm" numeric(20,6),
	"thigh_cm" numeric(20,6),
	"photo_urls" jsonb DEFAULT '[]' NOT NULL,
	"note" varchar(500),
	"by_user_id" varchar(24),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_measurements_status_check" CHECK ("status" in ('active', 'removed')),
	CONSTRAINT "gym_measurements_ranges_check" CHECK (("weight_kg" is null or "weight_kg" between 1 and 500) and ("height_cm" is null or "height_cm" between 30 and 300) and ("body_fat_percent" is null or "body_fat_percent" between 1 and 80)),
	CONSTRAINT "gym_measurements_photos_check" CHECK (jsonb_typeof("photo_urls") = 'array')
);
--> statement-breakpoint
CREATE TABLE "gym_meetings" (
	"id" varchar(24) PRIMARY KEY,
	"committee_id" varchar(24) NOT NULL,
	"title" varchar(200) NOT NULL,
	"held_on" date NOT NULL,
	"agenda" varchar(2000),
	"minutes" varchar(8000),
	"status" text DEFAULT 'scheduled' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_meetings_status_check" CHECK ("status" in ('scheduled', 'held', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "gym_member_applications" (
	"id" varchar(24) PRIMARY KEY,
	"applicant_name" varchar(200) NOT NULL,
	"phone" varchar(40),
	"email" varchar(200),
	"customer_id" varchar(24),
	"member_type" text DEFAULT 'regular' NOT NULL,
	"plan_id" varchar(24),
	"proposed_by_customer_id" varchar(24),
	"seconded_by_customer_id" varchar(24),
	"note" varchar(1000),
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" varchar(24),
	"decided_at" timestamp with time zone,
	"decision_note" varchar(500),
	"member_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_member_applications_status_check" CHECK ("status" in ('pending', 'approved', 'rejected', 'withdrawn')),
	CONSTRAINT "gym_member_applications_type_check" CHECK ("member_type" in ('regular', 'student', 'corporate', 'vip', 'trial', 'senior', 'staff', 'honorary', 'other')),
	CONSTRAINT "gym_member_applications_decided_check" CHECK (("status" in ('approved', 'rejected')) = ("decided_at" is not null)),
	CONSTRAINT "gym_member_applications_member_check" CHECK (("status" = 'approved') = ("member_id" is not null)),
	CONSTRAINT "gym_member_applications_sponsors_check" CHECK ("proposed_by_customer_id" is null or "seconded_by_customer_id" is null or "proposed_by_customer_id" <> "seconded_by_customer_id")
);
--> statement-breakpoint
CREATE TABLE "gym_member_groups" (
	"id" varchar(24) PRIMARY KEY,
	"membership_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"payer_customer_id" varchar(24) NOT NULL,
	"max_members" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_member_groups_kind_check" CHECK ("kind" in ('couple', 'family', 'corporate')),
	CONSTRAINT "gym_member_groups_max_check" CHECK ("max_members" between 2 and 500)
);
--> statement-breakpoint
CREATE TABLE "gym_member_papers" (
	"id" varchar(24) PRIMARY KEY,
	"member_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"title" varchar(160) NOT NULL,
	"file_url" varchar(1000),
	"number" varchar(80),
	"expires_on" date,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_member_papers_kind_check" CHECK ("kind" in ('nid', 'passport', 'birth_certificate', 'photo', 'medical', 'form', 'student_id', 'employer_letter', 'other')),
	CONSTRAINT "gym_member_papers_status_check" CHECK ("status" in ('active', 'removed'))
);
--> statement-breakpoint
CREATE TABLE "gym_members" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"member_no" varchar(40) NOT NULL,
	"member_type" text DEFAULT 'regular' NOT NULL,
	"photo_url" varchar(1000),
	"blood_group" text,
	"occupation" varchar(120),
	"birth_date" date,
	"emergency_name" varchar(200),
	"emergency_phone" varchar(40),
	"emergency_relation" varchar(60),
	"nominee_name" varchar(200),
	"nominee_relation" varchar(60),
	"nominee_phone" varchar(40),
	"joined_on" date NOT NULL,
	"medical_note" varchar(500),
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"left_on" date,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_members_type_check" CHECK ("member_type" in ('regular', 'student', 'corporate', 'vip', 'trial', 'senior', 'staff', 'honorary', 'other')),
	CONSTRAINT "gym_members_status_check" CHECK ("status" in ('active', 'suspended', 'left')),
	CONSTRAINT "gym_members_blood_group_check" CHECK ("blood_group" is null or "blood_group" in ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')),
	CONSTRAINT "gym_members_left_check" CHECK (("status" = 'left') = ("left_on" is not null)),
	CONSTRAINT "gym_members_member_no_check" CHECK (btrim("member_no") <> '')
);
--> statement-breakpoint
CREATE TABLE "gym_money_events" (
	"id" varchar(24) PRIMARY KEY,
	"kind" text NOT NULL,
	"deposit_id" varchar(24),
	"plan_change_id" varchar(24),
	"customer_id" varchar(24) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"method" varchar(40),
	"location_id" varchar(24) NOT NULL,
	"register_session_id" varchar(24),
	"note" varchar(500),
	"actor_id" varchar(24),
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_money_events_kind_check" CHECK ("kind" in ('deposit_charge', 'deposit_refund', 'deposit_forfeit', 'change_credit')),
	CONSTRAINT "gym_money_events_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "gym_money_events_source_check" CHECK (("kind" = 'change_credit' and "plan_change_id" is not null) or ("kind" <> 'change_credit' and "deposit_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "gym_plan_changes" (
	"id" varchar(24) PRIMARY KEY,
	"from_membership_id" varchar(24) NOT NULL,
	"to_plan_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"direction" text NOT NULL,
	"days_left" integer NOT NULL,
	"days_total" integer NOT NULL,
	"credit" numeric(19,4) NOT NULL,
	"new_price" numeric(19,4) NOT NULL,
	"balance" numeric(19,4) NOT NULL,
	"store_credit_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"new_membership_id" varchar(24),
	"new_sale_id" varchar(24),
	"status" text DEFAULT 'credited' NOT NULL,
	"reason" varchar(500),
	"by_user_id" varchar(24),
	"by_name" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_plan_changes_direction_check" CHECK ("direction" in ('upgrade', 'downgrade', 'same')),
	CONSTRAINT "gym_plan_changes_status_check" CHECK ("status" in ('credited', 'completed')),
	CONSTRAINT "gym_plan_changes_days_check" CHECK ("days_total" > 0 and "days_left" between 0 and "days_total"),
	CONSTRAINT "gym_plan_changes_money_check" CHECK ("credit" >= 0 and "new_price" >= 0),
	CONSTRAINT "gym_plan_changes_completed_check" CHECK (("status" = 'completed') = ("new_membership_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "gym_plan_terms" (
	"id" varchar(24) PRIMARY KEY,
	"plan_id" varchar(24) NOT NULL,
	"kind" text DEFAULT 'individual' NOT NULL,
	"max_members" smallint DEFAULT 1 NOT NULL,
	"lifetime" boolean DEFAULT false NOT NULL,
	"guest_quota_per_month" smallint DEFAULT 0 NOT NULL,
	"guest_fee" numeric(19,4),
	"guest_product_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_plan_terms_kind_check" CHECK ("kind" in ('individual', 'couple', 'family', 'corporate')),
	CONSTRAINT "gym_plan_terms_members_check" CHECK (("kind" = 'individual' and "max_members" = 1) or ("kind" = 'couple' and "max_members" = 2) or ("kind" in ('family', 'corporate') and "max_members" between 2 and 500)),
	CONSTRAINT "gym_plan_terms_guest_check" CHECK ("guest_quota_per_month" between 0 and 100 and ("guest_fee" is null or "guest_fee" >= 0))
);
--> statement-breakpoint
CREATE TABLE "gym_transfers" (
	"id" varchar(24) PRIMARY KEY,
	"membership_id" varchar(24) NOT NULL,
	"from_customer_id" varchar(24) NOT NULL,
	"to_customer_id" varchar(24) NOT NULL,
	"reason" varchar(500) NOT NULL,
	"fee_sale_id" varchar(24),
	"by_user_id" varchar(24),
	"by_name" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_transfers_parties_check" CHECK ("from_customer_id" <> "to_customer_id")
);
--> statement-breakpoint
CREATE TABLE "gym_vote_ballots" (
	"id" varchar(24) PRIMARY KEY,
	"vote_id" varchar(24) NOT NULL,
	"committee_member_id" varchar(24) NOT NULL,
	"choice" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_vote_ballots_choice_check" CHECK ("choice" in ('yes', 'no', 'abstain'))
);
--> statement-breakpoint
CREATE TABLE "gym_votes" (
	"id" varchar(24) PRIMARY KEY,
	"meeting_id" varchar(24) NOT NULL,
	"motion" varchar(500) NOT NULL,
	"application_id" varchar(24),
	"status" text DEFAULT 'open' NOT NULL,
	"yes_count" integer DEFAULT 0 NOT NULL,
	"no_count" integer DEFAULT 0 NOT NULL,
	"abstain_count" integer DEFAULT 0 NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_votes_status_check" CHECK ("status" in ('open', 'passed', 'failed')),
	CONSTRAINT "gym_votes_closed_check" CHECK (("status" = 'open') = ("closed_at" is null)),
	CONSTRAINT "gym_votes_counts_check" CHECK ("yes_count" >= 0 and "no_count" >= 0 and "abstain_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "gym_workout_exercises" (
	"id" varchar(24) PRIMARY KEY,
	"plan_id" varchar(24) NOT NULL,
	"day_label" varchar(40) NOT NULL,
	"position" smallint DEFAULT 0 NOT NULL,
	"exercise" varchar(160) NOT NULL,
	"sets" smallint NOT NULL,
	"reps" varchar(40) NOT NULL,
	"weight_kg" numeric(20,6),
	"rest_seconds" smallint,
	"note" varchar(300),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_workout_exercises_sets_check" CHECK ("sets" between 1 and 50 and ("rest_seconds" is null or "rest_seconds" between 0 and 3600))
);
--> statement-breakpoint
CREATE TABLE "gym_workout_plans" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"name" varchar(160) NOT NULL,
	"goal" varchar(300),
	"trainer_id" varchar(24),
	"starts_on" date NOT NULL,
	"ends_on" date,
	"note" varchar(1000),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_workout_plans_status_check" CHECK ("status" in ('active', 'ended')),
	CONSTRAINT "gym_workout_plans_dates_check" CHECK ("ends_on" is null or "ends_on" >= "starts_on")
);
--> statement-breakpoint
CREATE TABLE "gym_access_events" (
	"id" varchar(24) PRIMARY KEY,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"facility_id" varchar(24),
	"device_id" varchar(24),
	"source" text NOT NULL,
	"direction" text NOT NULL,
	"decision" text NOT NULL,
	"reason" text NOT NULL,
	"credential_kind" text NOT NULL,
	"credential_text" varchar(80),
	"customer_id" varchar(24),
	"membership_id" varchar(24),
	"guest_pass_id" varchar(24),
	"visit_id" varchar(24),
	"override_reason" varchar(300),
	"by_user_id" varchar(24),
	"device_event_id" varchar(80),
	"request_key" varchar(120),
	"late" boolean DEFAULT false NOT NULL,
	"mismatch" boolean DEFAULT false NOT NULL,
	"note" varchar(300),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_access_events_source_check" CHECK ("source" in ('gate', 'desk', 'override', 'offline')),
	CONSTRAINT "gym_access_events_direction_check" CHECK ("direction" in ('in', 'out')),
	CONSTRAINT "gym_access_events_decision_check" CHECK ("decision" in ('allowed', 'denied')),
	CONSTRAINT "gym_access_events_reason_check" CHECK ("reason" in ('ok', 'override', 'guest', 'repeat', 'exit', 'unknown_credential', 'card_inactive', 'not_member', 'suspended', 'left', 'no_membership', 'expired', 'paused', 'not_started', 'overdue', 'wrong_day', 'outside_hours', 'wrong_branch', 'facility_not_in_plan', 'facility_closed', 'facility_full', 'daily_limit', 'guest_unpaid', 'guest_used', 'guest_wrong_day', 'guest_wrong_branch', 'guest_cancelled')),
	CONSTRAINT "gym_access_events_credential_kind_check" CHECK ("credential_kind" in ('card', 'qr', 'member_no', 'rfid', 'fingerprint', 'guest_pass', 'manual')),
	CONSTRAINT "gym_access_events_override_check" CHECK (("source" = 'override') = ("override_reason" is not null)),
	CONSTRAINT "gym_access_events_device_event_check" CHECK ("device_event_id" is null or "device_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "gym_access_settings" (
	"id" varchar(24) PRIMARY KEY,
	"deny_on_due" boolean DEFAULT true NOT NULL,
	"due_allowance" numeric(19,4) DEFAULT '0' NOT NULL,
	"grace_days" smallint DEFAULT 0 NOT NULL,
	"repeat_scan_seconds" smallint DEFAULT 120 NOT NULL,
	"late_after_minutes" smallint DEFAULT 10 NOT NULL,
	"auto_close_hours" smallint DEFAULT 12 NOT NULL,
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_access_settings_numbers_check" CHECK ("due_allowance" >= 0 and "grace_days" between 0 and 60 and "repeat_scan_seconds" between 0 and 3600 and "late_after_minutes" between 1 and 1440 and "auto_close_hours" between 1 and 48)
);
--> statement-breakpoint
CREATE TABLE "gym_credentials" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"value" varchar(128) NOT NULL,
	"label" varchar(80),
	"status" text DEFAULT 'active' NOT NULL,
	"removed_at" timestamp with time zone,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_credentials_kind_check" CHECK ("kind" in ('rfid', 'fingerprint')),
	CONSTRAINT "gym_credentials_status_check" CHECK ("status" in ('active', 'removed')),
	CONSTRAINT "gym_credentials_value_check" CHECK (btrim("value") <> '')
);
--> statement-breakpoint
CREATE TABLE "gym_facilities" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"kind" text DEFAULT 'other' NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"capacity" smallint,
	"days" jsonb DEFAULT '[1,2,3,4,5,6,7]' NOT NULL,
	"opens_at" smallint DEFAULT 0 NOT NULL,
	"closes_at" smallint DEFAULT 1440 NOT NULL,
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_facilities_kind_check" CHECK ("kind" in ('gym_floor', 'pool', 'sauna', 'steam', 'studio', 'court', 'spa', 'locker_room', 'other')),
	CONSTRAINT "gym_facilities_status_check" CHECK ("status" in ('active', 'closed', 'removed')),
	CONSTRAINT "gym_facilities_hours_check" CHECK ("opens_at" between 0 and 1439 and "closes_at" between 1 and 1440 and "closes_at" > "opens_at"),
	CONSTRAINT "gym_facilities_capacity_check" CHECK ("capacity" is null or "capacity" between 1 and 10000),
	CONSTRAINT "gym_facilities_name_check" CHECK (btrim("name") <> '')
);
--> statement-breakpoint
CREATE TABLE "gym_facility_equipment" (
	"id" varchar(24) PRIMARY KEY,
	"facility_id" varchar(24) NOT NULL,
	"asset_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_facility_equipment_status_check" CHECK ("status" in ('active', 'removed'))
);
--> statement-breakpoint
CREATE TABLE "gym_locker_assignments" (
	"id" varchar(24) PRIMARY KEY,
	"locker_id" varchar(24) NOT NULL,
	"holder" text NOT NULL,
	"customer_id" varchar(24),
	"day_name" varchar(200),
	"starts_at" timestamp with time zone NOT NULL,
	"until_on" date,
	"key_no" varchar(40),
	"code" varchar(40),
	"deposit_id" varchar(24),
	"status" text DEFAULT 'active' NOT NULL,
	"released_at" timestamp with time zone,
	"released_by" varchar(24),
	"release_note" varchar(300),
	"request_key" varchar(120),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_locker_assignments_holder_check" CHECK ("holder" in ('member', 'day')),
	CONSTRAINT "gym_locker_assignments_status_check" CHECK ("status" in ('active', 'released')),
	CONSTRAINT "gym_locker_assignments_who_check" CHECK (("holder" = 'member' and "customer_id" is not null) or ("holder" = 'day' and ("customer_id" is not null or "day_name" is not null))),
	CONSTRAINT "gym_locker_assignments_released_check" CHECK (("status" = 'released') = ("released_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "gym_lockers" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"facility_id" varchar(24),
	"number" varchar(20) NOT NULL,
	"lock" text DEFAULT 'key' NOT NULL,
	"status" text DEFAULT 'available' NOT NULL,
	"note" varchar(300),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_lockers_lock_check" CHECK ("lock" in ('key', 'code', 'card')),
	CONSTRAINT "gym_lockers_status_check" CHECK ("status" in ('available', 'out_of_order', 'removed')),
	CONSTRAINT "gym_lockers_number_check" CHECK (btrim("number") <> '')
);
--> statement-breakpoint
CREATE TABLE "gym_plan_access" (
	"id" varchar(24) PRIMARY KEY,
	"plan_id" varchar(24) NOT NULL,
	"days" jsonb DEFAULT '[1,2,3,4,5,6,7]' NOT NULL,
	"windows" jsonb DEFAULT '[]' NOT NULL,
	"location_ids" jsonb DEFAULT '[]' NOT NULL,
	"all_facilities" boolean DEFAULT true NOT NULL,
	"facility_ids" jsonb DEFAULT '[]' NOT NULL,
	"visits_per_day" smallint,
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_plan_access_visits_check" CHECK ("visits_per_day" is null or "visits_per_day" between 1 and 20),
	CONSTRAINT "gym_plan_access_days_check" CHECK (jsonb_typeof("days") = 'array' and jsonb_array_length("days") between 1 and 7)
);
--> statement-breakpoint
CREATE TABLE "gym_visits" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24),
	"guest_pass_id" varchar(24),
	"visitor_name" varchar(200),
	"membership_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"facility_id" varchar(24),
	"checked_in_at" timestamp with time zone NOT NULL,
	"checked_out_at" timestamp with time zone,
	"in_event_id" varchar(24) NOT NULL,
	"out_event_id" varchar(24),
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_visits_status_check" CHECK ("status" in ('open', 'closed', 'auto_closed')),
	CONSTRAINT "gym_visits_out_check" CHECK (("status" = 'open') = ("checked_out_at" is null) and ("checked_out_at" is null or "checked_out_at" >= "checked_in_at")),
	CONSTRAINT "gym_visits_who_check" CHECK ("customer_id" is not null or "guest_pass_id" is not null or "visitor_name" is not null)
);
--> statement-breakpoint
CREATE TABLE "laundry_batch_chemicals" (
	"id" varchar(24) PRIMARY KEY,
	"batch_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"name" varchar(200) NOT NULL,
	"qty" numeric(20,6) NOT NULL,
	"unit_cost" numeric(21,6),
	"line_cost" numeric(21,6) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_batch_chemicals_qty_check" CHECK ("qty" > 0 and "line_cost" >= 0)
);
--> statement-breakpoint
CREATE TABLE "laundry_batch_garments" (
	"id" varchar(24) PRIMARY KEY,
	"batch_id" varchar(24) NOT NULL,
	"garment_id" varchar(24) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "laundry_batches" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"department" text NOT NULL,
	"machine" varchar(120),
	"machine_id" varchar(24),
	"load_kg" numeric(20,6),
	"program" varchar(120),
	"status" text DEFAULT 'open' NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"chemical_cost" numeric(21,6) DEFAULT '0' NOT NULL,
	"adjustment_id" varchar(24),
	"fail_reason" varchar(500),
	"recovery_batch_id" varchar(24),
	"recovery_of_id" varchar(24),
	"note" varchar(500),
	"created_by" varchar(24),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_batches_status_check" CHECK ("status" in ('open', 'running', 'done', 'failed', 'cancelled')),
	CONSTRAINT "laundry_batches_department_check" CHECK ("department" in ('wash', 'dry_clean', 'dry')),
	CONSTRAINT "laundry_batches_cost_check" CHECK ("chemical_cost" >= 0),
	CONSTRAINT "laundry_batches_started_check" CHECK (("status" in ('open', 'cancelled')) or ("started_at" is not null)),
	CONSTRAINT "laundry_batches_load_check" CHECK ("load_kg" is null or "load_kg" > 0)
);
--> statement-breakpoint
CREATE TABLE "laundry_complaints" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"garment_id" varchar(24) NOT NULL,
	"job_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"description" varchar(1000) NOT NULL,
	"other_garment_id" varchar(24),
	"declared_value" numeric(19,4),
	"status" text DEFAULT 'open' NOT NULL,
	"liability" text,
	"compensation" numeric(19,4) DEFAULT '0' NOT NULL,
	"settlement" text,
	"expense_id" varchar(24),
	"store_credit_id" varchar(24),
	"decision_note" varchar(500),
	"decided_at" timestamp with time zone,
	"decided_by" varchar(24),
	"created_by" varchar(24),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_complaints_kind_check" CHECK ("kind" in ('lost', 'wrong_garment', 'damaged', 'other')),
	CONSTRAINT "laundry_complaints_status_check" CHECK ("status" in ('open', 'settled', 'rejected')),
	CONSTRAINT "laundry_complaints_liability_check" CHECK ("liability" is null or "liability" in ('shop', 'customer', 'shared', 'none')),
	CONSTRAINT "laundry_complaints_settlement_check" CHECK ("settlement" is null or "settlement" in ('payout', 'store_credit', 'none')),
	CONSTRAINT "laundry_complaints_amounts_check" CHECK ("compensation" >= 0 and ("declared_value" is null or "declared_value" >= 0)),
	CONSTRAINT "laundry_complaints_settled_check" CHECK (("status" = 'open') = ("decided_at" is null))
);
--> statement-breakpoint
CREATE TABLE "laundry_customer_addresses" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"label" varchar(60) NOT NULL,
	"address" varchar(500) NOT NULL,
	"area" varchar(120),
	"landmark" varchar(200),
	"phone" varchar(40),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_customer_addresses_status_check" CHECK ("status" in ('active', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "laundry_customer_profiles" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"package_id" varchar(24),
	"starch" text,
	"finish" text,
	"default_service" varchar(80),
	"default_address_id" varchar(24),
	"note" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_customer_profiles_starch_check" CHECK ("starch" is null or "starch" in ('none', 'light', 'medium', 'heavy')),
	CONSTRAINT "laundry_customer_profiles_finish_check" CHECK ("finish" is null or "finish" in ('fold', 'hanger'))
);
--> statement-breakpoint
CREATE TABLE "laundry_deliveries" (
	"id" varchar(24) PRIMARY KEY,
	"job_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"garment_count" integer NOT NULL,
	"receiver_name" varchar(160),
	"signature" jsonb,
	"note" varchar(500),
	"delivered_at" timestamp with time zone NOT NULL,
	"delivered_by" varchar(24),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_deliveries_kind_check" CHECK ("kind" in ('partial', 'final')),
	CONSTRAINT "laundry_deliveries_count_check" CHECK ("garment_count" > 0)
);
--> statement-breakpoint
CREATE TABLE "laundry_errand_attempts" (
	"id" varchar(24) PRIMARY KEY,
	"errand_id" varchar(24) NOT NULL,
	"rider_id" varchar(24),
	"outcome" text NOT NULL,
	"reason" text,
	"note" varchar(500),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_errand_attempts_outcome_check" CHECK ("outcome" in ('done', 'failed')),
	CONSTRAINT "laundry_errand_attempts_reason_check" CHECK (("outcome" = 'done' and "reason" is null) or ("outcome" = 'failed' and "reason" in ('not_home', 'wrong_address', 'refused', 'unreachable', 'not_ready', 'weather', 'other')))
);
--> statement-breakpoint
CREATE TABLE "laundry_errands" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"kind" text NOT NULL,
	"job_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"address_id" varchar(24),
	"address" varchar(700) NOT NULL,
	"phone" varchar(40),
	"window_start" timestamp with time zone NOT NULL,
	"window_end" timestamp with time zone NOT NULL,
	"rider_id" varchar(24),
	"status" text DEFAULT 'requested' NOT NULL,
	"charge" numeric(19,4) DEFAULT '0' NOT NULL,
	"garment_ids" jsonb DEFAULT '[]' NOT NULL,
	"otp_hash" varchar(64),
	"otp_set_at" timestamp with time zone,
	"otp_sent_via" varchar(60),
	"otp_sent_at" timestamp with time zone,
	"otp_resent_at" timestamp with time zone,
	"cash_on_delivery" boolean DEFAULT false NOT NULL,
	"cash_collected" numeric(19,4),
	"proof" text,
	"signature" jsonb,
	"receiver_name" varchar(160),
	"garment_count" integer,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"fail_reason" text,
	"delivery_id" varchar(24),
	"done_at" timestamp with time zone,
	"note" varchar(500),
	"cancel_reason" varchar(300),
	"created_by" varchar(24),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_errands_kind_check" CHECK ("kind" in ('pickup', 'delivery')),
	CONSTRAINT "laundry_errands_status_check" CHECK ("status" in ('requested', 'assigned', 'out', 'done', 'failed', 'cancelled')),
	CONSTRAINT "laundry_errands_proof_check" CHECK ("proof" is null or "proof" in ('otp', 'signature')),
	CONSTRAINT "laundry_errands_fail_reason_check" CHECK ("fail_reason" is null or "fail_reason" in ('not_home', 'wrong_address', 'refused', 'unreachable', 'not_ready', 'weather', 'other')),
	CONSTRAINT "laundry_errands_window_check" CHECK ("window_end" > "window_start"),
	CONSTRAINT "laundry_errands_charge_check" CHECK ("charge" >= 0 and "attempts" >= 0),
	CONSTRAINT "laundry_errands_done_check" CHECK (("status" = 'done') = ("done_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "laundry_garment_marks" (
	"id" varchar(24) PRIMARY KEY,
	"garment_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"stain_type" text,
	"place" varchar(120),
	"note" varchar(500),
	"photo_key" text,
	"photo_name" varchar(200),
	"pin" jsonb,
	"stage" text DEFAULT 'intake' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"added_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_garment_marks_kind_check" CHECK ("kind" in ('stain', 'damage', 'tear', 'missing_button', 'missing_zip', 'colour_bleed', 'shrink_risk', 'other')),
	CONSTRAINT "laundry_garment_marks_stain_check" CHECK (("stain_type" is null) or ("kind" = 'stain' and "stain_type" in ('oil', 'ink', 'wine', 'blood', 'food', 'rust', 'sweat', 'paint', 'makeup', 'mud', 'unknown'))),
	CONSTRAINT "laundry_garment_marks_stage_check" CHECK ("stage" in ('intake', 'process', 'handover')),
	CONSTRAINT "laundry_garment_marks_status_check" CHECK ("status" in ('active', 'void'))
);
--> statement-breakpoint
CREATE TABLE "laundry_garment_stages" (
	"id" varchar(24) PRIMARY KEY,
	"garment_id" varchar(24) NOT NULL,
	"department" text NOT NULL,
	"pass" smallint DEFAULT 0 NOT NULL,
	"in_at" timestamp with time zone NOT NULL,
	"in_by" varchar(24),
	"out_at" timestamp with time zone,
	"out_by" varchar(24),
	"batch_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_garment_stages_department_check" CHECK ("department" in ('sorting', 'spotting', 'wash', 'dry_clean', 'dry', 'iron', 'press', 'fold', 'repair', 'qc', 'packing')),
	CONSTRAINT "laundry_garment_stages_order_check" CHECK ("out_at" is null or "out_at" >= "in_at")
);
--> statement-breakpoint
CREATE TABLE "laundry_garments" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"job_id" varchar(24) NOT NULL,
	"job_line_id" varchar(24),
	"own_line" boolean DEFAULT false NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"kind" varchar(80) NOT NULL,
	"colour" varchar(60),
	"brand" varchar(80),
	"fabric" varchar(60),
	"service" varchar(80) NOT NULL,
	"route_id" varchar(24),
	"stages" jsonb NOT NULL,
	"stage_index" smallint DEFAULT -1 NOT NULL,
	"department" text,
	"status" text DEFAULT 'received' NOT NULL,
	"qc_state" text DEFAULT 'pending' NOT NULL,
	"rewash_count" smallint DEFAULT 0 NOT NULL,
	"bleed_risk" boolean DEFAULT false NOT NULL,
	"weight_kg" numeric(20,6),
	"note" varchar(500),
	"delivery_id" varchar(24),
	"delivered_at" timestamp with time zone,
	"void_reason" varchar(300),
	"created_by" varchar(24),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_garments_status_check" CHECK ("status" in ('received', 'in_process', 'ready', 'delivered', 'lost', 'void')),
	CONSTRAINT "laundry_garments_qc_check" CHECK ("qc_state" in ('pending', 'passed', 'failed')),
	CONSTRAINT "laundry_garments_department_check" CHECK ("department" is null or "department" in ('sorting', 'spotting', 'wash', 'dry_clean', 'dry', 'iron', 'press', 'fold', 'repair', 'qc', 'packing')),
	CONSTRAINT "laundry_garments_stage_check" CHECK ("stage_index" >= -1 and "rewash_count" >= 0),
	CONSTRAINT "laundry_garments_delivered_check" CHECK (("status" = 'delivered') = ("delivered_at" is not null)),
	CONSTRAINT "laundry_garments_line_check" CHECK ("status" = 'void' or "job_line_id" is not null),
	CONSTRAINT "laundry_garments_weight_check" CHECK ("weight_kg" is null or "weight_kg" > 0)
);
--> statement-breakpoint
CREATE TABLE "laundry_job_profiles" (
	"id" varchar(24) PRIMARY KEY,
	"job_id" varchar(24) NOT NULL,
	"package_id" varchar(24),
	"address_id" varchar(24),
	"preferences" jsonb,
	"minimum_order" numeric(19,4) DEFAULT '0' NOT NULL,
	"minimum_line_id" varchar(24),
	"delivery_line_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_job_profiles_minimum_check" CHECK ("minimum_order" >= 0)
);
--> statement-breakpoint
CREATE TABLE "laundry_machines" (
	"id" varchar(24) PRIMARY KEY,
	"asset_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"name" varchar(120) NOT NULL,
	"machine_type" text NOT NULL,
	"capacity_kg" numeric(20,6),
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_machines_type_check" CHECK ("machine_type" in ('wash', 'dry', 'dry_clean', 'press', 'iron')),
	CONSTRAINT "laundry_machines_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "laundry_machines_capacity_check" CHECK ("capacity_kg" is null or "capacity_kg" > 0)
);
--> statement-breakpoint
CREATE TABLE "laundry_packages" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"kind" text NOT NULL,
	"minimum_order" numeric(19,4),
	"rates" jsonb DEFAULT '[]' NOT NULL,
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_packages_kind_check" CHECK ("kind" in ('household', 'hotel', 'corporate')),
	CONSTRAINT "laundry_packages_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "laundry_packages_minimum_check" CHECK ("minimum_order" is null or "minimum_order" >= 0)
);
--> statement-breakpoint
CREATE TABLE "laundry_qc_checks" (
	"id" varchar(24) PRIMARY KEY,
	"garment_id" varchar(24) NOT NULL,
	"inspector_id" varchar(24) NOT NULL,
	"inspector_name" varchar(160),
	"result" text NOT NULL,
	"reasons" jsonb DEFAULT '[]' NOT NULL,
	"note" varchar(500),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_qc_checks_result_check" CHECK ("result" in ('pass', 'fail'))
);
--> statement-breakpoint
CREATE TABLE "laundry_rider_cash" (
	"id" varchar(24) PRIMARY KEY,
	"rider_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"errand_id" varchar(24),
	"sale_id" varchar(24),
	"receipt_id" varchar(24),
	"register_session_id" varchar(24),
	"cash_request_id" varchar(80),
	"note" varchar(300),
	"by" varchar(24),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"request_key" varchar(200),
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_rider_cash_kind_check" CHECK ("kind" in ('collected', 'handed_in')),
	CONSTRAINT "laundry_rider_cash_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "laundry_rider_cash_shape_check" CHECK (("kind" = 'collected' and "errand_id" is not null) or ("kind" = 'handed_in' and "register_session_id" is not null and "cash_request_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "laundry_riders" (
	"id" varchar(24) PRIMARY KEY,
	"staff_id" varchar(24) NOT NULL,
	"location_id" varchar(24),
	"phone" varchar(40),
	"vehicle" varchar(120),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_riders_status_check" CHECK ("status" in ('active', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "laundry_routes" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(80) NOT NULL,
	"stages" jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_routes_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "laundry_routes_stages_check" CHECK (jsonb_typeof("stages") = 'array' and jsonb_array_length("stages") between 1 and 12)
);
--> statement-breakpoint
CREATE TABLE "laundry_run_orders" (
	"id" varchar(24) PRIMARY KEY,
	"rider_id" varchar(24) NOT NULL,
	"day" varchar(10) NOT NULL,
	"errand_ids" jsonb DEFAULT '[]' NOT NULL,
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_run_orders_day_check" CHECK ("day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "laundry_run_orders_ids_check" CHECK (jsonb_typeof("errand_ids") = 'array' and jsonb_array_length("errand_ids") <= 200)
);
--> statement-breakpoint
CREATE TABLE "laundry_settings" (
	"id" varchar(24) PRIMARY KEY,
	"minimum_order" numeric(19,4) DEFAULT '0' NOT NULL,
	"minimum_label" varchar(120) DEFAULT 'Minimum order' NOT NULL,
	"qc_required" boolean DEFAULT true NOT NULL,
	"pickup_charge" numeric(19,4) DEFAULT '0' NOT NULL,
	"delivery_charge" numeric(19,4) DEFAULT '0' NOT NULL,
	"free_delivery_over" numeric(19,4),
	"delivery_label" varchar(120) DEFAULT 'Pickup and delivery' NOT NULL,
	"code_send_at" text DEFAULT 'booking' NOT NULL,
	"rider_cash_limit" numeric(19,4),
	"rider_cash_hours" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "laundry_settings_minimum_check" CHECK ("minimum_order" >= 0),
	CONSTRAINT "laundry_settings_delivery_check" CHECK ("pickup_charge" >= 0 and "delivery_charge" >= 0 and ("free_delivery_over" is null or "free_delivery_over" >= 0)),
	CONSTRAINT "laundry_settings_code_send_at_check" CHECK ("code_send_at" in ('booking', 'out')),
	CONSTRAINT "laundry_settings_rider_cash_check" CHECK (("rider_cash_limit" is null or "rider_cash_limit" >= 0) and ("rider_cash_hours" is null or "rider_cash_hours" between 1 and 720))
);
--> statement-breakpoint
CREATE INDEX "tag_events_tag_idx" ON "tag_events" ("tag_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "tags_code_key" ON "tags" ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "tags_active_subject_key" ON "tags" ("kind","subject_type","subject_id") WHERE "status" = 'active' and "subject_id" is not null;--> statement-breakpoint
CREATE INDEX "tags_subject_idx" ON "tags" ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "tags_kind_status_idx" ON "tags" ("kind","status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "asset_downtimes_asset_idx" ON "asset_downtimes" ("asset_id","starts_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "asset_downtimes_open_idx" ON "asset_downtimes" ("status","starts_at");--> statement-breakpoint
CREATE INDEX "asset_downtimes_ticket_idx" ON "asset_downtimes" ("ticket_id") WHERE "ticket_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_maintenance_costs_reverses_key" ON "asset_maintenance_costs" ("reverses_id") WHERE "reverses_id" is not null;--> statement-breakpoint
CREATE INDEX "asset_maintenance_costs_ticket_idx" ON "asset_maintenance_costs" ("ticket_id","created_at");--> statement-breakpoint
CREATE INDEX "asset_maintenance_costs_unposted_idx" ON "asset_maintenance_costs" ("id") WHERE "posted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_maintenance_tickets_number_key" ON "asset_maintenance_tickets" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_maintenance_tickets_request_key_key" ON "asset_maintenance_tickets" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "asset_maintenance_tickets_asset_idx" ON "asset_maintenance_tickets" ("asset_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "asset_maintenance_tickets_status_idx" ON "asset_maintenance_tickets" ("status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "asset_maintenance_tickets_plan_idx" ON "asset_maintenance_tickets" ("service_plan_id") WHERE "service_plan_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_resource_links_active_key" ON "asset_resource_links" ("asset_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "asset_resource_links_resource_idx" ON "asset_resource_links" ("resource_id","status");--> statement-breakpoint
CREATE INDEX "asset_service_plans_asset_idx" ON "asset_service_plans" ("asset_id","status");--> statement-breakpoint
CREATE INDEX "asset_service_plans_due_idx" ON "asset_service_plans" ("status","next_due_day");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_warranties_active_key" ON "asset_warranties" ("asset_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "asset_warranties_asset_idx" ON "asset_warranties" ("asset_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "customer_packages_sale_line_key" ON "customer_packages" ("sale_line_id","ordinal",coalesce("membership_id", ''));--> statement-breakpoint
CREATE INDEX "customer_packages_customer_idx" ON "customer_packages" ("customer_id","status","ends_on");--> statement-breakpoint
CREATE INDEX "customer_packages_plan_idx" ON "customer_packages" ("package_plan_id","status");--> statement-breakpoint
CREATE INDEX "customer_packages_ending_idx" ON "customer_packages" ("status","ends_on") WHERE "ends_on" is not null;--> statement-breakpoint
CREATE INDEX "membership_events_holding_idx" ON "membership_events" ("holding_kind","holding_id","created_at");--> statement-breakpoint
CREATE INDEX "membership_events_customer_idx" ON "membership_events" ("customer_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "membership_plans_name_key" ON "membership_plans" (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "membership_plans_product_key" ON "membership_plans" ("product_id") WHERE "product_id" is not null;--> statement-breakpoint
CREATE INDEX "membership_plans_sale_idx" ON "membership_plans" ("is_on_sale","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_sale_line_key" ON "memberships" ("sale_line_id","ordinal");--> statement-breakpoint
CREATE INDEX "memberships_customer_idx" ON "memberships" ("customer_id","status","ends_on");--> statement-breakpoint
CREATE INDEX "memberships_plan_idx" ON "memberships" ("plan_id","status");--> statement-breakpoint
CREATE INDEX "memberships_ending_idx" ON "memberships" ("status","ends_on");--> statement-breakpoint
CREATE UNIQUE INDEX "package_plan_items_item_key" ON "package_plan_items" ("package_plan_id","product_id",coalesce("variant_id", ''));--> statement-breakpoint
CREATE INDEX "package_plan_items_product_idx" ON "package_plan_items" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "package_plans_name_key" ON "package_plans" (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "package_plans_product_key" ON "package_plans" ("product_id") WHERE "product_id" is not null;--> statement-breakpoint
CREATE INDEX "package_plans_sale_idx" ON "package_plans" ("is_on_sale","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "package_redemptions_use_line_key" ON "package_redemptions" ("sale_line_id") WHERE "kind" = 'use' and "sale_line_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "package_redemptions_give_back_key" ON "package_redemptions" ("reverses_id") WHERE "kind" = 'give_back';--> statement-breakpoint
CREATE INDEX "package_redemptions_package_idx" ON "package_redemptions" ("package_id","created_at");--> statement-breakpoint
CREATE INDEX "package_redemptions_unposted_idx" ON "package_redemptions" ("created_at") WHERE "recognised_at" is null and "value" > 0;--> statement-breakpoint
CREATE UNIQUE INDEX "gym_committee_members_active_key" ON "gym_committee_members" ("committee_id","customer_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "gym_committees_term_idx" ON "gym_committees" ("status","term_starts_on");--> statement-breakpoint
CREATE INDEX "gym_deposits_customer_idx" ON "gym_deposits" ("customer_id","status");--> statement-breakpoint
CREATE INDEX "gym_deposits_status_idx" ON "gym_deposits" ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_deposits_request_key" ON "gym_deposits" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "gym_diet_plans_customer_idx" ON "gym_diet_plans" ("customer_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_event_registrations_ticket_key" ON "gym_event_registrations" ("event_id","ticket_no");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_event_registrations_member_key" ON "gym_event_registrations" ("event_id","customer_id") WHERE "customer_id" is not null and "status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "gym_event_registrations_event_idx" ON "gym_event_registrations" ("event_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_events_code_key" ON "gym_events" (lower("code"));--> statement-breakpoint
CREATE INDEX "gym_events_starts_idx" ON "gym_events" ("status","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_group_members_active_key" ON "gym_group_members" ("group_id","customer_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "gym_group_members_customer_idx" ON "gym_group_members" ("customer_id","status");--> statement-breakpoint
CREATE INDEX "gym_guest_passes_host_idx" ON "gym_guest_passes" ("host_customer_id","visit_on");--> statement-breakpoint
CREATE INDEX "gym_guest_passes_day_idx" ON "gym_guest_passes" ("visit_on");--> statement-breakpoint
CREATE INDEX "gym_measurements_customer_idx" ON "gym_measurements" ("customer_id","measured_on");--> statement-breakpoint
CREATE INDEX "gym_meetings_committee_idx" ON "gym_meetings" ("committee_id","held_on");--> statement-breakpoint
CREATE INDEX "gym_member_applications_status_idx" ON "gym_member_applications" ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_member_groups_membership_id_key" ON "gym_member_groups" ("membership_id");--> statement-breakpoint
CREATE INDEX "gym_member_groups_payer_idx" ON "gym_member_groups" ("payer_customer_id");--> statement-breakpoint
CREATE INDEX "gym_member_papers_member_idx" ON "gym_member_papers" ("member_id","status");--> statement-breakpoint
CREATE INDEX "gym_member_papers_expiry_idx" ON "gym_member_papers" ("expires_on") WHERE "status" = 'active' and "expires_on" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "gym_members_customer_id_key" ON "gym_members" ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_members_member_no_key" ON "gym_members" (lower("member_no"));--> statement-breakpoint
CREATE INDEX "gym_members_status_idx" ON "gym_members" ("status","member_type");--> statement-breakpoint
CREATE INDEX "gym_money_events_deposit_idx" ON "gym_money_events" ("deposit_id","created_at");--> statement-breakpoint
CREATE INDEX "gym_money_events_unposted_idx" ON "gym_money_events" ("created_at") WHERE "posted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "gym_plan_changes_from_key" ON "gym_plan_changes" ("from_membership_id");--> statement-breakpoint
CREATE INDEX "gym_plan_changes_customer_idx" ON "gym_plan_changes" ("customer_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_plan_terms_plan_id_key" ON "gym_plan_terms" ("plan_id");--> statement-breakpoint
CREATE INDEX "gym_transfers_membership_idx" ON "gym_transfers" ("membership_id","created_at");--> statement-breakpoint
CREATE INDEX "gym_transfers_customer_idx" ON "gym_transfers" ("to_customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_vote_ballots_member_key" ON "gym_vote_ballots" ("vote_id","committee_member_id");--> statement-breakpoint
CREATE INDEX "gym_votes_meeting_idx" ON "gym_votes" ("meeting_id");--> statement-breakpoint
CREATE INDEX "gym_workout_exercises_plan_idx" ON "gym_workout_exercises" ("plan_id","day_label","position");--> statement-breakpoint
CREATE INDEX "gym_workout_plans_customer_idx" ON "gym_workout_plans" ("customer_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_access_events_device_event_key" ON "gym_access_events" ("device_id","device_event_id") WHERE "device_event_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "gym_access_events_request_key" ON "gym_access_events" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "gym_access_events_occurred_idx" ON "gym_access_events" ("occurred_at");--> statement-breakpoint
CREATE INDEX "gym_access_events_customer_idx" ON "gym_access_events" ("customer_id","occurred_at");--> statement-breakpoint
CREATE INDEX "gym_access_events_location_idx" ON "gym_access_events" ("location_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_access_settings_singleton_key" ON "gym_access_settings" ((true));--> statement-breakpoint
CREATE UNIQUE INDEX "gym_credentials_value_key" ON "gym_credentials" ("kind","value") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "gym_credentials_customer_idx" ON "gym_credentials" ("customer_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_facilities_name_key" ON "gym_facilities" ("location_id",lower("name")) WHERE "status" <> 'removed';--> statement-breakpoint
CREATE INDEX "gym_facilities_location_idx" ON "gym_facilities" ("location_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_facility_equipment_asset_key" ON "gym_facility_equipment" ("asset_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "gym_facility_equipment_facility_idx" ON "gym_facility_equipment" ("facility_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_locker_assignments_active_key" ON "gym_locker_assignments" ("locker_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "gym_locker_assignments_request_key" ON "gym_locker_assignments" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "gym_locker_assignments_customer_idx" ON "gym_locker_assignments" ("customer_id","status");--> statement-breakpoint
CREATE INDEX "gym_locker_assignments_locker_idx" ON "gym_locker_assignments" ("locker_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_lockers_number_key" ON "gym_lockers" ("location_id",lower("number")) WHERE "status" <> 'removed';--> statement-breakpoint
CREATE INDEX "gym_lockers_location_idx" ON "gym_lockers" ("location_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_plan_access_plan_id_key" ON "gym_plan_access" ("plan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gym_visits_open_key" ON "gym_visits" ("customer_id","location_id",coalesce("facility_id", '')) WHERE "status" = 'open' and "customer_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "gym_visits_guest_pass_key" ON "gym_visits" ("guest_pass_id") WHERE "guest_pass_id" is not null and "facility_id" is null;--> statement-breakpoint
CREATE INDEX "gym_visits_in_idx" ON "gym_visits" ("location_id","checked_in_at");--> statement-breakpoint
CREATE INDEX "gym_visits_customer_idx" ON "gym_visits" ("customer_id","checked_in_at");--> statement-breakpoint
CREATE INDEX "gym_visits_open_idx" ON "gym_visits" ("status","checked_in_at");--> statement-breakpoint
CREATE INDEX "laundry_batch_chemicals_batch_idx" ON "laundry_batch_chemicals" ("batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_batch_garments_key" ON "laundry_batch_garments" ("batch_id","garment_id");--> statement-breakpoint
CREATE INDEX "laundry_batch_garments_garment_idx" ON "laundry_batch_garments" ("garment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_batches_number_key" ON "laundry_batches" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_batches_request_key" ON "laundry_batches" ("created_by","request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_batches_recovery_of_key" ON "laundry_batches" ("recovery_of_id") WHERE "recovery_of_id" is not null;--> statement-breakpoint
CREATE INDEX "laundry_batches_location_idx" ON "laundry_batches" ("location_id","status","created_at");--> statement-breakpoint
CREATE INDEX "laundry_batches_machine_idx" ON "laundry_batches" ("machine_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_complaints_number_key" ON "laundry_complaints" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_complaints_request_key" ON "laundry_complaints" ("created_by","request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "laundry_complaints_garment_idx" ON "laundry_complaints" ("garment_id");--> statement-breakpoint
CREATE INDEX "laundry_complaints_status_idx" ON "laundry_complaints" ("location_id","status","created_at");--> statement-breakpoint
CREATE INDEX "laundry_customer_addresses_customer_idx" ON "laundry_customer_addresses" ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_customer_profiles_customer_key" ON "laundry_customer_profiles" ("customer_id");--> statement-breakpoint
CREATE INDEX "laundry_deliveries_job_idx" ON "laundry_deliveries" ("job_id","delivered_at");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_deliveries_request_key" ON "laundry_deliveries" ("job_id","request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "laundry_errand_attempts_errand_idx" ON "laundry_errand_attempts" ("errand_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_errands_number_key" ON "laundry_errands" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_errands_request_key" ON "laundry_errands" ("created_by","request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "laundry_errands_job_idx" ON "laundry_errands" ("job_id");--> statement-breakpoint
CREATE INDEX "laundry_errands_rider_idx" ON "laundry_errands" ("rider_id","window_start");--> statement-breakpoint
CREATE INDEX "laundry_errands_location_idx" ON "laundry_errands" ("location_id","status","window_start");--> statement-breakpoint
CREATE INDEX "laundry_garment_marks_garment_idx" ON "laundry_garment_marks" ("garment_id");--> statement-breakpoint
CREATE INDEX "laundry_garment_stages_garment_idx" ON "laundry_garment_stages" ("garment_id","in_at");--> statement-breakpoint
CREATE INDEX "laundry_garment_stages_department_idx" ON "laundry_garment_stages" ("department","in_at");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_garment_stages_open_key" ON "laundry_garment_stages" ("garment_id") WHERE "out_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_garments_number_key" ON "laundry_garments" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_garments_request_key" ON "laundry_garments" ("job_id","request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "laundry_garments_job_idx" ON "laundry_garments" ("job_id");--> statement-breakpoint
CREATE INDEX "laundry_garments_line_idx" ON "laundry_garments" ("job_line_id");--> statement-breakpoint
CREATE INDEX "laundry_garments_customer_idx" ON "laundry_garments" ("customer_id");--> statement-breakpoint
CREATE INDEX "laundry_garments_queue_idx" ON "laundry_garments" ("location_id","department","updated_at") WHERE "status" = 'in_process';--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_job_profiles_job_key" ON "laundry_job_profiles" ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_machines_asset_key" ON "laundry_machines" ("asset_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "laundry_machines_location_idx" ON "laundry_machines" ("location_id","machine_type");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_packages_name_key" ON "laundry_packages" (lower("name")) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "laundry_qc_checks_garment_idx" ON "laundry_qc_checks" ("garment_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_rider_cash_errand_key" ON "laundry_rider_cash" ("errand_id") WHERE "kind" = 'collected';--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_rider_cash_request_key" ON "laundry_rider_cash" ("by","request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "laundry_rider_cash_rider_idx" ON "laundry_rider_cash" ("rider_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_riders_staff_key" ON "laundry_riders" ("staff_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_routes_name_key" ON "laundry_routes" (lower("name")) WHERE "status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_run_orders_rider_day_key" ON "laundry_run_orders" ("rider_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "laundry_settings_singleton_key" ON "laundry_settings" ((true));--> statement-breakpoint
ALTER TABLE "tag_events" ADD CONSTRAINT "tag_events_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "tags"("id");--> statement-breakpoint
ALTER TABLE "tag_events" ADD CONSTRAINT "tag_events_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_replaces_id_fkey" FOREIGN KEY ("replaces_id") REFERENCES "tags"("id");--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_replaced_by_id_fkey" FOREIGN KEY ("replaced_by_id") REFERENCES "tags"("id");--> statement-breakpoint
ALTER TABLE "asset_downtimes" ADD CONSTRAINT "asset_downtimes_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "fixed_assets"("id");--> statement-breakpoint
ALTER TABLE "asset_downtimes" ADD CONSTRAINT "asset_downtimes_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "asset_maintenance_tickets"("id");--> statement-breakpoint
ALTER TABLE "asset_downtimes" ADD CONSTRAINT "asset_downtimes_resource_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "resources"("id");--> statement-breakpoint
ALTER TABLE "asset_maintenance_costs" ADD CONSTRAINT "asset_maintenance_costs_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "asset_maintenance_tickets"("id");--> statement-breakpoint
ALTER TABLE "asset_maintenance_costs" ADD CONSTRAINT "asset_maintenance_costs_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "fixed_assets"("id");--> statement-breakpoint
ALTER TABLE "asset_maintenance_costs" ADD CONSTRAINT "asset_maintenance_costs_reverses_id_fkey" FOREIGN KEY ("reverses_id") REFERENCES "asset_maintenance_costs"("id");--> statement-breakpoint
ALTER TABLE "asset_maintenance_tickets" ADD CONSTRAINT "asset_maintenance_tickets_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "fixed_assets"("id");--> statement-breakpoint
ALTER TABLE "asset_maintenance_tickets" ADD CONSTRAINT "asset_maintenance_tickets_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "asset_maintenance_tickets" ADD CONSTRAINT "asset_maintenance_tickets_service_plan_id_fkey" FOREIGN KEY ("service_plan_id") REFERENCES "asset_service_plans"("id");--> statement-breakpoint
ALTER TABLE "asset_resource_links" ADD CONSTRAINT "asset_resource_links_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "fixed_assets"("id");--> statement-breakpoint
ALTER TABLE "asset_resource_links" ADD CONSTRAINT "asset_resource_links_resource_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "resources"("id");--> statement-breakpoint
ALTER TABLE "asset_service_plans" ADD CONSTRAINT "asset_service_plans_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "fixed_assets"("id");--> statement-breakpoint
ALTER TABLE "asset_warranties" ADD CONSTRAINT "asset_warranties_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "fixed_assets"("id");--> statement-breakpoint
ALTER TABLE "customer_packages" ADD CONSTRAINT "customer_packages_plan_id_fkey" FOREIGN KEY ("package_plan_id") REFERENCES "package_plans"("id");--> statement-breakpoint
ALTER TABLE "customer_packages" ADD CONSTRAINT "customer_packages_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "memberships"("id");--> statement-breakpoint
ALTER TABLE "customer_packages" ADD CONSTRAINT "customer_packages_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_packages" ADD CONSTRAINT "customer_packages_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "membership_events" ADD CONSTRAINT "membership_events_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "price_lists"("id");--> statement-breakpoint
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "membership_plans"("id");--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "package_plan_items" ADD CONSTRAINT "package_plan_items_plan_id_fkey" FOREIGN KEY ("package_plan_id") REFERENCES "package_plans"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "package_plan_items" ADD CONSTRAINT "package_plan_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "package_plans" ADD CONSTRAINT "package_plans_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "package_plans" ADD CONSTRAINT "package_plans_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "package_plans" ADD CONSTRAINT "package_plans_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "package_redemptions" ADD CONSTRAINT "package_redemptions_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "customer_packages"("id");--> statement-breakpoint
ALTER TABLE "package_redemptions" ADD CONSTRAINT "package_redemptions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "package_redemptions" ADD CONSTRAINT "package_redemptions_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "gym_committee_members" ADD CONSTRAINT "gym_committee_members_committee_id_fkey" FOREIGN KEY ("committee_id") REFERENCES "gym_committees"("id");--> statement-breakpoint
ALTER TABLE "gym_committee_members" ADD CONSTRAINT "gym_committee_members_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_deposits" ADD CONSTRAINT "gym_deposits_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_deposits" ADD CONSTRAINT "gym_deposits_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "memberships"("id");--> statement-breakpoint
ALTER TABLE "gym_diet_plans" ADD CONSTRAINT "gym_diet_plans_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_event_registrations" ADD CONSTRAINT "gym_event_registrations_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "gym_events"("id");--> statement-breakpoint
ALTER TABLE "gym_event_registrations" ADD CONSTRAINT "gym_event_registrations_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_events" ADD CONSTRAINT "gym_events_ticket_product_id_fkey" FOREIGN KEY ("ticket_product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "gym_group_members" ADD CONSTRAINT "gym_group_members_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "gym_member_groups"("id");--> statement-breakpoint
ALTER TABLE "gym_group_members" ADD CONSTRAINT "gym_group_members_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_guest_passes" ADD CONSTRAINT "gym_guest_passes_host_customer_id_fkey" FOREIGN KEY ("host_customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_measurements" ADD CONSTRAINT "gym_measurements_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_meetings" ADD CONSTRAINT "gym_meetings_committee_id_fkey" FOREIGN KEY ("committee_id") REFERENCES "gym_committees"("id");--> statement-breakpoint
ALTER TABLE "gym_member_applications" ADD CONSTRAINT "gym_member_applications_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_member_applications" ADD CONSTRAINT "gym_member_applications_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "membership_plans"("id");--> statement-breakpoint
ALTER TABLE "gym_member_applications" ADD CONSTRAINT "gym_member_applications_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "gym_members"("id");--> statement-breakpoint
ALTER TABLE "gym_member_groups" ADD CONSTRAINT "gym_member_groups_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "memberships"("id");--> statement-breakpoint
ALTER TABLE "gym_member_groups" ADD CONSTRAINT "gym_member_groups_payer_customer_id_fkey" FOREIGN KEY ("payer_customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_member_papers" ADD CONSTRAINT "gym_member_papers_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "gym_members"("id");--> statement-breakpoint
ALTER TABLE "gym_members" ADD CONSTRAINT "gym_members_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_money_events" ADD CONSTRAINT "gym_money_events_deposit_id_fkey" FOREIGN KEY ("deposit_id") REFERENCES "gym_deposits"("id");--> statement-breakpoint
ALTER TABLE "gym_money_events" ADD CONSTRAINT "gym_money_events_plan_change_id_fkey" FOREIGN KEY ("plan_change_id") REFERENCES "gym_plan_changes"("id");--> statement-breakpoint
ALTER TABLE "gym_plan_changes" ADD CONSTRAINT "gym_plan_changes_from_membership_id_fkey" FOREIGN KEY ("from_membership_id") REFERENCES "memberships"("id");--> statement-breakpoint
ALTER TABLE "gym_plan_changes" ADD CONSTRAINT "gym_plan_changes_to_plan_id_fkey" FOREIGN KEY ("to_plan_id") REFERENCES "membership_plans"("id");--> statement-breakpoint
ALTER TABLE "gym_plan_changes" ADD CONSTRAINT "gym_plan_changes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_plan_terms" ADD CONSTRAINT "gym_plan_terms_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "membership_plans"("id");--> statement-breakpoint
ALTER TABLE "gym_plan_terms" ADD CONSTRAINT "gym_plan_terms_guest_product_id_fkey" FOREIGN KEY ("guest_product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "gym_transfers" ADD CONSTRAINT "gym_transfers_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "memberships"("id");--> statement-breakpoint
ALTER TABLE "gym_transfers" ADD CONSTRAINT "gym_transfers_from_customer_id_fkey" FOREIGN KEY ("from_customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_transfers" ADD CONSTRAINT "gym_transfers_to_customer_id_fkey" FOREIGN KEY ("to_customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_vote_ballots" ADD CONSTRAINT "gym_vote_ballots_vote_id_fkey" FOREIGN KEY ("vote_id") REFERENCES "gym_votes"("id");--> statement-breakpoint
ALTER TABLE "gym_vote_ballots" ADD CONSTRAINT "gym_vote_ballots_committee_member_id_fkey" FOREIGN KEY ("committee_member_id") REFERENCES "gym_committee_members"("id");--> statement-breakpoint
ALTER TABLE "gym_votes" ADD CONSTRAINT "gym_votes_meeting_id_fkey" FOREIGN KEY ("meeting_id") REFERENCES "gym_meetings"("id");--> statement-breakpoint
ALTER TABLE "gym_workout_exercises" ADD CONSTRAINT "gym_workout_exercises_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "gym_workout_plans"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "gym_workout_plans" ADD CONSTRAINT "gym_workout_plans_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_workout_plans" ADD CONSTRAINT "gym_workout_plans_trainer_id_fkey" FOREIGN KEY ("trainer_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "gym_access_events" ADD CONSTRAINT "gym_access_events_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "gym_access_events" ADD CONSTRAINT "gym_access_events_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_credentials" ADD CONSTRAINT "gym_credentials_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_facilities" ADD CONSTRAINT "gym_facilities_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "gym_facility_equipment" ADD CONSTRAINT "gym_facility_equipment_facility_id_fkey" FOREIGN KEY ("facility_id") REFERENCES "gym_facilities"("id");--> statement-breakpoint
ALTER TABLE "gym_facility_equipment" ADD CONSTRAINT "gym_facility_equipment_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "fixed_assets"("id");--> statement-breakpoint
ALTER TABLE "gym_locker_assignments" ADD CONSTRAINT "gym_locker_assignments_locker_id_fkey" FOREIGN KEY ("locker_id") REFERENCES "gym_lockers"("id");--> statement-breakpoint
ALTER TABLE "gym_locker_assignments" ADD CONSTRAINT "gym_locker_assignments_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_locker_assignments" ADD CONSTRAINT "gym_locker_assignments_deposit_id_fkey" FOREIGN KEY ("deposit_id") REFERENCES "gym_deposits"("id");--> statement-breakpoint
ALTER TABLE "gym_lockers" ADD CONSTRAINT "gym_lockers_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "gym_lockers" ADD CONSTRAINT "gym_lockers_facility_id_fkey" FOREIGN KEY ("facility_id") REFERENCES "gym_facilities"("id");--> statement-breakpoint
ALTER TABLE "gym_plan_access" ADD CONSTRAINT "gym_plan_access_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "membership_plans"("id");--> statement-breakpoint
ALTER TABLE "gym_visits" ADD CONSTRAINT "gym_visits_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gym_visits" ADD CONSTRAINT "gym_visits_guest_pass_id_fkey" FOREIGN KEY ("guest_pass_id") REFERENCES "gym_guest_passes"("id");--> statement-breakpoint
ALTER TABLE "gym_visits" ADD CONSTRAINT "gym_visits_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "memberships"("id");--> statement-breakpoint
ALTER TABLE "gym_visits" ADD CONSTRAINT "gym_visits_facility_id_fkey" FOREIGN KEY ("facility_id") REFERENCES "gym_facilities"("id");--> statement-breakpoint
ALTER TABLE "laundry_batch_chemicals" ADD CONSTRAINT "laundry_batch_chemicals_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "laundry_batches"("id");--> statement-breakpoint
ALTER TABLE "laundry_batch_chemicals" ADD CONSTRAINT "laundry_batch_chemicals_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "laundry_batch_garments" ADD CONSTRAINT "laundry_batch_garments_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "laundry_batches"("id");--> statement-breakpoint
ALTER TABLE "laundry_batch_garments" ADD CONSTRAINT "laundry_batch_garments_garment_id_fkey" FOREIGN KEY ("garment_id") REFERENCES "laundry_garments"("id");--> statement-breakpoint
ALTER TABLE "laundry_batches" ADD CONSTRAINT "laundry_batches_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "laundry_batches" ADD CONSTRAINT "laundry_batches_machine_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "laundry_machines"("id");--> statement-breakpoint
ALTER TABLE "laundry_complaints" ADD CONSTRAINT "laundry_complaints_garment_id_fkey" FOREIGN KEY ("garment_id") REFERENCES "laundry_garments"("id");--> statement-breakpoint
ALTER TABLE "laundry_complaints" ADD CONSTRAINT "laundry_complaints_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "service_jobs"("id");--> statement-breakpoint
ALTER TABLE "laundry_complaints" ADD CONSTRAINT "laundry_complaints_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "laundry_customer_addresses" ADD CONSTRAINT "laundry_customer_addresses_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "laundry_customer_profiles" ADD CONSTRAINT "laundry_customer_profiles_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "laundry_customer_profiles" ADD CONSTRAINT "laundry_customer_profiles_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "laundry_packages"("id");--> statement-breakpoint
ALTER TABLE "laundry_customer_profiles" ADD CONSTRAINT "laundry_customer_profiles_address_id_fkey" FOREIGN KEY ("default_address_id") REFERENCES "laundry_customer_addresses"("id");--> statement-breakpoint
ALTER TABLE "laundry_deliveries" ADD CONSTRAINT "laundry_deliveries_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "service_jobs"("id");--> statement-breakpoint
ALTER TABLE "laundry_errand_attempts" ADD CONSTRAINT "laundry_errand_attempts_errand_id_fkey" FOREIGN KEY ("errand_id") REFERENCES "laundry_errands"("id");--> statement-breakpoint
ALTER TABLE "laundry_errands" ADD CONSTRAINT "laundry_errands_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "service_jobs"("id");--> statement-breakpoint
ALTER TABLE "laundry_errands" ADD CONSTRAINT "laundry_errands_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "laundry_errands" ADD CONSTRAINT "laundry_errands_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "laundry_errands" ADD CONSTRAINT "laundry_errands_address_id_fkey" FOREIGN KEY ("address_id") REFERENCES "laundry_customer_addresses"("id");--> statement-breakpoint
ALTER TABLE "laundry_errands" ADD CONSTRAINT "laundry_errands_rider_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "laundry_riders"("id");--> statement-breakpoint
ALTER TABLE "laundry_garment_marks" ADD CONSTRAINT "laundry_garment_marks_garment_id_fkey" FOREIGN KEY ("garment_id") REFERENCES "laundry_garments"("id");--> statement-breakpoint
ALTER TABLE "laundry_garment_stages" ADD CONSTRAINT "laundry_garment_stages_garment_id_fkey" FOREIGN KEY ("garment_id") REFERENCES "laundry_garments"("id");--> statement-breakpoint
ALTER TABLE "laundry_garments" ADD CONSTRAINT "laundry_garments_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "service_jobs"("id");--> statement-breakpoint
ALTER TABLE "laundry_garments" ADD CONSTRAINT "laundry_garments_job_line_id_fkey" FOREIGN KEY ("job_line_id") REFERENCES "job_lines"("id");--> statement-breakpoint
ALTER TABLE "laundry_garments" ADD CONSTRAINT "laundry_garments_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "laundry_garments" ADD CONSTRAINT "laundry_garments_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "laundry_garments" ADD CONSTRAINT "laundry_garments_route_id_fkey" FOREIGN KEY ("route_id") REFERENCES "laundry_routes"("id");--> statement-breakpoint
ALTER TABLE "laundry_job_profiles" ADD CONSTRAINT "laundry_job_profiles_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "service_jobs"("id");--> statement-breakpoint
ALTER TABLE "laundry_job_profiles" ADD CONSTRAINT "laundry_job_profiles_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "laundry_packages"("id");--> statement-breakpoint
ALTER TABLE "laundry_job_profiles" ADD CONSTRAINT "laundry_job_profiles_address_id_fkey" FOREIGN KEY ("address_id") REFERENCES "laundry_customer_addresses"("id");--> statement-breakpoint
ALTER TABLE "laundry_machines" ADD CONSTRAINT "laundry_machines_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "fixed_assets"("id");--> statement-breakpoint
ALTER TABLE "laundry_machines" ADD CONSTRAINT "laundry_machines_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "laundry_qc_checks" ADD CONSTRAINT "laundry_qc_checks_garment_id_fkey" FOREIGN KEY ("garment_id") REFERENCES "laundry_garments"("id");--> statement-breakpoint
ALTER TABLE "laundry_rider_cash" ADD CONSTRAINT "laundry_rider_cash_rider_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "laundry_riders"("id");--> statement-breakpoint
ALTER TABLE "laundry_rider_cash" ADD CONSTRAINT "laundry_rider_cash_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "laundry_rider_cash" ADD CONSTRAINT "laundry_rider_cash_errand_id_fkey" FOREIGN KEY ("errand_id") REFERENCES "laundry_errands"("id");--> statement-breakpoint
ALTER TABLE "laundry_riders" ADD CONSTRAINT "laundry_riders_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "laundry_riders" ADD CONSTRAINT "laundry_riders_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "laundry_run_orders" ADD CONSTRAINT "laundry_run_orders_rider_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "laundry_riders"("id");--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'quotation', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'hrApproval', 'attendanceWaiver', 'variablePayType', 'variablePayEntry', 'bonusTemplate', 'taxYear', 'taxDeclaration', 'providentFund', 'gratuity', 'payChange', 'letterTemplate', 'employeeLetter', 'appraisalForm', 'appraisalCycle', 'appraisal', 'training', 'employeeTraining', 'jobOpening', 'candidate', 'openShift', 'availability', 'expenseClaim', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon', 'promotion', 'customerTask', 'customerFeedback', 'reportSchedule', 'stockSerial', 'restaurantFloor', 'kitchenStation', 'modifierGroup', 'menuWindow', 'restaurantTab', 'kitchenTicket', 'restaurantBooking', 'restaurantWaitlist', 'restaurantChannels', 'restaurantDelivery', 'appointment', 'priceList', 'salesOrder', 'salesDelivery', 'supplierItem', 'serviceJob', 'serviceJobSettings', 'warrantyClaim', 'installmentPlan', 'installmentApplication', 'installmentContract', 'installmentPayment', 'membershipPlan', 'membershipHolding', 'laundryGarment', 'laundryBatch', 'laundryPackage', 'laundryComplaint', 'laundryRoute', 'laundrySettings', 'laundryMachine', 'laundryRider', 'laundryErrand', 'laundryRiderCash', 'laundryRunOrder', 'gymGate'));--> statement-breakpoint
ALTER TABLE "journal_lines" DROP CONSTRAINT "journal_lines_system_key_check", ADD CONSTRAINT "journal_lines_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'installment_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'installment_deposits', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'income_tax_payable', 'provident_fund_payable', 'gratuity_provision', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'installment_fee_income', 'other_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense', 'member_deposit_liability', 'member_deposits_kept', 'repairs_maintenance'));--> statement-breakpoint
ALTER TABLE "journals" DROP CONSTRAINT "journals_source_kind_check", ADD CONSTRAINT "journals_source_kind_check" CHECK ("source_kind" in ('sale', 'sale_return', 'register_session', 'loyalty', 'gift_card', 'store_credit', 'goods_receipt', 'supplier_bill', 'supplier_payment', 'purchase_return', 'stock_adjustment', 'stock_count', 'opening_stock', 'transfer', 'customer_receipt', 'expense', 'fund_transfer', 'opening_balance', 'opening_due', 'fixed_asset', 'customer_write_off', 'owner_money', 'loan', 'tax_settlement', 'pay_run', 'pay_run_payment', 'payroll_liability_payment', 'employee_advance', 'installment_payment', 'installment_charge', 'manual', 'core_deposit', 'gym_money', 'asset_maintenance', 'laundry_rider_cash'));--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_system_key_check", ADD CONSTRAINT "ledger_accounts_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'installment_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'installment_deposits', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'income_tax_payable', 'provident_fund_payable', 'gratuity_provision', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'installment_fee_income', 'other_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense', 'member_deposit_liability', 'member_deposits_kept', 'repairs_maintenance'));