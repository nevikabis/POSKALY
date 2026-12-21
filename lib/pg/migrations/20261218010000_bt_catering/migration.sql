-- Catering (posmic D-805–D-808, bt_catering + bt_catering_validate) for Posify's one shop: no tenant_id, RLS or policies; ctr_settings
-- keeps one row by its singleton column. The recipe tables (product_recipes, product_recipe_lines, rst_modifier_option_ingredients)
-- come with it: version-1.1 never carried wave 8's. Also: project_costs.source_kind/source_id, the catering_production
-- adjustment source, the catering_advance tender, and the system accounts catering_food_cost and deposits_kept.
CREATE TABLE "product_recipe_lines" (
	"id" varchar(24) PRIMARY KEY,
	"recipe_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"ingredient_product_id" varchar(24) NOT NULL,
	"ingredient_variant_id" varchar(24),
	"qty" numeric(20,6) NOT NULL,
	"unit_id" varchar(24),
	"waste_percent" numeric(9,4) DEFAULT '0' NOT NULL,
	CONSTRAINT "product_recipe_lines_recipe_item_key" UNIQUE NULLS NOT DISTINCT("recipe_id","ingredient_product_id","ingredient_variant_id"),
	CONSTRAINT "product_recipe_lines_qty_check" CHECK ("qty" > 0),
	CONSTRAINT "product_recipe_lines_waste_check" CHECK ("waste_percent" >= 0 and "waste_percent" <= 500)
);
--> statement-breakpoint
CREATE TABLE "product_recipes" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"yield_qty" numeric(20,6) DEFAULT '1' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_recipes_product_variant_key" UNIQUE NULLS NOT DISTINCT("product_id","variant_id"),
	CONSTRAINT "product_recipes_yield_check" CHECK ("yield_qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "rst_modifier_option_ingredients" (
	"id" varchar(24) PRIMARY KEY,
	"option_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"ingredient_product_id" varchar(24) NOT NULL,
	"ingredient_variant_id" varchar(24),
	"qty" numeric(20,6) NOT NULL,
	"unit_id" varchar(24),
	"waste_percent" numeric(9,4) DEFAULT '0' NOT NULL,
	CONSTRAINT "rst_modifier_option_ingredients_option_item_key" UNIQUE NULLS NOT DISTINCT("option_id","ingredient_product_id","ingredient_variant_id"),
	CONSTRAINT "rst_modifier_option_ingredients_qty_check" CHECK ("qty" > 0),
	CONSTRAINT "rst_modifier_option_ingredients_waste_check" CHECK ("waste_percent" >= 0 and "waste_percent" <= 500)
);
--> statement-breakpoint
CREATE TABLE "ctr_event_changes" (
	"id" varchar(24) PRIMARY KEY,
	"event_id" varchar(24) NOT NULL,
	"session_id" varchar(24),
	"kind" text NOT NULL,
	"detail" jsonb DEFAULT '{}' NOT NULL,
	"reason" varchar(300),
	"actor_id" varchar(24),
	"actor_name" varchar(160),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_event_changes_kind_check" CHECK ("kind" in ('created', 'updated', 'status', 'session_added', 'session_updated', 'session_moved', 'session_cancelled', 'session_served', 'guests', 'menu', 'quoted', 'terms_accepted', 'confirmed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "ctr_event_sessions" (
	"id" varchar(24) PRIMARY KEY,
	"event_id" varchar(24) NOT NULL,
	"name" varchar(80) NOT NULL,
	"serve_date" date NOT NULL,
	"serve_at" time NOT NULL,
	"ends_at" time,
	"venue" varchar(160),
	"address" varchar(500),
	"guests_expected" integer DEFAULT 0 NOT NULL,
	"guests_guaranteed" integer,
	"guests_served" integer,
	"status" text DEFAULT 'planned' NOT NULL,
	"vehicle_id" varchar(24),
	"driver_staff_id" varchar(24),
	"depart_at" timestamp with time zone,
	"note" varchar(1000),
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"served_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" varchar(300),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_event_sessions_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "ctr_event_sessions_status_check" CHECK ("status" in ('planned', 'served', 'cancelled')),
	CONSTRAINT "ctr_event_sessions_guests_check" CHECK ("guests_expected" between 0 and 100000 and ("guests_guaranteed" is null or "guests_guaranteed" between 0 and 100000) and ("guests_served" is null or "guests_served" between 0 and 100000))
);
--> statement-breakpoint
CREATE TABLE "ctr_event_terms" (
	"id" varchar(24) PRIMARY KEY,
	"event_id" varchar(24) NOT NULL,
	"quotation_id" varchar(24) NOT NULL,
	"revision" integer NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	"accepted_by" varchar(24),
	"lines" jsonb NOT NULL,
	"terms" text,
	"total" numeric(19,4) NOT NULL,
	"session_totals" jsonb DEFAULT '[]' NOT NULL,
	"instalments" jsonb DEFAULT '[]' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_event_terms_total_check" CHECK ("total" >= 0 and "revision" >= 1)
);
--> statement-breakpoint
CREATE TABLE "ctr_events" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(30) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"contact_name" varchar(160),
	"contact_phone" varchar(40),
	"event_type" text DEFAULT 'wedding' NOT NULL,
	"title" varchar(160),
	"status" text DEFAULT 'inquiry' NOT NULL,
	"quotation_id" varchar(24),
	"terms_id" varchar(24),
	"project_id" varchar(24),
	"sale_id" varchar(24),
	"close_key" varchar(64),
	"contract_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"note" varchar(2000),
	"client_request_id" varchar(64),
	"version" integer DEFAULT 1 NOT NULL,
	"confirmed_at" timestamp with time zone,
	"confirmed_by" varchar(24),
	"confirm_override_reason" varchar(300),
	"cancelled_at" timestamp with time zone,
	"cancelled_by" varchar(24),
	"cancel_reason" varchar(300),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_events_status_check" CHECK ("status" in ('inquiry', 'quoted', 'confirmed', 'in_production', 'served', 'closed', 'cancelled')),
	CONSTRAINT "ctr_events_type_check" CHECK ("event_type" in ('wedding', 'holud', 'reception', 'akika', 'birthday', 'office', 'religious', 'other')),
	CONSTRAINT "ctr_events_total_check" CHECK ("contract_total" >= 0),
	CONSTRAINT "ctr_events_cancel_check" CHECK (("status" = 'cancelled') = ("cancelled_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "ctr_package_items" (
	"id" varchar(24) PRIMARY KEY,
	"package_id" varchar(24) NOT NULL,
	"section_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"portion_per_guest" numeric(20,6) NOT NULL,
	"extra_price" numeric(19,4) DEFAULT '0' NOT NULL,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_package_items_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "ctr_package_items_values_check" CHECK ("portion_per_guest" > 0 and "extra_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ctr_package_sections" (
	"id" varchar(24) PRIMARY KEY,
	"package_id" varchar(24) NOT NULL,
	"name" varchar(80) NOT NULL,
	"min_choose" smallint DEFAULT 1 NOT NULL,
	"max_choose" smallint DEFAULT 1 NOT NULL,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_package_sections_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "ctr_package_sections_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "ctr_package_sections_choose_check" CHECK ("min_choose" >= 0 and "max_choose" >= 1 and "max_choose" >= "min_choose" and "max_choose" <= 50)
);
--> statement-breakpoint
CREATE TABLE "ctr_packages" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"description" varchar(1000),
	"price_per_guest" numeric(19,4) NOT NULL,
	"min_guests" integer DEFAULT 1 NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_packages_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "ctr_packages_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "ctr_packages_price_check" CHECK ("price_per_guest" >= 0 and "min_guests" between 1 and 100000)
);
--> statement-breakpoint
CREATE TABLE "ctr_session_menu_lines" (
	"id" varchar(24) PRIMARY KEY,
	"session_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"package_id" varchar(24),
	"section_id" varchar(24),
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"portion_per_guest" numeric(20,6) DEFAULT '0' NOT NULL,
	"qty" numeric(20,6) NOT NULL,
	"unit_price" numeric(19,4) DEFAULT '0' NOT NULL,
	"note" varchar(300),
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_session_menu_lines_kind_check" CHECK ("kind" in ('package', 'dish', 'extra')),
	CONSTRAINT "ctr_session_menu_lines_values_check" CHECK ("qty" >= 0 and "unit_price" >= 0 and "portion_per_guest" >= 0),
	CONSTRAINT "ctr_session_menu_lines_package_check" CHECK ("kind" = 'extra' or "package_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "ctr_settings" (
	"id" varchar(24) PRIMARY KEY,
	"singleton" boolean DEFAULT true NOT NULL,
	"min_advance_percent" smallint DEFAULT 30 NOT NULL,
	"cancel_steps" jsonb NOT NULL,
	"bill_guests" text DEFAULT 'max' NOT NULL,
	"guest_lock_days" smallint DEFAULT 3 NOT NULL,
	"production_buffer_percent" smallint DEFAULT 5 NOT NULL,
	"daily_guest_capacity" integer,
	"reminder_days_before" smallint DEFAULT 2 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_settings_bill_guests_check" CHECK ("bill_guests" in ('max', 'guaranteed', 'served')),
	CONSTRAINT "ctr_settings_values_check" CHECK ("min_advance_percent" between 0 and 100 and "guest_lock_days" between 0 and 60 and "production_buffer_percent" between 0 and 100 and "reminder_days_before" between 0 and 60 and ("daily_guest_capacity" is null or "daily_guest_capacity" between 1 and 1000000))
);
--> statement-breakpoint
CREATE TABLE "ctr_event_receipts" (
	"id" varchar(24) PRIMARY KEY,
	"event_id" varchar(24) NOT NULL,
	"instalment_id" varchar(24),
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"receipt_id" varchar(24),
	"receipt_number" varchar(40),
	"request_id" varchar(24),
	"amount" numeric(19,4) NOT NULL,
	"method" varchar(40),
	"reference" varchar(120),
	"applied_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"kept_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"refund_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"refunded_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"refund_status" text,
	"refund_error" varchar(300),
	"refunded_at" timestamp with time zone,
	"note" varchar(500),
	"request_key" varchar(200),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_event_receipts_kind_check" CHECK ("kind" in ('receipt', 'link')),
	CONSTRAINT "ctr_event_receipts_status_check" CHECK ("status" in ('open', 'received', 'cancelled', 'unlinked')),
	CONSTRAINT "ctr_event_receipts_refund_status_check" CHECK ("refund_status" is null or "refund_status" in ('pending', 'done', 'failed')),
	CONSTRAINT "ctr_event_receipts_amount_check" CHECK ("amount" > 0 and "applied_amount" >= 0 and "kept_amount" >= 0 and "refund_amount" >= 0 and "refunded_amount" >= 0),
	CONSTRAINT "ctr_event_receipts_money_check" CHECK ("applied_amount" + "kept_amount" + "refunded_amount" <= "amount"),
	CONSTRAINT "ctr_event_receipts_link_check" CHECK ("kind" <> 'link' or "request_id" is not null),
	CONSTRAINT "ctr_event_receipts_received_check" CHECK ("status" not in ('received', 'unlinked') or "receipt_id" is not null),
	CONSTRAINT "ctr_event_receipts_instalment_check" CHECK ("status" = 'unlinked' or "instalment_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "ctr_payment_schedule" (
	"id" varchar(24) PRIMARY KEY,
	"event_id" varchar(24) NOT NULL,
	"terms_id" varchar(24),
	"seq" smallint NOT NULL,
	"label" varchar(120) NOT NULL,
	"due_day" date NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"waived_at" timestamp with time zone,
	"waived_reason" varchar(500),
	"waived_by" varchar(24),
	"reminded_at" timestamp with time zone,
	"state" text DEFAULT 'active' NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_payment_schedule_state_check" CHECK ("state" in ('active', 'void')),
	CONSTRAINT "ctr_payment_schedule_amount_check" CHECK ("amount" >= 0),
	CONSTRAINT "ctr_payment_schedule_seq_check" CHECK ("seq" >= 1),
	CONSTRAINT "ctr_payment_schedule_waived_check" CHECK (("waived_at" is null) = ("waived_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "ctr_production_lines" (
	"id" varchar(24) PRIMARY KEY,
	"run_id" varchar(24) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"name" varchar(200) NOT NULL,
	"unit_symbol" varchar(20) DEFAULT '' NOT NULL,
	"planned_qty" numeric(20,6) DEFAULT '0' NOT NULL,
	"issued_qty" numeric(20,6) DEFAULT '0' NOT NULL,
	"returned_qty" numeric(20,6) DEFAULT '0' NOT NULL,
	"unit_cost" numeric(21,6),
	"issue_adjustment_id" varchar(24),
	"return_adjustment_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_production_lines_qty_check" CHECK ("planned_qty" >= 0 and "issued_qty" >= 0 and "returned_qty" >= 0 and "returned_qty" <= "issued_qty")
);
--> statement-breakpoint
CREATE TABLE "ctr_production_runs" (
	"id" varchar(24) PRIMARY KEY,
	"event_id" varchar(24) NOT NULL,
	"session_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"request_key" varchar(200),
	"issue_key" varchar(200),
	"buffer_percent" numeric(9,4) DEFAULT '0' NOT NULL,
	"guests" integer DEFAULT 0 NOT NULL,
	"issued_cost" numeric(19,4) DEFAULT '0' NOT NULL,
	"returned_cost" numeric(19,4) DEFAULT '0' NOT NULL,
	"issue_adjustment_id" varchar(24),
	"return_adjustment_id" varchar(24),
	"note" varchar(500),
	"issued_at" timestamp with time zone,
	"issued_by" varchar(24),
	"closed_at" timestamp with time zone,
	"closed_by" varchar(24),
	"voided_at" timestamp with time zone,
	"void_reason" varchar(300),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_production_runs_status_check" CHECK ("status" in ('planned', 'issued', 'closed', 'void')),
	CONSTRAINT "ctr_production_runs_buffer_check" CHECK ("buffer_percent" >= 0 and "buffer_percent" <= 500),
	CONSTRAINT "ctr_production_runs_guests_check" CHECK ("guests" >= 0),
	CONSTRAINT "ctr_production_runs_issued_check" CHECK ("status" in ('planned', 'void') or "issued_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "ctr_equipment_allocations" (
	"id" varchar(24) PRIMARY KEY,
	"event_id" varchar(24) NOT NULL,
	"session_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"qty" numeric(20,6) NOT NULL,
	"out_at" timestamp with time zone NOT NULL,
	"due_back_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"override_reason" varchar(300),
	"note" varchar(500),
	"request_key" varchar(80),
	"created_by" varchar(24),
	"closed_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_equipment_allocations_status_check" CHECK ("status" in ('active', 'closed', 'released')),
	CONSTRAINT "ctr_equipment_allocations_qty_check" CHECK ("qty" > 0),
	CONSTRAINT "ctr_equipment_allocations_window_check" CHECK ("due_back_at" > "out_at")
);
--> statement-breakpoint
CREATE TABLE "ctr_equipment_returns" (
	"id" varchar(24) PRIMARY KEY,
	"allocation_id" varchar(24) NOT NULL,
	"event_id" varchar(24) NOT NULL,
	"session_id" varchar(24) NOT NULL,
	"returned_qty" numeric(20,6) DEFAULT '0' NOT NULL,
	"damaged_qty" numeric(20,6) DEFAULT '0' NOT NULL,
	"lost_qty" numeric(20,6) DEFAULT '0' NOT NULL,
	"customer_at_fault" boolean DEFAULT false NOT NULL,
	"charge" numeric(19,4) DEFAULT '0' NOT NULL,
	"damaged_adjustment_id" varchar(24),
	"lost_adjustment_id" varchar(24),
	"loss_cost" numeric(19,4) DEFAULT '0' NOT NULL,
	"note" varchar(500),
	"request_key" varchar(80),
	"returned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_equipment_returns_qty_check" CHECK ("returned_qty" >= 0 and "damaged_qty" >= 0 and "lost_qty" >= 0 and "returned_qty" + "damaged_qty" + "lost_qty" > 0),
	CONSTRAINT "ctr_equipment_returns_charge_check" CHECK ("charge" >= 0 and ("customer_at_fault" or "charge" = 0)),
	CONSTRAINT "ctr_equipment_returns_loss_cost_check" CHECK ("loss_cost" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ctr_session_staff" (
	"id" varchar(24) PRIMARY KEY,
	"event_id" varchar(24) NOT NULL,
	"session_id" varchar(24) NOT NULL,
	"shift_id" varchar(24),
	"employee_id" varchar(24),
	"staff_id" varchar(24),
	"name" varchar(160) NOT NULL,
	"role" text DEFAULT 'waiter' NOT NULL,
	"headcount" smallint DEFAULT 1 NOT NULL,
	"hours" numeric(20,6),
	"cost" numeric(19,4) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"note" varchar(500),
	"created_by" varchar(24),
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ctr_session_staff_role_check" CHECK ("role" in ('supervisor', 'cook', 'helper', 'waiter', 'driver', 'cleaner', 'other')),
	CONSTRAINT "ctr_session_staff_status_check" CHECK ("status" in ('active', 'released')),
	CONSTRAINT "ctr_session_staff_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "ctr_session_staff_headcount_check" CHECK ("headcount" between 1 and 1000),
	CONSTRAINT "ctr_session_staff_hours_check" CHECK ("hours" is null or "hours" >= 0),
	CONSTRAINT "ctr_session_staff_cost_check" CHECK ("cost" >= 0)
);
--> statement-breakpoint
ALTER TABLE "project_costs" ADD COLUMN "source_kind" varchar(40);--> statement-breakpoint
ALTER TABLE "project_costs" ADD COLUMN "source_id" varchar(24);--> statement-breakpoint
CREATE UNIQUE INDEX "project_costs_source_key" ON "project_costs" ("source_kind","source_id") WHERE "source_kind" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "product_recipe_lines_recipe_position_key" ON "product_recipe_lines" ("recipe_id","position");--> statement-breakpoint
CREATE INDEX "product_recipe_lines_ingredient_idx" ON "product_recipe_lines" ("ingredient_product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_modifier_option_ingredients_option_position_key" ON "rst_modifier_option_ingredients" ("option_id","position");--> statement-breakpoint
CREATE INDEX "rst_modifier_option_ingredients_ingredient_idx" ON "rst_modifier_option_ingredients" ("ingredient_product_id");--> statement-breakpoint
CREATE INDEX "ctr_event_changes_event_idx" ON "ctr_event_changes" ("event_id","created_at");--> statement-breakpoint
CREATE INDEX "ctr_event_sessions_event_idx" ON "ctr_event_sessions" ("event_id","sort_order");--> statement-breakpoint
CREATE INDEX "ctr_event_sessions_day_idx" ON "ctr_event_sessions" ("serve_date") WHERE "status" <> 'cancelled';--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_event_terms_revision_key" ON "ctr_event_terms" ("event_id","quotation_id","revision");--> statement-breakpoint
CREATE INDEX "ctr_event_terms_event_idx" ON "ctr_event_terms" ("event_id","accepted_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_events_number_key" ON "ctr_events" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_events_request_key" ON "ctr_events" ("client_request_id") WHERE "client_request_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_events_quotation_key" ON "ctr_events" ("quotation_id") WHERE "quotation_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_events_close_key" ON "ctr_events" ("close_key") WHERE "close_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_events_sale_key" ON "ctr_events" ("sale_id") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE INDEX "ctr_events_status_idx" ON "ctr_events" ("location_id","status");--> statement-breakpoint
CREATE INDEX "ctr_events_customer_idx" ON "ctr_events" ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_package_items_dish_key" ON "ctr_package_items" ("section_id","product_id",coalesce("variant_id", '')) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "ctr_package_items_package_idx" ON "ctr_package_items" ("package_id");--> statement-breakpoint
CREATE INDEX "ctr_package_sections_package_idx" ON "ctr_package_sections" ("package_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_packages_name_key" ON "ctr_packages" (lower("name")) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "ctr_session_menu_lines_session_idx" ON "ctr_session_menu_lines" ("session_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_settings_singleton_key" ON "ctr_settings" ("singleton");--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_event_receipts_receipt_key" ON "ctr_event_receipts" ("receipt_id") WHERE "receipt_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_event_receipts_request_key" ON "ctr_event_receipts" ("request_id") WHERE "request_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_event_receipts_request_key_key" ON "ctr_event_receipts" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "ctr_event_receipts_event_idx" ON "ctr_event_receipts" ("event_id");--> statement-breakpoint
CREATE INDEX "ctr_event_receipts_instalment_idx" ON "ctr_event_receipts" ("instalment_id");--> statement-breakpoint
CREATE INDEX "ctr_event_receipts_attention_idx" ON "ctr_event_receipts" ("status","refund_status");--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_payment_schedule_seq_key" ON "ctr_payment_schedule" ("event_id","seq") WHERE "state" = 'active';--> statement-breakpoint
CREATE INDEX "ctr_payment_schedule_event_idx" ON "ctr_payment_schedule" ("event_id");--> statement-breakpoint
CREATE INDEX "ctr_payment_schedule_due_idx" ON "ctr_payment_schedule" ("due_day") WHERE "state" = 'active' and "waived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_production_lines_item_key" ON "ctr_production_lines" ("run_id","product_id",coalesce("variant_id", ''));--> statement-breakpoint
CREATE INDEX "ctr_production_lines_product_idx" ON "ctr_production_lines" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_production_runs_session_key" ON "ctr_production_runs" ("session_id") WHERE "status" <> 'void';--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_production_runs_request_key_key" ON "ctr_production_runs" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_production_runs_issue_key_key" ON "ctr_production_runs" ("issue_key") WHERE "issue_key" is not null;--> statement-breakpoint
CREATE INDEX "ctr_production_runs_event_idx" ON "ctr_production_runs" ("event_id");--> statement-breakpoint
CREATE INDEX "ctr_production_runs_location_idx" ON "ctr_production_runs" ("location_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_equipment_allocations_request_key" ON "ctr_equipment_allocations" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "ctr_equipment_allocations_product_idx" ON "ctr_equipment_allocations" ("product_id","location_id","out_at") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "ctr_equipment_allocations_session_idx" ON "ctr_equipment_allocations" ("session_id");--> statement-breakpoint
CREATE INDEX "ctr_equipment_allocations_event_idx" ON "ctr_equipment_allocations" ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_equipment_returns_request_key" ON "ctr_equipment_returns" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "ctr_equipment_returns_allocation_idx" ON "ctr_equipment_returns" ("allocation_id");--> statement-breakpoint
CREATE INDEX "ctr_equipment_returns_event_idx" ON "ctr_equipment_returns" ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ctr_session_staff_shift_key" ON "ctr_session_staff" ("session_id","shift_id") WHERE "shift_id" is not null and "status" = 'active';--> statement-breakpoint
CREATE INDEX "ctr_session_staff_session_idx" ON "ctr_session_staff" ("session_id");--> statement-breakpoint
CREATE INDEX "ctr_session_staff_event_idx" ON "ctr_session_staff" ("event_id");--> statement-breakpoint
ALTER TABLE "product_recipe_lines" ADD CONSTRAINT "product_recipe_lines_recipe_id_fkey" FOREIGN KEY ("recipe_id") REFERENCES "product_recipes"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_recipe_lines" ADD CONSTRAINT "product_recipe_lines_ingredient_product_fkey" FOREIGN KEY ("ingredient_product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "product_recipe_lines" ADD CONSTRAINT "product_recipe_lines_ingredient_variant_fkey" FOREIGN KEY ("ingredient_variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "product_recipe_lines" ADD CONSTRAINT "product_recipe_lines_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id");--> statement-breakpoint
ALTER TABLE "product_recipes" ADD CONSTRAINT "product_recipes_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_recipes" ADD CONSTRAINT "product_recipes_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "rst_modifier_option_ingredients" ADD CONSTRAINT "rst_modifier_option_ingredients_option_fkey" FOREIGN KEY ("option_id") REFERENCES "rst_modifier_options"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "rst_modifier_option_ingredients" ADD CONSTRAINT "rst_modifier_option_ingredients_product_fkey" FOREIGN KEY ("ingredient_product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "rst_modifier_option_ingredients" ADD CONSTRAINT "rst_modifier_option_ingredients_variant_fkey" FOREIGN KEY ("ingredient_variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "rst_modifier_option_ingredients" ADD CONSTRAINT "rst_modifier_option_ingredients_unit_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id");--> statement-breakpoint
ALTER TABLE "ctr_event_changes" ADD CONSTRAINT "ctr_event_changes_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "ctr_events"("id");--> statement-breakpoint
ALTER TABLE "ctr_event_sessions" ADD CONSTRAINT "ctr_event_sessions_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "ctr_events"("id");--> statement-breakpoint
ALTER TABLE "ctr_event_terms" ADD CONSTRAINT "ctr_event_terms_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "ctr_events"("id");--> statement-breakpoint
ALTER TABLE "ctr_events" ADD CONSTRAINT "ctr_events_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "ctr_events" ADD CONSTRAINT "ctr_events_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "ctr_package_items" ADD CONSTRAINT "ctr_package_items_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "ctr_packages"("id");--> statement-breakpoint
ALTER TABLE "ctr_package_items" ADD CONSTRAINT "ctr_package_items_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "ctr_package_sections"("id");--> statement-breakpoint
ALTER TABLE "ctr_package_items" ADD CONSTRAINT "ctr_package_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "ctr_package_sections" ADD CONSTRAINT "ctr_package_sections_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "ctr_packages"("id");--> statement-breakpoint
ALTER TABLE "ctr_packages" ADD CONSTRAINT "ctr_packages_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "ctr_session_menu_lines" ADD CONSTRAINT "ctr_session_menu_lines_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "ctr_event_sessions"("id");--> statement-breakpoint
ALTER TABLE "ctr_session_menu_lines" ADD CONSTRAINT "ctr_session_menu_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "ctr_event_receipts" ADD CONSTRAINT "ctr_event_receipts_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "ctr_events"("id");--> statement-breakpoint
ALTER TABLE "ctr_event_receipts" ADD CONSTRAINT "ctr_event_receipts_instalment_id_fkey" FOREIGN KEY ("instalment_id") REFERENCES "ctr_payment_schedule"("id");--> statement-breakpoint
ALTER TABLE "ctr_event_receipts" ADD CONSTRAINT "ctr_event_receipts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "ctr_payment_schedule" ADD CONSTRAINT "ctr_payment_schedule_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "ctr_events"("id");--> statement-breakpoint
ALTER TABLE "ctr_production_lines" ADD CONSTRAINT "ctr_production_lines_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "ctr_production_runs"("id");--> statement-breakpoint
ALTER TABLE "ctr_production_lines" ADD CONSTRAINT "ctr_production_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "ctr_production_lines" ADD CONSTRAINT "ctr_production_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "ctr_production_runs" ADD CONSTRAINT "ctr_production_runs_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "ctr_events"("id");--> statement-breakpoint
ALTER TABLE "ctr_production_runs" ADD CONSTRAINT "ctr_production_runs_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "ctr_event_sessions"("id");--> statement-breakpoint
ALTER TABLE "ctr_production_runs" ADD CONSTRAINT "ctr_production_runs_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "ctr_equipment_allocations" ADD CONSTRAINT "ctr_equipment_allocations_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "ctr_equipment_allocations" ADD CONSTRAINT "ctr_equipment_allocations_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "ctr_equipment_allocations" ADD CONSTRAINT "ctr_equipment_allocations_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "ctr_equipment_allocations" ADD CONSTRAINT "ctr_equipment_allocations_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "ctr_events"("id");--> statement-breakpoint
ALTER TABLE "ctr_equipment_allocations" ADD CONSTRAINT "ctr_equipment_allocations_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "ctr_event_sessions"("id");--> statement-breakpoint
ALTER TABLE "ctr_equipment_returns" ADD CONSTRAINT "ctr_equipment_returns_allocation_id_fkey" FOREIGN KEY ("allocation_id") REFERENCES "ctr_equipment_allocations"("id");--> statement-breakpoint
ALTER TABLE "ctr_equipment_returns" ADD CONSTRAINT "ctr_equipment_returns_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "ctr_events"("id");--> statement-breakpoint
ALTER TABLE "ctr_equipment_returns" ADD CONSTRAINT "ctr_equipment_returns_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "ctr_event_sessions"("id");--> statement-breakpoint
ALTER TABLE "ctr_session_staff" ADD CONSTRAINT "ctr_session_staff_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "hr_shifts"("id");--> statement-breakpoint
ALTER TABLE "ctr_session_staff" ADD CONSTRAINT "ctr_session_staff_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "ctr_session_staff" ADD CONSTRAINT "ctr_session_staff_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "ctr_events"("id");--> statement-breakpoint
ALTER TABLE "ctr_session_staff" ADD CONSTRAINT "ctr_session_staff_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "ctr_event_sessions"("id");--> statement-breakpoint
ALTER TABLE "project_costs" ADD CONSTRAINT "project_costs_source_check" CHECK (("source_kind" is null) = ("source_id" is null));--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'quotation', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'hrApproval', 'attendanceWaiver', 'variablePayType', 'variablePayEntry', 'bonusTemplate', 'taxYear', 'taxDeclaration', 'providentFund', 'gratuity', 'payChange', 'letterTemplate', 'employeeLetter', 'appraisalForm', 'appraisalCycle', 'appraisal', 'training', 'employeeTraining', 'jobOpening', 'candidate', 'openShift', 'availability', 'expenseClaim', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon', 'promotion', 'customerTask', 'customerFeedback', 'reportSchedule', 'stockSerial', 'restaurantFloor', 'kitchenStation', 'modifierGroup', 'menuWindow', 'restaurantTab', 'kitchenTicket', 'restaurantBooking', 'restaurantWaitlist', 'restaurantChannels', 'restaurantDelivery', 'appointment', 'priceList', 'salesOrder', 'salesDelivery', 'supplierItem', 'serviceJob', 'serviceJobSettings', 'warrantyClaim', 'installmentPlan', 'installmentApplication', 'installmentContract', 'installmentPayment', 'customerContract', 'digitalItem', 'codePool', 'codeImport', 'fulfilment', 'membershipPlan', 'membershipHolding', 'laundryGarment', 'laundryBatch', 'laundryPackage', 'laundryComplaint', 'laundryRoute', 'laundrySettings', 'laundryMachine', 'laundryRider', 'laundryErrand', 'laundryRiderCash', 'laundryRunOrder', 'gymGate', 'hotelStay', 'hotelFolio', 'hotelDeposit', 'hotelNightAudit', 'hotelHousekeepingTask', 'hotelRoomChecklist', 'hotelLostItem', 'hotelAgent', 'hotelChannel', 'hotelBillingSettings', 'hotelBillCorrection', 'hotelGuest', 'hotelStaySettlement', 'hotelMinibar', 'hotelAuditReview', 'cateringEvent', 'cateringPackage', 'cateringPayment', 'cateringProduction', 'cateringEquipment'));--> statement-breakpoint
ALTER TABLE "stock_adjustments" DROP CONSTRAINT "stock_adjustments_source_kind_check", ADD CONSTRAINT "stock_adjustments_source_kind_check" CHECK ("source_kind" in ('manual', 'inventory_screen', 'stock_count', 'transfer', 'catering_production'));--> statement-breakpoint
ALTER TABLE "sale_tenders" DROP CONSTRAINT "sale_tenders_method_check", ADD CONSTRAINT "sale_tenders_method_check" CHECK ("method" in ('cash', 'card', 'bkash', 'nagad', 'bank', 'manual', 'store_credit', 'loyalty', 'gift_card', 'trade_in', 'installment', 'room_charge', 'catering_advance', 'credit'));--> statement-breakpoint
ALTER TABLE "journal_lines" DROP CONSTRAINT "journal_lines_system_key_check", ADD CONSTRAINT "journal_lines_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'installment_receivable', 'supplier_scheme_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'installment_deposits', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'income_tax_payable', 'provident_fund_payable', 'gratuity_provision', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'installment_fee_income', 'other_income', 'supplier_scheme_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'catering_food_cost', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense', 'member_deposit_liability', 'member_deposits_kept', 'deposits_kept', 'repairs_maintenance', 'guest_deposit_liability', 'ota_receivable', 'agent_commission_payable', 'agent_commission_expense'));--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_system_key_check", ADD CONSTRAINT "ledger_accounts_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'installment_receivable', 'supplier_scheme_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'installment_deposits', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'income_tax_payable', 'provident_fund_payable', 'gratuity_provision', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'installment_fee_income', 'other_income', 'supplier_scheme_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'catering_food_cost', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense', 'member_deposit_liability', 'member_deposits_kept', 'deposits_kept', 'repairs_maintenance', 'guest_deposit_liability', 'ota_receivable', 'agent_commission_payable', 'agent_commission_expense'));