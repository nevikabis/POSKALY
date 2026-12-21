CREATE TABLE "hotel_guests" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24),
	"full_name" varchar(160) NOT NULL,
	"phone" varchar(40),
	"email" varchar(160),
	"gender" text,
	"date_of_birth" date,
	"nationality" varchar(2),
	"id_kind" text,
	"id_number" varchar(40),
	"id_country" varchar(2),
	"id_expiry" date,
	"photo_url" varchar(500),
	"id_image_url" varchar(500),
	"address" varchar(300),
	"company" varchar(160),
	"vip" boolean DEFAULT false NOT NULL,
	"vip_note" varchar(300),
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_guests_name_check" CHECK (btrim("full_name") <> ''),
	CONSTRAINT "hotel_guests_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "hotel_guests_gender_check" CHECK ("gender" is null or "gender" in ('male', 'female', 'other')),
	CONSTRAINT "hotel_guests_id_kind_check" CHECK ("id_kind" is null or "id_kind" in ('nid', 'passport', 'birth_certificate', 'driving_licence', 'other')),
	CONSTRAINT "hotel_guests_id_pair_check" CHECK (("id_kind" is null) = ("id_number" is null)),
	CONSTRAINT "hotel_guests_countries_check" CHECK (("nationality" is null or "nationality" ~ '^[A-Z]{2}$') and ("id_country" is null or "id_country" ~ '^[A-Z]{2}$'))
);
--> statement-breakpoint
CREATE TABLE "hotel_rate_plans" (
	"id" varchar(24) PRIMARY KEY,
	"room_type_id" varchar(24) NOT NULL,
	"name" varchar(80) NOT NULL,
	"code" varchar(20),
	"kind" text DEFAULT 'standard' NOT NULL,
	"meal_plan" text DEFAULT 'room_only' NOT NULL,
	"customer_id" varchar(24),
	"min_nights" smallint DEFAULT 1 NOT NULL,
	"max_nights" smallint,
	"weekday_price" numeric(19,4) NOT NULL,
	"weekend_price" numeric(19,4),
	"extra_adult_price" numeric(19,4) DEFAULT '0' NOT NULL,
	"extra_child_price" numeric(19,4) DEFAULT '0' NOT NULL,
	"extra_bed_price" numeric(19,4) DEFAULT '0' NOT NULL,
	"valid_from" date,
	"valid_to" date,
	"is_default" boolean DEFAULT false NOT NULL,
	"day_rate" numeric(19,4),
	"note" varchar(300),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_rate_plans_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "hotel_rate_plans_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "hotel_rate_plans_kind_check" CHECK ("kind" in ('standard', 'corporate', 'agent', 'long_stay', 'promo')),
	CONSTRAINT "hotel_rate_plans_meal_plan_check" CHECK ("meal_plan" in ('room_only', 'breakfast', 'half_board', 'full_board')),
	CONSTRAINT "hotel_rate_plans_nights_check" CHECK ("min_nights" between 1 and 365 and ("max_nights" is null or "max_nights" between "min_nights" and 365)),
	CONSTRAINT "hotel_rate_plans_prices_check" CHECK ("weekday_price" >= 0 and ("weekend_price" is null or "weekend_price" >= 0) and "extra_adult_price" >= 0 and "extra_child_price" >= 0 and "extra_bed_price" >= 0),
	CONSTRAINT "hotel_rate_plans_day_rate_check" CHECK ("day_rate" is null or "day_rate" >= 0),
	CONSTRAINT "hotel_rate_plans_valid_check" CHECK ("valid_from" is null or "valid_to" is null or "valid_to" >= "valid_from")
);
--> statement-breakpoint
CREATE TABLE "hotel_rate_prices" (
	"id" varchar(24) PRIMARY KEY,
	"rate_plan_id" varchar(24) NOT NULL,
	"label" varchar(80),
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"price" numeric(19,4) NOT NULL,
	"weekend_price" numeric(19,4),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_rate_prices_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "hotel_rate_prices_days_check" CHECK ("to_date" >= "from_date" and "to_date" - "from_date" <= 366),
	CONSTRAINT "hotel_rate_prices_price_check" CHECK ("price" >= 0 and ("weekend_price" is null or "weekend_price" >= 0))
);
--> statement-breakpoint
CREATE TABLE "hotel_reservation_events" (
	"id" varchar(24) PRIMARY KEY,
	"reservation_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"detail" jsonb DEFAULT '{}' NOT NULL,
	"actor_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_reservation_events_kind_check" CHECK ("kind" in ('created', 'confirmed', 'amended', 'room_added', 'room_cancelled', 'room_assigned', 'guests_changed', 'cancelled', 'no_show', 'hold_expired', 'checked_in', 'room_moved', 'checked_out'))
);
--> statement-breakpoint
CREATE TABLE "hotel_reservation_guests" (
	"id" varchar(24) PRIMARY KEY,
	"reservation_id" varchar(24) NOT NULL,
	"reservation_room_id" varchar(24),
	"guest_id" varchar(24) NOT NULL,
	"kind" text DEFAULT 'adult' NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_reservation_guests_kind_check" CHECK ("kind" in ('adult', 'child')),
	CONSTRAINT "hotel_reservation_guests_status_check" CHECK ("status" in ('active', 'void'))
);
--> statement-breakpoint
CREATE TABLE "hotel_reservation_rooms" (
	"id" varchar(24) PRIMARY KEY,
	"reservation_id" varchar(24) NOT NULL,
	"room_type_id" varchar(24) NOT NULL,
	"rate_plan_id" varchar(24),
	"meal_plan" text DEFAULT 'room_only' NOT NULL,
	"adults" smallint DEFAULT 1 NOT NULL,
	"children" smallint DEFAULT 0 NOT NULL,
	"extra_beds" smallint DEFAULT 0 NOT NULL,
	"room_pinned" boolean DEFAULT false NOT NULL,
	"room_assigned" boolean DEFAULT false NOT NULL,
	"nightly_rate_override" numeric(19,4),
	"guest_id" varchar(24),
	"status" text DEFAULT 'active' NOT NULL,
	"cancelled_at" timestamp with time zone,
	"line_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_reservation_rooms_status_check" CHECK ("status" in ('active', 'cancelled')),
	CONSTRAINT "hotel_reservation_rooms_meal_plan_check" CHECK ("meal_plan" in ('room_only', 'breakfast', 'half_board', 'full_board')),
	CONSTRAINT "hotel_reservation_rooms_people_check" CHECK ("adults" between 1 and 20 and "children" between 0 and 20 and "extra_beds" between 0 and 10),
	CONSTRAINT "hotel_reservation_rooms_amounts_check" CHECK ("line_total" >= 0 and ("nightly_rate_override" is null or "nightly_rate_override" >= 0)),
	CONSTRAINT "hotel_reservation_rooms_cancelled_check" CHECK (("status" = 'cancelled') = ("cancelled_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "hotel_reservations" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(30) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'confirmed' NOT NULL,
	"source" text DEFAULT 'walk_in' NOT NULL,
	"source_ref" varchar(80),
	"booker_customer_id" varchar(24),
	"booker_name" varchar(160) NOT NULL,
	"booker_phone" varchar(40),
	"booker_email" varchar(160),
	"group_name" varchar(120),
	"arrival" date NOT NULL,
	"departure" date NOT NULL,
	"nights" smallint NOT NULL,
	"adults" smallint DEFAULT 0 NOT NULL,
	"children" smallint DEFAULT 0 NOT NULL,
	"room_count" smallint DEFAULT 0 NOT NULL,
	"room_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"hold_until" timestamp with time zone,
	"special_requests" varchar(1000),
	"note" varchar(1000),
	"client_request_id" varchar(64),
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" varchar(24),
	"confirmed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" varchar(24),
	"cancel_reason" varchar(300),
	"no_show_at" timestamp with time zone,
	"no_show_by" varchar(24),
	"checked_in_at" timestamp with time zone,
	"checked_in_by" varchar(24),
	"checked_out_at" timestamp with time zone,
	"checked_out_by" varchar(24),
	"agent_id" varchar(24),
	"stay_kind" text DEFAULT 'overnight' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_reservations_status_check" CHECK ("status" in ('hold', 'confirmed', 'cancelled', 'no_show', 'in_house', 'checked_out')),
	CONSTRAINT "hotel_reservations_stay_kind_check" CHECK ("stay_kind" in ('overnight', 'day_use')),
	CONSTRAINT "hotel_reservations_stay_check" CHECK (("status" in ('in_house', 'checked_out')) = ("checked_in_at" is not null) and ("status" = 'checked_out') = ("checked_out_at" is not null)),
	CONSTRAINT "hotel_reservations_source_check" CHECK ("source" in ('walk_in', 'phone', 'email', 'website', 'corporate', 'agent', 'ota', 'other')),
	CONSTRAINT "hotel_reservations_booker_check" CHECK (btrim("booker_name") <> ''),
	CONSTRAINT "hotel_reservations_days_check" CHECK (("stay_kind" = 'overnight' and "departure" > "arrival" and "nights" = "departure" - "arrival" and "nights" between 1 and 365) or ("stay_kind" = 'day_use' and "departure" = "arrival" and "nights" = 0)),
	CONSTRAINT "hotel_reservations_counts_check" CHECK ("adults" >= 0 and "children" >= 0 and "room_count" >= 0 and "room_total" >= 0),
	CONSTRAINT "hotel_reservations_hold_check" CHECK ("status" <> 'hold' or "hold_until" is not null),
	CONSTRAINT "hotel_reservations_cancelled_check" CHECK (("status" = 'cancelled') = ("cancelled_at" is not null)),
	CONSTRAINT "hotel_reservations_no_show_check" CHECK (("status" = 'no_show') = ("no_show_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "hotel_room_nights" (
	"id" varchar(24) PRIMARY KEY,
	"reservation_id" varchar(24) NOT NULL,
	"reservation_room_id" varchar(24) NOT NULL,
	"room_type_id" varchar(24) NOT NULL,
	"room_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"night" date NOT NULL,
	"rate_plan_id" varchar(24),
	"price_source" text NOT NULL,
	"rate" numeric(19,4) NOT NULL,
	"extra_adults" numeric(19,4) DEFAULT '0' NOT NULL,
	"extra_children" numeric(19,4) DEFAULT '0' NOT NULL,
	"extra_beds" numeric(19,4) DEFAULT '0' NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"released_at" timestamp with time zone,
	"release_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_room_nights_status_check" CHECK ("status" in ('active', 'released')),
	CONSTRAINT "hotel_room_nights_price_source_check" CHECK ("price_source" in ('weekday', 'weekend', 'dated', 'manual')),
	CONSTRAINT "hotel_room_nights_release_reason_check" CHECK ("release_reason" is null or "release_reason" in ('amended', 'cancelled', 'no_show', 'room_cancelled', 'hold_expired', 'moved')),
	CONSTRAINT "hotel_room_nights_released_check" CHECK (("status" = 'released') = ("released_at" is not null and "release_reason" is not null)),
	CONSTRAINT "hotel_room_nights_amount_check" CHECK ("rate" >= 0 and "extra_adults" >= 0 and "extra_children" >= 0 and "extra_beds" >= 0 and "amount" = "rate" + "extra_adults" + "extra_children" + "extra_beds")
);
--> statement-breakpoint
CREATE TABLE "hotel_room_types" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(80) NOT NULL,
	"code" varchar(12),
	"description" varchar(500),
	"base_adults" smallint DEFAULT 2 NOT NULL,
	"base_children" smallint DEFAULT 0 NOT NULL,
	"max_adults" smallint DEFAULT 2 NOT NULL,
	"max_children" smallint DEFAULT 1 NOT NULL,
	"max_extra_beds" smallint DEFAULT 0 NOT NULL,
	"beds" varchar(80),
	"bed_count" smallint DEFAULT 1 NOT NULL,
	"amenities" jsonb DEFAULT '[]' NOT NULL,
	"ac" boolean DEFAULT true NOT NULL,
	"image_urls" jsonb DEFAULT '[]' NOT NULL,
	"size_sqft" integer,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_room_types_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "hotel_room_types_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "hotel_room_types_occupancy_check" CHECK ("max_adults" between 1 and 20 and "base_adults" between 1 and "max_adults" and "max_children" between 0 and 20 and "base_children" between 0 and "max_children" and "max_extra_beds" between 0 and 10 and "bed_count" between 1 and 20),
	CONSTRAINT "hotel_room_types_size_check" CHECK ("size_sqft" is null or "size_sqft" between 1 and 100000)
);
--> statement-breakpoint
CREATE TABLE "hotel_rooms" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"room_type_id" varchar(24) NOT NULL,
	"number" varchar(20) NOT NULL,
	"floor" varchar(20),
	"building" varchar(60),
	"beds" varchar(80),
	"bed_count" smallint,
	"amenities" jsonb DEFAULT '[]' NOT NULL,
	"ac" boolean,
	"image_urls" jsonb DEFAULT '[]' NOT NULL,
	"max_adults" smallint,
	"max_children" smallint,
	"note" varchar(500),
	"occupancy" text DEFAULT 'vacant' NOT NULL,
	"housekeeping" text DEFAULT 'clean' NOT NULL,
	"out_of_order" boolean DEFAULT false NOT NULL,
	"out_of_order_reason" varchar(300),
	"out_of_order_from" date,
	"out_of_order_until" date,
	"status_changed_at" timestamp with time zone,
	"status_changed_by" varchar(24),
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_rooms_number_check" CHECK (btrim("number") <> ''),
	CONSTRAINT "hotel_rooms_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "hotel_rooms_occupancy_check" CHECK ("occupancy" in ('vacant', 'occupied')),
	CONSTRAINT "hotel_rooms_housekeeping_check" CHECK ("housekeeping" in ('clean', 'dirty', 'inspected')),
	CONSTRAINT "hotel_rooms_out_of_order_check" CHECK ("out_of_order" or ("out_of_order_from" is null and "out_of_order_until" is null)),
	CONSTRAINT "hotel_rooms_out_of_order_days_check" CHECK ("out_of_order_from" is null or "out_of_order_until" is null or "out_of_order_until" > "out_of_order_from"),
	CONSTRAINT "hotel_rooms_capacity_check" CHECK (("max_adults" is null or "max_adults" between 1 and 20) and ("max_children" is null or "max_children" between 0 and 20) and ("bed_count" is null or "bed_count" between 1 and 20))
);
--> statement-breakpoint
CREATE TABLE "hotel_settings" (
	"id" varchar(24) PRIMARY KEY,
	"singleton" boolean DEFAULT true NOT NULL,
	"weekend_nights" jsonb DEFAULT '[4, 5]' NOT NULL,
	"check_in_time" varchar(5) DEFAULT '14:00' NOT NULL,
	"check_out_time" varchar(5) DEFAULT '12:00' NOT NULL,
	"child_max_age" smallint DEFAULT 11 NOT NULL,
	"hold_hours" smallint DEFAULT 24 NOT NULL,
	"max_stay_nights" smallint DEFAULT 90 NOT NULL,
	"early_grace_minutes" smallint DEFAULT 60 NOT NULL,
	"early_percent" smallint DEFAULT 50 NOT NULL,
	"early_full_night_before" varchar(5) DEFAULT '06:00' NOT NULL,
	"late_grace_minutes" smallint DEFAULT 60 NOT NULL,
	"late_percent" smallint DEFAULT 50 NOT NULL,
	"late_full_night_after" varchar(5) DEFAULT '18:00' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_settings_values_check" CHECK ("check_in_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and "check_out_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and "child_max_age" between 0 and 17 and "hold_hours" between 1 and 720 and "max_stay_nights" between 1 and 365),
	CONSTRAINT "hotel_settings_policy_check" CHECK ("early_grace_minutes" between 0 and 720 and "late_grace_minutes" between 0 and 720 and "early_percent" between 0 and 100 and "late_percent" between 0 and 100 and "early_full_night_before" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and "late_full_night_after" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);
--> statement-breakpoint
CREATE TABLE "hotel_deposits" (
	"id" varchar(24) PRIMARY KEY,
	"reservation_id" varchar(24) NOT NULL,
	"folio_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"customer_id" varchar(24),
	"amount" numeric(19,4) NOT NULL,
	"method" varchar(40) NOT NULL,
	"reference" varchar(120),
	"applied_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"kept_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"refunded_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'held' NOT NULL,
	"request_key" varchar(200),
	"register_session_id" varchar(24),
	"settled_at" timestamp with time zone,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_deposits_status_check" CHECK ("status" in ('held', 'applied', 'refunded', 'settled')),
	CONSTRAINT "hotel_deposits_amount_check" CHECK ("amount" > 0 and "applied_amount" >= 0 and "kept_amount" >= 0 and "refunded_amount" >= 0 and "applied_amount" + "kept_amount" + "refunded_amount" <= "amount"),
	CONSTRAINT "hotel_deposits_settled_check" CHECK (("status" = 'held') = ("settled_at" is null))
);
--> statement-breakpoint
CREATE TABLE "hotel_folio_lines" (
	"id" varchar(24) PRIMARY KEY,
	"folio_id" varchar(24) NOT NULL,
	"reservation_id" varchar(24),
	"kind" text NOT NULL,
	"entry" text DEFAULT 'charge' NOT NULL,
	"description" varchar(200) NOT NULL,
	"night" date,
	"quantity" numeric(20,6) DEFAULT '1' NOT NULL,
	"unit_price" numeric(19,4) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"of_line_id" varchar(24),
	"room_night_id" varchar(24),
	"source_sale_id" varchar(24),
	"source_sale_number" varchar(40),
	"billed_sale_id" varchar(24),
	"reason" varchar(300),
	"posted_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_folio_lines_kind_check" CHECK ("kind" in ('room_night', 'extra', 'early_check_in', 'late_check_out', 'damage', 'room_charge', 'adjustment')),
	CONSTRAINT "hotel_folio_lines_entry_check" CHECK ("entry" in ('charge', 'reversal', 'transfer_out', 'transfer_in', 'split_out', 'split_in')),
	CONSTRAINT "hotel_folio_lines_description_check" CHECK (btrim("description") <> ''),
	CONSTRAINT "hotel_folio_lines_amount_check" CHECK (("entry" in ('charge', 'transfer_in', 'split_in') and "amount" > 0) or ("entry" in ('reversal', 'transfer_out', 'split_out') and "amount" < 0)),
	CONSTRAINT "hotel_folio_lines_of_check" CHECK (("entry" = 'charge') = ("of_line_id" is null)),
	CONSTRAINT "hotel_folio_lines_night_ref_check" CHECK ("entry" <> 'charge' or "kind" <> 'room_night' or "room_night_id" is not null),
	CONSTRAINT "hotel_folio_lines_sale_ref_check" CHECK ("kind" <> 'room_charge' or "source_sale_id" is not null),
	CONSTRAINT "hotel_folio_lines_quantity_check" CHECK ("quantity" > 0 and "unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "hotel_folios" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(30) NOT NULL,
	"kind" text NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"reservation_id" varchar(24),
	"reservation_room_id" varchar(24),
	"payer_customer_id" varchar(24),
	"payer_name" varchar(160) NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"final_sale_id" varchar(24),
	"final_sale_number" varchar(40),
	"final_total" numeric(19,4),
	"billed_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"closed_by" varchar(24),
	"note" varchar(500),
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_folios_kind_check" CHECK ("kind" in ('guest', 'room', 'group', 'company')),
	CONSTRAINT "hotel_folios_status_check" CHECK ("status" in ('open', 'billed', 'closed')),
	CONSTRAINT "hotel_folios_payer_check" CHECK (btrim("payer_name") <> ''),
	CONSTRAINT "hotel_folios_shape_check" CHECK (("kind" = 'company' and "payer_customer_id" is not null and "reservation_id" is null and "reservation_room_id" is null) or ("kind" in ('guest', 'group') and "reservation_id" is not null and "reservation_room_id" is null) or ("kind" = 'room' and "reservation_id" is not null and "reservation_room_id" is not null)),
	CONSTRAINT "hotel_folios_billed_check" CHECK ("status" = 'open' or "final_sale_id" is not null or "closed_at" is not null),
	CONSTRAINT "hotel_folios_closed_check" CHECK (("status" = 'closed') = ("closed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "hotel_money_events" (
	"id" varchar(24) PRIMARY KEY,
	"kind" text NOT NULL,
	"folio_id" varchar(24),
	"deposit_id" varchar(24),
	"sale_id" varchar(24),
	"amount" numeric(19,4) NOT NULL,
	"method" varchar(40),
	"reference" varchar(120),
	"location_id" varchar(24) NOT NULL,
	"customer_id" varchar(24),
	"to_customer_id" varchar(24),
	"register_session_id" varchar(24),
	"note" varchar(500),
	"actor_id" varchar(24),
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_money_events_kind_check" CHECK ("kind" in ('deposit_charge', 'deposit_refund', 'folio_payment', 'folio_refund', 'room_charge', 'room_charge_void', 'final_bill', 'transfer', 'ota_prepaid')),
	CONSTRAINT "hotel_money_events_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "hotel_money_events_sale_check" CHECK ("kind" not in ('room_charge', 'room_charge_void', 'final_bill') or "sale_id" is not null),
	CONSTRAINT "hotel_money_events_deposit_check" CHECK ("kind" not in ('deposit_charge', 'deposit_refund') or "deposit_id" is not null),
	CONSTRAINT "hotel_money_events_method_check" CHECK ("kind" not in ('deposit_charge', 'deposit_refund', 'folio_payment', 'folio_refund') or "method" is not null)
);
--> statement-breakpoint
CREATE TABLE "hotel_day_use_slots" (
	"id" varchar(24) PRIMARY KEY,
	"reservation_id" varchar(24) NOT NULL,
	"room_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"released_at" timestamp with time zone,
	"folio_line_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_day_use_slots_status_check" CHECK ("status" in ('active', 'released')),
	CONSTRAINT "hotel_day_use_slots_released_check" CHECK (("status" = 'released') = ("released_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "hotel_housekeeping_checks" (
	"id" varchar(24) PRIMARY KEY,
	"task_id" varchar(24) NOT NULL,
	"item_id" varchar(24) NOT NULL,
	"label" varchar(120) NOT NULL,
	"round" smallint DEFAULT 0 NOT NULL,
	"ticked" boolean NOT NULL,
	"note" varchar(300),
	"checked_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_housekeeping_checks_round_check" CHECK ("round" >= 0)
);
--> statement-breakpoint
CREATE TABLE "hotel_night_audits" (
	"id" varchar(24) PRIMARY KEY,
	"audit_night" date NOT NULL,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"stays" integer DEFAULT 0 NOT NULL,
	"nights_posted" integer DEFAULT 0 NOT NULL,
	"no_shows" integer DEFAULT 0 NOT NULL,
	"detail" jsonb DEFAULT '{"noShows":[],"failures":[]}' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"run_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_night_audits_trigger_check" CHECK ("trigger" in ('job', 'desk')),
	CONSTRAINT "hotel_night_audits_status_check" CHECK ("status" in ('running', 'done')),
	CONSTRAINT "hotel_night_audits_done_check" CHECK (("status" = 'done') = ("finished_at" is not null)),
	CONSTRAINT "hotel_night_audits_counts_check" CHECK ("stays" >= 0 and "nights_posted" >= 0 and "no_shows" >= 0)
);
--> statement-breakpoint
CREATE TABLE "hotel_room_checklist_items" (
	"id" varchar(24) PRIMARY KEY,
	"room_type_id" varchar(24) NOT NULL,
	"label" varchar(120) NOT NULL,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_room_checklist_items_label_check" CHECK (btrim("label") <> ''),
	CONSTRAINT "hotel_room_checklist_items_status_check" CHECK ("status" in ('active', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "hotel_housekeeping_events" (
	"id" varchar(24) PRIMARY KEY,
	"task_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"note" varchar(2000),
	"staff_id" varchar(24),
	"by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_housekeeping_events_kind_check" CHECK ("kind" in ('created', 'assigned', 'started', 'done', 'inspected', 'reopened', 'cancelled', 'noted'))
);
--> statement-breakpoint
CREATE TABLE "hotel_housekeeping_tasks" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"room_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"day" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"reservation_id" varchar(24),
	"assigned_to" varchar(24),
	"assigned_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"started_by" varchar(24),
	"done_at" timestamp with time zone,
	"done_by" varchar(24),
	"inspected_at" timestamp with time zone,
	"inspected_by" varchar(24),
	"cancelled_at" timestamp with time zone,
	"cancelled_by" varchar(24),
	"reopen_count" smallint DEFAULT 0 NOT NULL,
	"last_reopen_reason" varchar(300),
	"notes" varchar(2000),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_housekeeping_tasks_kind_check" CHECK ("kind" in ('turnover', 'stay_over', 'touch_up')),
	CONSTRAINT "hotel_housekeeping_tasks_status_check" CHECK ("status" in ('open', 'assigned', 'in_progress', 'done', 'inspected', 'cancelled')),
	CONSTRAINT "hotel_housekeeping_tasks_priority_check" CHECK ("priority" in ('normal', 'rush')),
	CONSTRAINT "hotel_housekeeping_tasks_assigned_check" CHECK ("status" <> 'assigned' or "assigned_to" is not null),
	CONSTRAINT "hotel_housekeeping_tasks_done_check" CHECK ("status" not in ('done', 'inspected') or "done_at" is not null),
	CONSTRAINT "hotel_housekeeping_tasks_inspected_check" CHECK (("status" = 'inspected') = ("inspected_at" is not null)),
	CONSTRAINT "hotel_housekeeping_tasks_cancelled_check" CHECK (("status" = 'cancelled') = ("cancelled_at" is not null)),
	CONSTRAINT "hotel_housekeeping_tasks_reopen_check" CHECK ("reopen_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "hotel_lost_item_events" (
	"id" varchar(24) PRIMARY KEY,
	"item_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"from_spot" varchar(160),
	"to_spot" varchar(160),
	"from_holder_id" varchar(24),
	"to_holder_id" varchar(24),
	"note" varchar(500),
	"by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_lost_item_events_kind_check" CHECK ("kind" in ('found', 'moved', 'returned', 'disposed', 'donated'))
);
--> statement-breakpoint
CREATE TABLE "hotel_lost_items" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"room_id" varchar(24),
	"place" varchar(120),
	"description" varchar(500) NOT NULL,
	"category" text DEFAULT 'other' NOT NULL,
	"found_at" timestamp with time zone NOT NULL,
	"found_day" date NOT NULL,
	"found_by" varchar(24),
	"found_by_name" varchar(160),
	"photo_key" varchar(500),
	"storage_spot" varchar(160),
	"holder_id" varchar(24),
	"keep_until" date NOT NULL,
	"reservation_id" varchar(24),
	"status" text DEFAULT 'stored' NOT NULL,
	"returned_at" timestamp with time zone,
	"returned_to" varchar(160),
	"returned_to_phone" varchar(40),
	"returned_to_guest_id" varchar(24),
	"return_signature" jsonb,
	"closed_at" timestamp with time zone,
	"closed_by" varchar(24),
	"close_note" varchar(500),
	"request_key" varchar(100),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_lost_items_status_check" CHECK ("status" in ('stored', 'returned', 'disposed', 'donated')),
	CONSTRAINT "hotel_lost_items_category_check" CHECK ("category" in ('electronics', 'jewellery', 'documents', 'money', 'clothing', 'bag', 'keys', 'other')),
	CONSTRAINT "hotel_lost_items_where_check" CHECK ("room_id" is not null or btrim(coalesce("place", '')) <> ''),
	CONSTRAINT "hotel_lost_items_description_check" CHECK (btrim("description") <> ''),
	CONSTRAINT "hotel_lost_items_keep_check" CHECK ("keep_until" >= "found_day"),
	CONSTRAINT "hotel_lost_items_returned_check" CHECK (("status" = 'returned') = ("returned_at" is not null and "return_signature" is not null)),
	CONSTRAINT "hotel_lost_items_closed_check" CHECK (("status" = 'stored') = ("closed_at" is null))
);
--> statement-breakpoint
CREATE TABLE "hotel_ops_settings" (
	"id" varchar(24) PRIMARY KEY,
	"singleton" boolean DEFAULT true NOT NULL,
	"lost_keep_days" integer DEFAULT 90 NOT NULL,
	"stay_over_cleaning" boolean DEFAULT true NOT NULL,
	"inspection_required" boolean DEFAULT true NOT NULL,
	"audit_hour" smallint DEFAULT 2 NOT NULL,
	"no_show_rule" text DEFAULT 'at_audit' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_ops_settings_keep_days_check" CHECK ("lost_keep_days" between 1 and 3650),
	CONSTRAINT "hotel_ops_settings_audit_hour_check" CHECK ("audit_hour" between 0 and 23),
	CONSTRAINT "hotel_ops_settings_no_show_rule_check" CHECK ("no_show_rule" in ('at_audit', 'off'))
);
--> statement-breakpoint
CREATE TABLE "hotel_room_assets" (
	"id" varchar(24) PRIMARY KEY,
	"room_id" varchar(24) NOT NULL,
	"asset_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" varchar(24),
	"voided_at" timestamp with time zone,
	"voided_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_room_assets_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "hotel_room_assets_void_check" CHECK (("status" = 'void') = ("voided_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "hotel_room_blocks" (
	"id" varchar(24) PRIMARY KEY,
	"room_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"source" text NOT NULL,
	"downtime_id" varchar(24),
	"ticket_id" varchar(24),
	"asset_id" varchar(24),
	"from_day" date,
	"until_day" date,
	"reason" varchar(300),
	"status" text DEFAULT 'active' NOT NULL,
	"refusal" varchar(300),
	"reservations" jsonb DEFAULT '[]' NOT NULL,
	"created_by" varchar(24),
	"ended_at" timestamp with time zone,
	"ended_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_room_blocks_source_check" CHECK ("source" in ('manual', 'maintenance')),
	CONSTRAINT "hotel_room_blocks_status_check" CHECK ("status" in ('active', 'ended', 'cancelled', 'refused')),
	CONSTRAINT "hotel_room_blocks_days_check" CHECK ("from_day" is null or "until_day" is null or "until_day" > "from_day"),
	CONSTRAINT "hotel_room_blocks_downtime_check" CHECK ("source" <> 'maintenance' or "downtime_id" is not null),
	CONSTRAINT "hotel_room_blocks_refused_check" CHECK ("status" <> 'refused' or "refusal" is not null)
);
--> statement-breakpoint
CREATE TABLE "hotel_agent_commissions" (
	"id" varchar(24) PRIMARY KEY,
	"agent_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"reservation_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"nights" smallint DEFAULT 0 NOT NULL,
	"revenue" numeric(19,4) DEFAULT '0' NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"due_day" date,
	"method" varchar(40),
	"reference" varchar(120),
	"request_key" varchar(200),
	"note" varchar(500),
	"posted_at" timestamp with time zone,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_agent_commissions_kind_check" CHECK ("kind" in ('accrual', 'payment')),
	CONSTRAINT "hotel_agent_commissions_amount_check" CHECK ("amount" > 0 and "revenue" >= 0 and "nights" >= 0),
	CONSTRAINT "hotel_agent_commissions_shape_check" CHECK (("kind" = 'accrual' and "reservation_id" is not null) or ("kind" = 'payment' and "method" is not null))
);
--> statement-breakpoint
CREATE TABLE "hotel_agents" (
	"id" varchar(24) PRIMARY KEY,
	"kind" text DEFAULT 'agent' NOT NULL,
	"name" varchar(160) NOT NULL,
	"customer_id" varchar(24),
	"commission_basis" text DEFAULT 'percent' NOT NULL,
	"commission_percent" numeric(9,4) DEFAULT '0' NOT NULL,
	"commission_per_night" numeric(19,4) DEFAULT '0' NOT NULL,
	"payment_terms_days" smallint DEFAULT 30 NOT NULL,
	"phone" varchar(40),
	"email" varchar(160),
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_agents_kind_check" CHECK ("kind" in ('agent', 'company', 'ota')),
	CONSTRAINT "hotel_agents_basis_check" CHECK ("commission_basis" in ('percent', 'per_night', 'none')),
	CONSTRAINT "hotel_agents_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "hotel_agents_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "hotel_agents_commission_check" CHECK ("commission_percent" between 0 and 100 and "commission_per_night" >= 0 and "payment_terms_days" between 0 and 365)
);
--> statement-breakpoint
CREATE TABLE "hotel_channel_bookings" (
	"id" varchar(24) PRIMARY KEY,
	"channel_id" varchar(24) NOT NULL,
	"external_id" varchar(80) NOT NULL,
	"reservation_id" varchar(24) NOT NULL,
	"last_version" varchar(40) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"channel_arrival" date NOT NULL,
	"channel_departure" date NOT NULL,
	"channel_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"prepaid" boolean DEFAULT false NOT NULL,
	"channel_commission" numeric(19,4) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_channel_bookings_status_check" CHECK ("status" in ('active', 'cancelled')),
	CONSTRAINT "hotel_channel_bookings_amount_check" CHECK ("channel_total" >= 0 and "channel_commission" >= 0 and "channel_departure" > "channel_arrival")
);
--> statement-breakpoint
CREATE TABLE "hotel_channel_mappings" (
	"id" varchar(24) PRIMARY KEY,
	"channel_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"room_type_id" varchar(24) NOT NULL,
	"rate_plan_id" varchar(24),
	"channel_code" varchar(80) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_channel_mappings_kind_check" CHECK ("kind" in ('room_type', 'rate_plan')),
	CONSTRAINT "hotel_channel_mappings_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "hotel_channel_mappings_shape_check" CHECK (btrim("channel_code") <> '' and (("kind" = 'room_type' and "rate_plan_id" is null) or ("kind" = 'rate_plan' and "rate_plan_id" is not null)))
);
--> statement-breakpoint
CREATE TABLE "hotel_channel_messages" (
	"id" varchar(24) PRIMARY KEY,
	"channel_id" varchar(24) NOT NULL,
	"external_id" varchar(80) NOT NULL,
	"external_version" varchar(40) NOT NULL,
	"action" text NOT NULL,
	"outcome" text NOT NULL,
	"reservation_id" varchar(24),
	"reason" varchar(500),
	"payload" jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_channel_messages_action_check" CHECK ("action" in ('new', 'modify', 'cancel')),
	CONSTRAINT "hotel_channel_messages_outcome_check" CHECK ("outcome" in ('applied', 'review', 'ignored'))
);
--> statement-breakpoint
CREATE TABLE "hotel_channel_payouts" (
	"id" varchar(24) PRIMARY KEY,
	"channel_id" varchar(24) NOT NULL,
	"channel_booking_id" varchar(24),
	"external_id" varchar(80),
	"location_id" varchar(24) NOT NULL,
	"gross_amount" numeric(19,4) NOT NULL,
	"commission" numeric(19,4) DEFAULT '0' NOT NULL,
	"net_amount" numeric(19,4) NOT NULL,
	"method" varchar(40) NOT NULL,
	"reference" varchar(120),
	"request_key" varchar(200),
	"received_on" date NOT NULL,
	"posted_at" timestamp with time zone,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_channel_payouts_amount_check" CHECK ("gross_amount" > 0 and "commission" >= 0 and "net_amount" >= 0 and "net_amount" + "commission" = "gross_amount")
);
--> statement-breakpoint
CREATE TABLE "hotel_channel_pushes" (
	"id" varchar(24) PRIMARY KEY,
	"channel_id" varchar(24) NOT NULL,
	"room_type_id" varchar(24) NOT NULL,
	"night" date NOT NULL,
	"dirty_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pushed_at" timestamp with time zone,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"last_error" varchar(500)
);
--> statement-breakpoint
CREATE TABLE "hotel_channel_reviews" (
	"id" varchar(24) PRIMARY KEY,
	"channel_id" varchar(24) NOT NULL,
	"message_id" varchar(24) NOT NULL,
	"external_id" varchar(80) NOT NULL,
	"action" text NOT NULL,
	"reason" varchar(500) NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"reservation_id" varchar(24),
	"resolved_by" varchar(24),
	"resolved_at" timestamp with time zone,
	"note" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_channel_reviews_action_check" CHECK ("action" in ('new', 'modify', 'cancel')),
	CONSTRAINT "hotel_channel_reviews_status_check" CHECK ("status" in ('open', 'resolved', 'dismissed')),
	CONSTRAINT "hotel_channel_reviews_resolved_check" CHECK (("status" = 'open') = ("resolved_at" is null))
);
--> statement-breakpoint
CREATE TABLE "hotel_channels" (
	"id" varchar(24) PRIMARY KEY,
	"provider" varchar(40) NOT NULL,
	"name" varchar(120) NOT NULL,
	"property_id" varchar(80) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"agent_id" varchar(24),
	"enabled" boolean DEFAULT false NOT NULL,
	"api_key_ref" varchar(120),
	"api_key_last4" varchar(4),
	"webhook_secret_ref" varchar(120),
	"webhook_secret_last4" varchar(4),
	"webhook_token_ref" varchar(120),
	"webhook_token_digest" varchar(64),
	"last_webhook_at" timestamp with time zone,
	"last_push_at" timestamp with time zone,
	"last_push_error" varchar(500),
	"version" smallint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_channels_name_check" CHECK (btrim("name") <> '' and btrim("property_id") <> '' and btrim("provider") <> ''),
	CONSTRAINT "hotel_channels_enabled_check" CHECK (not "enabled" or ("webhook_secret_ref" is not null and "webhook_token_digest" is not null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_guests_document_key" ON "hotel_guests" ("id_kind",coalesce("id_country", ''),upper("id_number")) WHERE "status" = 'active' and "id_number" is not null;--> statement-breakpoint
CREATE INDEX "hotel_guests_phone_idx" ON "hotel_guests" ("phone");--> statement-breakpoint
CREATE INDEX "hotel_guests_name_idx" ON "hotel_guests" (lower("full_name"));--> statement-breakpoint
CREATE INDEX "hotel_guests_customer_idx" ON "hotel_guests" ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_rate_plans_name_key" ON "hotel_rate_plans" ("room_type_id",lower("name")) WHERE "status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_rate_plans_default_key" ON "hotel_rate_plans" ("room_type_id") WHERE "is_default" and "status" = 'active';--> statement-breakpoint
CREATE INDEX "hotel_rate_prices_plan_idx" ON "hotel_rate_prices" ("rate_plan_id","from_date") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "hotel_reservation_events_reservation_idx" ON "hotel_reservation_events" ("reservation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_reservation_guests_guest_key" ON "hotel_reservation_guests" ("reservation_id","guest_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "hotel_reservation_guests_guest_idx" ON "hotel_reservation_guests" ("guest_id");--> statement-breakpoint
CREATE INDEX "hotel_reservation_rooms_reservation_idx" ON "hotel_reservation_rooms" ("reservation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_reservations_number_key" ON "hotel_reservations" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_reservations_request_key" ON "hotel_reservations" ("client_request_id") WHERE "client_request_id" is not null;--> statement-breakpoint
CREATE INDEX "hotel_reservations_arrival_idx" ON "hotel_reservations" ("location_id","arrival");--> statement-breakpoint
CREATE INDEX "hotel_reservations_booker_idx" ON "hotel_reservations" ("booker_customer_id");--> statement-breakpoint
CREATE INDEX "hotel_reservations_agent_idx" ON "hotel_reservations" ("agent_id") WHERE "agent_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_room_nights_room_night_key" ON "hotel_room_nights" ("room_id","night") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "hotel_room_nights_location_night_idx" ON "hotel_room_nights" ("location_id","night") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "hotel_room_nights_type_night_idx" ON "hotel_room_nights" ("room_type_id","night") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "hotel_room_nights_line_idx" ON "hotel_room_nights" ("reservation_room_id");--> statement-breakpoint
CREATE INDEX "hotel_room_nights_reservation_idx" ON "hotel_room_nights" ("reservation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_room_types_name_key" ON "hotel_room_types" (lower("name")) WHERE "status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_room_types_code_key" ON "hotel_room_types" (upper("code")) WHERE "status" = 'active' and "code" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_rooms_number_key" ON "hotel_rooms" ("location_id",lower("number")) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "hotel_rooms_type_idx" ON "hotel_rooms" ("location_id","room_type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_settings_tenant_key" ON "hotel_settings" ("singleton");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_deposits_request_key" ON "hotel_deposits" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "hotel_deposits_reservation_idx" ON "hotel_deposits" ("reservation_id");--> statement-breakpoint
CREATE INDEX "hotel_deposits_folio_idx" ON "hotel_deposits" ("folio_id");--> statement-breakpoint
CREATE INDEX "hotel_deposits_status_idx" ON "hotel_deposits" ("location_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_folio_lines_room_night_key" ON "hotel_folio_lines" ("room_night_id") WHERE "entry" = 'charge' and "kind" = 'room_night';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_folio_lines_sale_key" ON "hotel_folio_lines" ("source_sale_id") WHERE "entry" = 'charge' and "kind" = 'room_charge';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_folio_lines_reversal_key" ON "hotel_folio_lines" ("of_line_id") WHERE "entry" = 'reversal';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_folio_lines_transfer_key" ON "hotel_folio_lines" ("of_line_id") WHERE "entry" = 'transfer_out';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_folio_lines_split_key" ON "hotel_folio_lines" ("of_line_id") WHERE "entry" = 'split_out';--> statement-breakpoint
CREATE INDEX "hotel_folio_lines_folio_idx" ON "hotel_folio_lines" ("folio_id","created_at");--> statement-breakpoint
CREATE INDEX "hotel_folio_lines_reservation_idx" ON "hotel_folio_lines" ("reservation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_folios_number_key" ON "hotel_folios" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_folios_final_sale_key" ON "hotel_folios" ("final_sale_id") WHERE "final_sale_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_folios_guest_key" ON "hotel_folios" ("reservation_id") WHERE "kind" = 'guest';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_folios_group_key" ON "hotel_folios" ("reservation_id") WHERE "kind" = 'group';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_folios_room_key" ON "hotel_folios" ("reservation_room_id") WHERE "kind" = 'room';--> statement-breakpoint
CREATE INDEX "hotel_folios_location_status_idx" ON "hotel_folios" ("location_id","status");--> statement-breakpoint
CREATE INDEX "hotel_folios_payer_idx" ON "hotel_folios" ("payer_customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_money_events_sale_key" ON "hotel_money_events" ("sale_id","kind") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE INDEX "hotel_money_events_folio_idx" ON "hotel_money_events" ("folio_id","created_at");--> statement-breakpoint
CREATE INDEX "hotel_money_events_deposit_idx" ON "hotel_money_events" ("deposit_id","created_at");--> statement-breakpoint
CREATE INDEX "hotel_money_events_unposted_idx" ON "hotel_money_events" ("created_at") WHERE "posted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_day_use_slots_room_day_key" ON "hotel_day_use_slots" ("room_id","day") WHERE "status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_day_use_slots_reservation_key" ON "hotel_day_use_slots" ("reservation_id");--> statement-breakpoint
CREATE INDEX "hotel_day_use_slots_location_day_idx" ON "hotel_day_use_slots" ("location_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_housekeeping_checks_item_key" ON "hotel_housekeeping_checks" ("task_id","item_id","round");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_night_audits_job_key" ON "hotel_night_audits" ("audit_night") WHERE "trigger" = 'job';--> statement-breakpoint
CREATE INDEX "hotel_night_audits_night_idx" ON "hotel_night_audits" ("audit_night");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_room_checklist_items_label_key" ON "hotel_room_checklist_items" ("room_type_id",lower("label")) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "hotel_housekeeping_events_task_idx" ON "hotel_housekeeping_events" ("task_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_housekeeping_tasks_live_key" ON "hotel_housekeeping_tasks" ("room_id") WHERE "status" in ('open', 'assigned', 'in_progress');--> statement-breakpoint
CREATE INDEX "hotel_housekeeping_tasks_board_idx" ON "hotel_housekeeping_tasks" ("location_id","status","day");--> statement-breakpoint
CREATE INDEX "hotel_housekeeping_tasks_room_idx" ON "hotel_housekeeping_tasks" ("room_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "hotel_housekeeping_tasks_assignee_idx" ON "hotel_housekeeping_tasks" ("assigned_to","status") WHERE "assigned_to" is not null;--> statement-breakpoint
CREATE INDEX "hotel_housekeeping_tasks_done_idx" ON "hotel_housekeeping_tasks" ("location_id","done_at") WHERE "done_at" is not null;--> statement-breakpoint
CREATE INDEX "hotel_lost_item_events_item_idx" ON "hotel_lost_item_events" ("item_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_lost_items_number_key" ON "hotel_lost_items" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_lost_items_request_key" ON "hotel_lost_items" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "hotel_lost_items_location_idx" ON "hotel_lost_items" ("location_id","status","found_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "hotel_lost_items_room_idx" ON "hotel_lost_items" ("room_id") WHERE "room_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_ops_settings_tenant_key" ON "hotel_ops_settings" ("singleton");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_room_assets_asset_key" ON "hotel_room_assets" ("asset_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "hotel_room_assets_room_idx" ON "hotel_room_assets" ("room_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_room_blocks_downtime_key" ON "hotel_room_blocks" ("downtime_id","room_id") WHERE "downtime_id" is not null and "status" in ('active', 'refused');--> statement-breakpoint
CREATE INDEX "hotel_room_blocks_room_idx" ON "hotel_room_blocks" ("room_id","status");--> statement-breakpoint
CREATE INDEX "hotel_room_blocks_location_idx" ON "hotel_room_blocks" ("location_id","status","from_day");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_agent_commissions_accrual_key" ON "hotel_agent_commissions" ("reservation_id") WHERE "kind" = 'accrual';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_agent_commissions_request_key" ON "hotel_agent_commissions" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "hotel_agent_commissions_agent_idx" ON "hotel_agent_commissions" ("agent_id","created_at");--> statement-breakpoint
CREATE INDEX "hotel_agent_commissions_unposted_idx" ON "hotel_agent_commissions" ("created_at") WHERE "posted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_agents_name_key" ON "hotel_agents" (lower("name")) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "hotel_agents_customer_idx" ON "hotel_agents" ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_channel_bookings_external_key" ON "hotel_channel_bookings" ("channel_id","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_channel_bookings_reservation_key" ON "hotel_channel_bookings" ("reservation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_channel_mappings_code_key" ON "hotel_channel_mappings" ("channel_id","kind",lower("channel_code")) WHERE "status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_channel_mappings_room_type_key" ON "hotel_channel_mappings" ("channel_id","room_type_id") WHERE "status" = 'active' and "kind" = 'room_type';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_channel_mappings_rate_plan_key" ON "hotel_channel_mappings" ("channel_id","rate_plan_id") WHERE "status" = 'active' and "kind" = 'rate_plan';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_channel_messages_version_key" ON "hotel_channel_messages" ("channel_id","external_id","external_version");--> statement-breakpoint
CREATE INDEX "hotel_channel_messages_channel_idx" ON "hotel_channel_messages" ("channel_id","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_channel_payouts_request_key" ON "hotel_channel_payouts" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "hotel_channel_payouts_channel_idx" ON "hotel_channel_payouts" ("channel_id","received_on");--> statement-breakpoint
CREATE INDEX "hotel_channel_payouts_booking_idx" ON "hotel_channel_payouts" ("channel_booking_id");--> statement-breakpoint
CREATE INDEX "hotel_channel_payouts_unposted_idx" ON "hotel_channel_payouts" ("created_at") WHERE "posted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_channel_pushes_night_key" ON "hotel_channel_pushes" ("channel_id","room_type_id","night");--> statement-breakpoint
CREATE INDEX "hotel_channel_pushes_dirty_idx" ON "hotel_channel_pushes" ("channel_id","dirty_at");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_channel_reviews_message_key" ON "hotel_channel_reviews" ("message_id");--> statement-breakpoint
CREATE INDEX "hotel_channel_reviews_open_idx" ON "hotel_channel_reviews" ("channel_id","created_at") WHERE "status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_channels_property_key" ON "hotel_channels" ("provider","property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hotel_channels_token_key" ON "hotel_channels" ("webhook_token_digest") WHERE "webhook_token_digest" is not null;--> statement-breakpoint
ALTER TABLE "hotel_guests" ADD CONSTRAINT "hotel_guests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "hotel_rate_plans" ADD CONSTRAINT "hotel_rate_plans_room_type_id_fkey" FOREIGN KEY ("room_type_id") REFERENCES "hotel_room_types"("id");--> statement-breakpoint
ALTER TABLE "hotel_rate_plans" ADD CONSTRAINT "hotel_rate_plans_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "hotel_rate_prices" ADD CONSTRAINT "hotel_rate_prices_rate_plan_id_fkey" FOREIGN KEY ("rate_plan_id") REFERENCES "hotel_rate_plans"("id");--> statement-breakpoint
ALTER TABLE "hotel_reservation_events" ADD CONSTRAINT "hotel_reservation_events_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_reservation_guests" ADD CONSTRAINT "hotel_reservation_guests_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_reservation_guests" ADD CONSTRAINT "hotel_reservation_guests_line_id_fkey" FOREIGN KEY ("reservation_room_id") REFERENCES "hotel_reservation_rooms"("id");--> statement-breakpoint
ALTER TABLE "hotel_reservation_guests" ADD CONSTRAINT "hotel_reservation_guests_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "hotel_guests"("id");--> statement-breakpoint
ALTER TABLE "hotel_reservation_rooms" ADD CONSTRAINT "hotel_reservation_rooms_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_reservation_rooms" ADD CONSTRAINT "hotel_reservation_rooms_room_type_id_fkey" FOREIGN KEY ("room_type_id") REFERENCES "hotel_room_types"("id");--> statement-breakpoint
ALTER TABLE "hotel_reservation_rooms" ADD CONSTRAINT "hotel_reservation_rooms_rate_plan_id_fkey" FOREIGN KEY ("rate_plan_id") REFERENCES "hotel_rate_plans"("id");--> statement-breakpoint
ALTER TABLE "hotel_reservation_rooms" ADD CONSTRAINT "hotel_reservation_rooms_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "hotel_guests"("id");--> statement-breakpoint
ALTER TABLE "hotel_reservations" ADD CONSTRAINT "hotel_reservations_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_reservations" ADD CONSTRAINT "hotel_reservations_booker_id_fkey" FOREIGN KEY ("booker_customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_nights" ADD CONSTRAINT "hotel_room_nights_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_nights" ADD CONSTRAINT "hotel_room_nights_line_id_fkey" FOREIGN KEY ("reservation_room_id") REFERENCES "hotel_reservation_rooms"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_nights" ADD CONSTRAINT "hotel_room_nights_room_type_id_fkey" FOREIGN KEY ("room_type_id") REFERENCES "hotel_room_types"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_nights" ADD CONSTRAINT "hotel_room_nights_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "hotel_rooms"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_nights" ADD CONSTRAINT "hotel_room_nights_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_nights" ADD CONSTRAINT "hotel_room_nights_rate_plan_id_fkey" FOREIGN KEY ("rate_plan_id") REFERENCES "hotel_rate_plans"("id");--> statement-breakpoint
ALTER TABLE "hotel_rooms" ADD CONSTRAINT "hotel_rooms_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_rooms" ADD CONSTRAINT "hotel_rooms_room_type_id_fkey" FOREIGN KEY ("room_type_id") REFERENCES "hotel_room_types"("id");--> statement-breakpoint
ALTER TABLE "hotel_deposits" ADD CONSTRAINT "hotel_deposits_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_deposits" ADD CONSTRAINT "hotel_deposits_folio_id_fkey" FOREIGN KEY ("folio_id") REFERENCES "hotel_folios"("id");--> statement-breakpoint
ALTER TABLE "hotel_deposits" ADD CONSTRAINT "hotel_deposits_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_deposits" ADD CONSTRAINT "hotel_deposits_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "hotel_folio_lines" ADD CONSTRAINT "hotel_folio_lines_folio_id_fkey" FOREIGN KEY ("folio_id") REFERENCES "hotel_folios"("id");--> statement-breakpoint
ALTER TABLE "hotel_folio_lines" ADD CONSTRAINT "hotel_folio_lines_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_folio_lines" ADD CONSTRAINT "hotel_folio_lines_room_night_id_fkey" FOREIGN KEY ("room_night_id") REFERENCES "hotel_room_nights"("id");--> statement-breakpoint
ALTER TABLE "hotel_folio_lines" ADD CONSTRAINT "hotel_folio_lines_of_line_id_fkey" FOREIGN KEY ("of_line_id") REFERENCES "hotel_folio_lines"("id");--> statement-breakpoint
ALTER TABLE "hotel_folios" ADD CONSTRAINT "hotel_folios_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_folios" ADD CONSTRAINT "hotel_folios_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_folios" ADD CONSTRAINT "hotel_folios_line_id_fkey" FOREIGN KEY ("reservation_room_id") REFERENCES "hotel_reservation_rooms"("id");--> statement-breakpoint
ALTER TABLE "hotel_folios" ADD CONSTRAINT "hotel_folios_payer_id_fkey" FOREIGN KEY ("payer_customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "hotel_money_events" ADD CONSTRAINT "hotel_money_events_folio_id_fkey" FOREIGN KEY ("folio_id") REFERENCES "hotel_folios"("id");--> statement-breakpoint
ALTER TABLE "hotel_money_events" ADD CONSTRAINT "hotel_money_events_deposit_id_fkey" FOREIGN KEY ("deposit_id") REFERENCES "hotel_deposits"("id");--> statement-breakpoint
ALTER TABLE "hotel_money_events" ADD CONSTRAINT "hotel_money_events_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_day_use_slots" ADD CONSTRAINT "hotel_day_use_slots_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_day_use_slots" ADD CONSTRAINT "hotel_day_use_slots_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "hotel_rooms"("id");--> statement-breakpoint
ALTER TABLE "hotel_day_use_slots" ADD CONSTRAINT "hotel_day_use_slots_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_day_use_slots" ADD CONSTRAINT "hotel_day_use_slots_folio_line_id_fkey" FOREIGN KEY ("folio_line_id") REFERENCES "hotel_folio_lines"("id");--> statement-breakpoint
ALTER TABLE "hotel_housekeeping_checks" ADD CONSTRAINT "hotel_housekeeping_checks_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "hotel_housekeeping_tasks"("id");--> statement-breakpoint
ALTER TABLE "hotel_housekeeping_checks" ADD CONSTRAINT "hotel_housekeeping_checks_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "hotel_room_checklist_items"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_checklist_items" ADD CONSTRAINT "hotel_room_checklist_items_room_type_id_fkey" FOREIGN KEY ("room_type_id") REFERENCES "hotel_room_types"("id");--> statement-breakpoint
ALTER TABLE "hotel_housekeeping_events" ADD CONSTRAINT "hotel_housekeeping_events_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "hotel_housekeeping_tasks"("id");--> statement-breakpoint
ALTER TABLE "hotel_housekeeping_tasks" ADD CONSTRAINT "hotel_housekeeping_tasks_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "hotel_rooms"("id");--> statement-breakpoint
ALTER TABLE "hotel_housekeeping_tasks" ADD CONSTRAINT "hotel_housekeeping_tasks_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_lost_item_events" ADD CONSTRAINT "hotel_lost_item_events_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "hotel_lost_items"("id");--> statement-breakpoint
ALTER TABLE "hotel_lost_items" ADD CONSTRAINT "hotel_lost_items_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_lost_items" ADD CONSTRAINT "hotel_lost_items_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "hotel_rooms"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_assets" ADD CONSTRAINT "hotel_room_assets_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "hotel_rooms"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_assets" ADD CONSTRAINT "hotel_room_assets_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "fixed_assets"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_blocks" ADD CONSTRAINT "hotel_room_blocks_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "hotel_rooms"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_blocks" ADD CONSTRAINT "hotel_room_blocks_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_room_blocks" ADD CONSTRAINT "hotel_room_blocks_downtime_id_fkey" FOREIGN KEY ("downtime_id") REFERENCES "asset_downtimes"("id");--> statement-breakpoint
ALTER TABLE "hotel_agent_commissions" ADD CONSTRAINT "hotel_agent_commissions_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "hotel_agents"("id");--> statement-breakpoint
ALTER TABLE "hotel_agent_commissions" ADD CONSTRAINT "hotel_agent_commissions_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_agent_commissions" ADD CONSTRAINT "hotel_agent_commissions_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_agents" ADD CONSTRAINT "hotel_agents_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_bookings" ADD CONSTRAINT "hotel_channel_bookings_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "hotel_channels"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_bookings" ADD CONSTRAINT "hotel_channel_bookings_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_mappings" ADD CONSTRAINT "hotel_channel_mappings_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "hotel_channels"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_mappings" ADD CONSTRAINT "hotel_channel_mappings_room_type_id_fkey" FOREIGN KEY ("room_type_id") REFERENCES "hotel_room_types"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_mappings" ADD CONSTRAINT "hotel_channel_mappings_rate_plan_id_fkey" FOREIGN KEY ("rate_plan_id") REFERENCES "hotel_rate_plans"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_messages" ADD CONSTRAINT "hotel_channel_messages_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "hotel_channels"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_messages" ADD CONSTRAINT "hotel_channel_messages_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_payouts" ADD CONSTRAINT "hotel_channel_payouts_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "hotel_channels"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_payouts" ADD CONSTRAINT "hotel_channel_payouts_booking_id_fkey" FOREIGN KEY ("channel_booking_id") REFERENCES "hotel_channel_bookings"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_payouts" ADD CONSTRAINT "hotel_channel_payouts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_pushes" ADD CONSTRAINT "hotel_channel_pushes_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "hotel_channels"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_pushes" ADD CONSTRAINT "hotel_channel_pushes_room_type_id_fkey" FOREIGN KEY ("room_type_id") REFERENCES "hotel_room_types"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_reviews" ADD CONSTRAINT "hotel_channel_reviews_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "hotel_channels"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_reviews" ADD CONSTRAINT "hotel_channel_reviews_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "hotel_channel_messages"("id");--> statement-breakpoint
ALTER TABLE "hotel_channel_reviews" ADD CONSTRAINT "hotel_channel_reviews_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "hotel_reservations"("id");--> statement-breakpoint
ALTER TABLE "hotel_channels" ADD CONSTRAINT "hotel_channels_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "hotel_channels" ADD CONSTRAINT "hotel_channels_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "hotel_agents"("id");--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'quotation', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'hrApproval', 'attendanceWaiver', 'variablePayType', 'variablePayEntry', 'bonusTemplate', 'taxYear', 'taxDeclaration', 'providentFund', 'gratuity', 'payChange', 'letterTemplate', 'employeeLetter', 'appraisalForm', 'appraisalCycle', 'appraisal', 'training', 'employeeTraining', 'jobOpening', 'candidate', 'openShift', 'availability', 'expenseClaim', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon', 'promotion', 'customerTask', 'customerFeedback', 'reportSchedule', 'stockSerial', 'restaurantFloor', 'kitchenStation', 'modifierGroup', 'menuWindow', 'restaurantTab', 'kitchenTicket', 'restaurantBooking', 'restaurantWaitlist', 'restaurantChannels', 'restaurantDelivery', 'appointment', 'priceList', 'salesOrder', 'salesDelivery', 'supplierItem', 'serviceJob', 'serviceJobSettings', 'warrantyClaim', 'installmentPlan', 'installmentApplication', 'installmentContract', 'installmentPayment', 'customerContract', 'digitalItem', 'codePool', 'codeImport', 'fulfilment', 'membershipPlan', 'membershipHolding', 'laundryGarment', 'laundryBatch', 'laundryPackage', 'laundryComplaint', 'laundryRoute', 'laundrySettings', 'laundryMachine', 'laundryRider', 'laundryErrand', 'laundryRiderCash', 'laundryRunOrder', 'gymGate', 'hotelStay', 'hotelFolio', 'hotelDeposit', 'hotelNightAudit', 'hotelHousekeepingTask', 'hotelRoomChecklist', 'hotelLostItem', 'hotelAgent', 'hotelChannel'));--> statement-breakpoint
ALTER TABLE "sale_tenders" DROP CONSTRAINT "sale_tenders_method_check", ADD CONSTRAINT "sale_tenders_method_check" CHECK ("method" in ('cash', 'card', 'bank', 'manual', 'store_credit', 'loyalty', 'gift_card', 'trade_in', 'installment', 'room_charge', 'credit'));--> statement-breakpoint
ALTER TABLE "journal_lines" DROP CONSTRAINT "journal_lines_system_key_check", ADD CONSTRAINT "journal_lines_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'installment_receivable', 'supplier_scheme_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'installment_deposits', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'income_tax_payable', 'provident_fund_payable', 'gratuity_provision', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'installment_fee_income', 'other_income', 'supplier_scheme_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense', 'member_deposit_liability', 'member_deposits_kept', 'repairs_maintenance', 'guest_deposit_liability', 'ota_receivable', 'agent_commission_payable', 'agent_commission_expense'));--> statement-breakpoint
ALTER TABLE "journals" DROP CONSTRAINT "journals_source_kind_check", ADD CONSTRAINT "journals_source_kind_check" CHECK ("source_kind" in ('sale', 'sale_return', 'register_session', 'loyalty', 'gift_card', 'store_credit', 'goods_receipt', 'supplier_bill', 'supplier_payment', 'purchase_return', 'stock_adjustment', 'stock_count', 'opening_stock', 'transfer', 'customer_receipt', 'expense', 'fund_transfer', 'opening_balance', 'opening_due', 'fixed_asset', 'customer_write_off', 'owner_money', 'loan', 'tax_settlement', 'pay_run', 'pay_run_payment', 'payroll_liability_payment', 'employee_advance', 'installment_payment', 'installment_charge', 'manual', 'core_deposit', 'digital_replacement', 'digital_claim_recovery', 'wholesale_note', 'supplier_scheme', 'gym_money', 'asset_maintenance', 'laundry_rider_cash', 'hotel_money', 'hotel_agent_commission', 'hotel_channel_payout'));--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_system_key_check", ADD CONSTRAINT "ledger_accounts_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'installment_receivable', 'supplier_scheme_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'installment_deposits', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'income_tax_payable', 'provident_fund_payable', 'gratuity_provision', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'installment_fee_income', 'other_income', 'supplier_scheme_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense', 'member_deposit_liability', 'member_deposits_kept', 'repairs_maintenance', 'guest_deposit_liability', 'ota_receivable', 'agent_commission_payable', 'agent_commission_expense'));