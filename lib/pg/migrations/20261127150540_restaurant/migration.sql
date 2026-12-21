CREATE TABLE "sale_draft_lines" (
	"id" varchar(24) PRIMARY KEY,
	"draft_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"qty" numeric(20,6) NOT NULL,
	"unit_price" numeric(21,6) NOT NULL,
	"modifiers" jsonb DEFAULT '[]' NOT NULL,
	"extensions" jsonb DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"note" varchar(1000),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sale_draft_lines_status_check" CHECK ("status" in ('open', 'sent', 'fulfilled', 'void')),
	CONSTRAINT "sale_draft_lines_amounts_check" CHECK ("qty" >= 0 and "unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sale_drafts" (
	"id" varchar(24) PRIMARY KEY,
	"source" text DEFAULT 'pos' NOT NULL,
	"customer_id" varchar(24),
	"fulfillment_kind" text DEFAULT 'counter' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"scheduled_for" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"external_ref" text,
	"location_id" varchar(24) NOT NULL,
	"register_id" varchar(24),
	"version" integer DEFAULT 1 NOT NULL,
	"notes" text,
	"actor_kind" text,
	"actor_id" text,
	"code" varchar(20),
	"code_day" date,
	"parked_by_id" varchar(24),
	"parked_by_name" text,
	"opened_at" timestamp with time zone,
	"opened_by_id" varchar(24),
	"extensions" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sale_drafts_park_code_check" CHECK (("code" is null) = ("code_day" is null)),
	CONSTRAINT "sale_drafts_status_check" CHECK ("status" in ('open', 'completed', 'cancelled', 'expired')),
	CONSTRAINT "sale_drafts_fulfillment_kind_check" CHECK ("fulfillment_kind" in ('counter', 'dine_in', 'table', 'pickup', 'delivery', 'shipment')),
	CONSTRAINT "sale_drafts_actor_kind_check" CHECK ("actor_kind" in ('member', 'operator', 'device', 'customer', 'api_key', 'webhook', 'system')),
	CONSTRAINT "sale_drafts_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "rst_change_counters" (
	"location_id" varchar(24) PRIMARY KEY,
	"seq" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_change_counters_seq_check" CHECK ("seq" >= 0)
);
--> statement-breakpoint
CREATE TABLE "rst_floors" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"name" varchar(60) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rst_kitchen_item_sales" (
	"id" varchar(24) PRIMARY KEY,
	"ticket_item_id" varchar(24) NOT NULL,
	"sale_id" varchar(24) NOT NULL,
	"sale_line_id" varchar(24) NOT NULL,
	"qty" numeric(20,6) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_kitchen_item_sales_qty_check" CHECK ("qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "rst_kitchen_refires" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"ticket_id" varchar(24),
	"draft_id" varchar(24),
	"client_request_id" varchar(64),
	"reason" text NOT NULL,
	"note" varchar(200),
	"refired_by" varchar(24),
	"refired_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_kitchen_refires_reason_check" CHECK ("reason" in ('wrong', 'dropped', 'returned', 'cold', 'other'))
);
--> statement-breakpoint
CREATE TABLE "rst_kitchen_ticket_items" (
	"id" varchar(24) PRIMARY KEY,
	"ticket_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"draft_line_id" varchar(24),
	"sale_line_id" varchar(24),
	"name" text NOT NULL,
	"qty" numeric(20,6) NOT NULL,
	"modifiers" jsonb DEFAULT '[]' NOT NULL,
	"note" varchar(1000),
	"status" text DEFAULT 'new' NOT NULL,
	"product_id" varchar(24),
	"variant_id" varchar(24),
	"allergens" text[] DEFAULT '{}'::text[] NOT NULL,
	"dietary" text[] DEFAULT '{}'::text[] NOT NULL,
	"prep_instructions" varchar(200),
	"seat" smallint,
	"course" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_kitchen_ticket_items_seat_check" CHECK ("seat" is null or "seat" between 1 and 500),
	CONSTRAINT "rst_kitchen_ticket_items_course_check" CHECK ("course" is null or "course" between 1 and 10),
	CONSTRAINT "rst_kitchen_ticket_items_status_check" CHECK ("status" in ('new', 'ready', 'void')),
	CONSTRAINT "rst_kitchen_ticket_items_qty_check" CHECK ("qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "rst_kitchen_tickets" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"station_id" varchar(24) NOT NULL,
	"business_day" date NOT NULL,
	"number" integer NOT NULL,
	"kind" text DEFAULT 'order' NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"draft_id" varchar(24),
	"sale_id" varchar(24),
	"send_id" varchar(24),
	"priority" text DEFAULT 'normal' NOT NULL,
	"refire_id" varchar(24),
	"refire_reason" text,
	"refire_note" varchar(200),
	"label" varchar(60) NOT NULL,
	"fired_by" varchar(24),
	"fired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone,
	"preparing_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"served_at" timestamp with time zone,
	"print_status" text DEFAULT 'none' NOT NULL,
	"print_claimed_by" varchar(24),
	"print_claimed_at" timestamp with time zone,
	"printed_at" timestamp with time zone,
	"printed_by" varchar(24),
	"print_attempts" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_kitchen_tickets_print_status_check" CHECK ("print_status" in ('none', 'waiting', 'printed')),
	CONSTRAINT "rst_kitchen_tickets_printed_check" CHECK (("print_status" = 'printed') = ("printed_at" is not null)),
	CONSTRAINT "rst_kitchen_tickets_print_claim_check" CHECK (("print_claimed_by" is null) = ("print_claimed_at" is null)),
	CONSTRAINT "rst_kitchen_tickets_print_attempts_check" CHECK ("print_attempts" >= 0),
	CONSTRAINT "rst_kitchen_tickets_kind_check" CHECK ("kind" in ('order', 'void', 'refire')),
	CONSTRAINT "rst_kitchen_tickets_priority_check" CHECK ("priority" in ('normal', 'rush')),
	CONSTRAINT "rst_kitchen_tickets_refire_check" CHECK (("kind" = 'refire') = ("refire_id" is not null and "refire_reason" is not null)),
	CONSTRAINT "rst_kitchen_tickets_refire_reason_check" CHECK ("refire_reason" in ('wrong', 'dropped', 'returned', 'cold', 'other')),
	CONSTRAINT "rst_kitchen_tickets_status_check" CHECK ("status" in ('new', 'accepted', 'preparing', 'ready', 'served', 'void')),
	CONSTRAINT "rst_kitchen_tickets_source_check" CHECK ("draft_id" is not null or "sale_id" is not null),
	CONSTRAINT "rst_kitchen_tickets_number_check" CHECK ("number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "rst_modifier_groups" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(60) NOT NULL,
	"min_select" integer DEFAULT 0 NOT NULL,
	"max_select" integer,
	"position" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_modifier_groups_select_check" CHECK ("min_select" between 0 and 50 and ("max_select" is null or ("max_select" between 1 and 50 and "max_select" >= "min_select")))
);
--> statement-breakpoint
CREATE TABLE "rst_modifier_options" (
	"id" varchar(24) PRIMARY KEY,
	"group_id" varchar(24) NOT NULL,
	"name" varchar(60) NOT NULL,
	"price_delta" numeric(19,4) DEFAULT '0' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_modifier_options_price_delta_check" CHECK ("price_delta" between -1000000000 and 1000000000)
);
--> statement-breakpoint
CREATE TABLE "rst_product_modifier_groups" (
	"product_id" varchar(24),
	"group_id" varchar(24),
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_product_modifier_groups_pkey" PRIMARY KEY("product_id","group_id")
);
--> statement-breakpoint
CREATE TABLE "rst_qr_order_lines" (
	"id" varchar(24) PRIMARY KEY,
	"order_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"name" varchar(500) NOT NULL,
	"variant_label" varchar(500),
	"qty" numeric(20,6) NOT NULL,
	"unit_price" numeric(19,4) NOT NULL,
	"modifiers" jsonb DEFAULT '[]' NOT NULL,
	"note" varchar(200),
	"draft_line_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_qr_order_lines_qty_check" CHECK ("qty" > 0 and "qty" = trunc("qty") and "qty" <= 99),
	CONSTRAINT "rst_qr_order_lines_price_check" CHECK ("unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "rst_qr_orders" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"table_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"client_request_id" varchar(64) NOT NULL,
	"payload_digest" varchar(64) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"estimated_total" numeric(19,4) NOT NULL,
	"placed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" varchar(24),
	"decided_by_kind" text,
	"reject_reason" varchar(300),
	"tab_id" varchar(24),
	"send_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_qr_orders_status_check" CHECK ("status" in ('waiting', 'confirmed', 'rejected')),
	CONSTRAINT "rst_qr_orders_decided_check" CHECK (("status" = 'waiting') = ("decided_at" is null)),
	CONSTRAINT "rst_qr_orders_rejected_check" CHECK (("status" = 'rejected') = ("reject_reason" is not null)),
	CONSTRAINT "rst_qr_orders_confirmed_check" CHECK ("status" <> 'confirmed' or "tab_id" is not null),
	CONSTRAINT "rst_qr_orders_decided_by_kind_check" CHECK ("decided_by_kind" in ('member', 'operator', 'device', 'customer', 'api_key', 'webhook', 'system')),
	CONSTRAINT "rst_qr_orders_total_check" CHECK ("estimated_total" >= 0)
);
--> statement-breakpoint
CREATE TABLE "rst_sections" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"floor_id" varchar(24) NOT NULL,
	"name" varchar(60) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rst_sold_out" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"name" text NOT NULL,
	"until" timestamp with time zone NOT NULL,
	"ticket_id" varchar(24),
	"marked_by" varchar(24),
	"marked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cleared_by" varchar(24),
	"cleared_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_sold_out_until_check" CHECK ("until" > "marked_at")
);
--> statement-breakpoint
CREATE TABLE "rst_station_categories" (
	"station_id" varchar(24),
	"category_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_station_categories_pkey" PRIMARY KEY("station_id","category_id")
);
--> statement-breakpoint
CREATE TABLE "rst_stations" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"name" varchar(60) NOT NULL,
	"output" text DEFAULT 'screen' NOT NULL,
	"kind" text DEFAULT 'cooking' NOT NULL,
	"printer" jsonb,
	"is_default" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_stations_output_check" CHECK ("output" in ('screen', 'printer', 'both')),
	CONSTRAINT "rst_stations_kind_check" CHECK ("kind" in ('cooking', 'bar', 'packaging')),
	CONSTRAINT "rst_stations_printer_check" CHECK ("output" = 'screen' or "printer" is not null)
);
--> statement-breakpoint
CREATE TABLE "rst_tab_requests" (
	"client_request_id" varchar(64) PRIMARY KEY,
	"kind" text NOT NULL,
	"draft_id" varchar(24) NOT NULL,
	"register_id" varchar(24),
	"status" integer NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_tab_requests_kind_check" CHECK ("kind" in ('open', 'update', 'lines', 'change_line', 'void', 'send', 'transfer', 'merge', 'split', 'seats'))
);
--> statement-breakpoint
CREATE TABLE "rst_tab_sends" (
	"id" varchar(24) PRIMARY KEY,
	"draft_id" varchar(24) NOT NULL,
	"client_request_id" varchar(64),
	"version" integer NOT NULL,
	"sent_by" varchar(24),
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_tab_sends_version_check" CHECK ("version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "rst_table_calls" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"table_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"raised_at" timestamp with time zone DEFAULT now() NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_table_calls_kind_check" CHECK ("kind" in ('waiter', 'bill', 'paid')),
	CONSTRAINT "rst_table_calls_status_check" CHECK ("status" in ('open', 'acknowledged')),
	CONSTRAINT "rst_table_calls_acknowledged_check" CHECK (("status" = 'acknowledged') = ("acknowledged_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "rst_tables" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"floor_id" varchar(24) NOT NULL,
	"name" varchar(30) NOT NULL,
	"seats" integer DEFAULT 4 NOT NULL,
	"shape" text DEFAULT 'square' NOT NULL,
	"x" integer DEFAULT 0 NOT NULL,
	"y" integer DEFAULT 0 NOT NULL,
	"width" integer DEFAULT 2 NOT NULL,
	"height" integer DEFAULT 2 NOT NULL,
	"rotation" integer DEFAULT 0 NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"needs_merge" boolean DEFAULT false NOT NULL,
	"blocked_reason" varchar(120),
	"blocked_until" timestamp with time zone,
	"booking_version" integer DEFAULT 0 NOT NULL,
	"needs_clearing_since" timestamp with time zone,
	"qr_token" varchar(40),
	"qr_rotated_at" timestamp with time zone,
	"section_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_tables_shape_check" CHECK ("shape" in ('square', 'round', 'rectangle')),
	CONSTRAINT "rst_tables_seats_check" CHECK ("seats" between 1 and 100),
	CONSTRAINT "rst_tables_place_check" CHECK ("x" between 0 and 1000 and "y" between 0 and 1000 and "width" between 1 and 100 and "height" between 1 and 100),
	CONSTRAINT "rst_tables_rotation_check" CHECK ("rotation" >= 0 and "rotation" < 360)
);
--> statement-breakpoint
CREATE TABLE "rst_tabs" (
	"draft_id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"table_id" varchar(24),
	"label" varchar(60) NOT NULL,
	"guests" integer,
	"server_id" varchar(24),
	"service_charge_waived" boolean DEFAULT false NOT NULL,
	"owner_register_id" varchar(24),
	"service_charge_waived_by" varchar(24),
	"service_charge_waived_at" timestamp with time zone,
	"fees_waived" boolean DEFAULT false NOT NULL,
	"fees_waived_by" varchar(24),
	"fees_waived_at" timestamp with time zone,
	"section_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_tabs_guests_check" CHECK ("guests" is null or "guests" between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "modifiers" jsonb;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "draft_line_id" varchar(24);--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "draft_id" varchar(24);--> statement-breakpoint
CREATE UNIQUE INDEX "sale_draft_lines_draft_position_key" ON "sale_draft_lines" ("draft_id","position");--> statement-breakpoint
CREATE INDEX "sale_draft_lines_product_idx" ON "sale_draft_lines" ("product_id");--> statement-breakpoint
CREATE INDEX "sale_draft_lines_kitchen_line_idx" ON "sale_draft_lines" ((coalesce("extensions" ->> 'kitchenLineId', "id"::text)));--> statement-breakpoint
CREATE INDEX "sale_drafts_location_status_idx" ON "sale_drafts" ("location_id","status","created_at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "sale_drafts_park_code_key" ON "sale_drafts" ("location_id","code_day","code") WHERE "code" is not null;--> statement-breakpoint
CREATE INDEX "sale_drafts_customer_idx" ON "sale_drafts" ("customer_id") WHERE "customer_id" is not null;--> statement-breakpoint
CREATE INDEX "sale_drafts_expires_at_idx" ON "sale_drafts" ("expires_at") WHERE "status" = 'open' and "expires_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sale_drafts_source_external_ref_key" ON "sale_drafts" ("source","external_ref") WHERE "external_ref" is not null;--> statement-breakpoint
CREATE INDEX "sale_lines_draft_line_idx" ON "sale_lines" ("draft_line_id") WHERE "draft_line_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sales_draft_id_key" ON "sales" ("draft_id") WHERE "draft_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "rst_floors_location_name_key" ON "rst_floors" ("location_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "rst_floors_id_location_key" ON "rst_floors" ("id","location_id");--> statement-breakpoint
CREATE INDEX "rst_floors_location_position_idx" ON "rst_floors" ("location_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_kitchen_item_sales_item_line_key" ON "rst_kitchen_item_sales" ("ticket_item_id","sale_line_id");--> statement-breakpoint
CREATE INDEX "rst_kitchen_item_sales_sale_idx" ON "rst_kitchen_item_sales" ("sale_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_kitchen_refires_request_key" ON "rst_kitchen_refires" ("client_request_id") WHERE "client_request_id" is not null;--> statement-breakpoint
CREATE INDEX "rst_kitchen_refires_location_at_idx" ON "rst_kitchen_refires" ("location_id","refired_at");--> statement-breakpoint
CREATE INDEX "rst_kitchen_ticket_items_ticket_idx" ON "rst_kitchen_ticket_items" ("ticket_id","position");--> statement-breakpoint
CREATE INDEX "rst_kitchen_ticket_items_draft_line_idx" ON "rst_kitchen_ticket_items" ("draft_line_id") WHERE "draft_line_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "rst_kitchen_tickets_number_key" ON "rst_kitchen_tickets" ("location_id","business_day","number","station_id");--> statement-breakpoint
CREATE INDEX "rst_kitchen_tickets_print_queue_idx" ON "rst_kitchen_tickets" ("location_id","fired_at") WHERE "print_status" = 'waiting';--> statement-breakpoint
CREATE INDEX "rst_kitchen_tickets_board_idx" ON "rst_kitchen_tickets" ("station_id","status","fired_at");--> statement-breakpoint
CREATE INDEX "rst_kitchen_tickets_draft_idx" ON "rst_kitchen_tickets" ("draft_id") WHERE "draft_id" is not null;--> statement-breakpoint
CREATE INDEX "rst_kitchen_tickets_sale_idx" ON "rst_kitchen_tickets" ("sale_id") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE INDEX "rst_kitchen_tickets_send_idx" ON "rst_kitchen_tickets" ("send_id") WHERE "send_id" is not null;--> statement-breakpoint
CREATE INDEX "rst_kitchen_tickets_refire_idx" ON "rst_kitchen_tickets" ("refire_id") WHERE "refire_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "rst_modifier_groups_name_key" ON "rst_modifier_groups" (lower("name"));--> statement-breakpoint
CREATE INDEX "rst_modifier_groups_position_idx" ON "rst_modifier_groups" ("position","id");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_modifier_options_group_name_key" ON "rst_modifier_options" ("group_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "rst_modifier_options_group_default_key" ON "rst_modifier_options" ("group_id") WHERE "is_default";--> statement-breakpoint
CREATE INDEX "rst_modifier_options_group_position_idx" ON "rst_modifier_options" ("group_id","position");--> statement-breakpoint
CREATE INDEX "rst_product_modifier_groups_group_idx" ON "rst_product_modifier_groups" ("group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_qr_order_lines_position_key" ON "rst_qr_order_lines" ("order_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_qr_orders_request_key" ON "rst_qr_orders" ("table_id","client_request_id");--> statement-breakpoint
CREATE INDEX "rst_qr_orders_location_status_idx" ON "rst_qr_orders" ("location_id","status","placed_at");--> statement-breakpoint
CREATE INDEX "rst_qr_orders_table_status_idx" ON "rst_qr_orders" ("table_id","status","placed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_sections_floor_name_key" ON "rst_sections" ("floor_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "rst_sections_id_floor_key" ON "rst_sections" ("id","floor_id");--> statement-breakpoint
CREATE INDEX "rst_sections_location_position_idx" ON "rst_sections" ("location_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_sold_out_open_key" ON "rst_sold_out" ("location_id","product_id",coalesce("variant_id", '')) WHERE "cleared_at" is null;--> statement-breakpoint
CREATE INDEX "rst_sold_out_location_until_idx" ON "rst_sold_out" ("location_id","until") WHERE "cleared_at" is null;--> statement-breakpoint
CREATE INDEX "rst_sold_out_updated_at_idx" ON "rst_sold_out" ("updated_at","id");--> statement-breakpoint
CREATE INDEX "rst_station_categories_category_idx" ON "rst_station_categories" ("category_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_stations_location_name_key" ON "rst_stations" ("location_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "rst_stations_location_default_key" ON "rst_stations" ("location_id") WHERE "is_default" and "is_active";--> statement-breakpoint
CREATE INDEX "rst_stations_location_position_idx" ON "rst_stations" ("location_id","position");--> statement-breakpoint
CREATE INDEX "rst_tab_requests_draft_idx" ON "rst_tab_requests" ("draft_id");--> statement-breakpoint
CREATE INDEX "rst_tab_requests_created_at_idx" ON "rst_tab_requests" ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_tab_sends_request_key" ON "rst_tab_sends" ("draft_id","client_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_table_calls_open_key" ON "rst_table_calls" ("table_id","kind") WHERE "status" = 'open';--> statement-breakpoint
CREATE INDEX "rst_table_calls_location_status_idx" ON "rst_table_calls" ("location_id","status","raised_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rst_tables_location_name_key" ON "rst_tables" ("location_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "rst_tables_qr_token_key" ON "rst_tables" ("qr_token") WHERE "qr_token" is not null;--> statement-breakpoint
CREATE INDEX "rst_tables_floor_position_idx" ON "rst_tables" ("floor_id","position");--> statement-breakpoint
CREATE INDEX "rst_tables_section_idx" ON "rst_tables" ("section_id") WHERE "section_id" is not null;--> statement-breakpoint
CREATE INDEX "rst_tabs_location_table_idx" ON "rst_tabs" ("location_id","table_id");--> statement-breakpoint
ALTER TABLE "sale_draft_lines" ADD CONSTRAINT "sale_draft_lines_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "sale_drafts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sale_draft_lines" ADD CONSTRAINT "sale_draft_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "sale_draft_lines" ADD CONSTRAINT "sale_draft_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "sale_drafts" ADD CONSTRAINT "sale_drafts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "sale_drafts" ADD CONSTRAINT "sale_drafts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "sale_drafts" ADD CONSTRAINT "sale_drafts_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_draft_line_id_fkey" FOREIGN KEY ("draft_line_id") REFERENCES "sale_draft_lines"("id");--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "sale_drafts"("id");--> statement-breakpoint
ALTER TABLE "rst_change_counters" ADD CONSTRAINT "rst_change_counters_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "rst_floors" ADD CONSTRAINT "rst_floors_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_item_sales" ADD CONSTRAINT "rst_kitchen_item_sales_ticket_item_id_fkey" FOREIGN KEY ("ticket_item_id") REFERENCES "rst_kitchen_ticket_items"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_item_sales" ADD CONSTRAINT "rst_kitchen_item_sales_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_item_sales" ADD CONSTRAINT "rst_kitchen_item_sales_sale_line_id_fkey" FOREIGN KEY ("sale_line_id") REFERENCES "sale_lines"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_refires" ADD CONSTRAINT "rst_kitchen_refires_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_refires" ADD CONSTRAINT "rst_kitchen_refires_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "rst_kitchen_tickets"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_refires" ADD CONSTRAINT "rst_kitchen_refires_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "sale_drafts"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_refires" ADD CONSTRAINT "rst_kitchen_refires_refired_by_fkey" FOREIGN KEY ("refired_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_ticket_items" ADD CONSTRAINT "rst_kitchen_ticket_items_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "rst_kitchen_tickets"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_ticket_items" ADD CONSTRAINT "rst_kitchen_ticket_items_draft_line_id_fkey" FOREIGN KEY ("draft_line_id") REFERENCES "sale_draft_lines"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_tickets" ADD CONSTRAINT "rst_kitchen_tickets_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_tickets" ADD CONSTRAINT "rst_kitchen_tickets_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "rst_stations"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_tickets" ADD CONSTRAINT "rst_kitchen_tickets_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "sale_drafts"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_tickets" ADD CONSTRAINT "rst_kitchen_tickets_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_tickets" ADD CONSTRAINT "rst_kitchen_tickets_send_id_fkey" FOREIGN KEY ("send_id") REFERENCES "rst_tab_sends"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_tickets" ADD CONSTRAINT "rst_kitchen_tickets_refire_id_fkey" FOREIGN KEY ("refire_id") REFERENCES "rst_kitchen_refires"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_tickets" ADD CONSTRAINT "rst_kitchen_tickets_print_claimed_by_fkey" FOREIGN KEY ("print_claimed_by") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_tickets" ADD CONSTRAINT "rst_kitchen_tickets_printed_by_fkey" FOREIGN KEY ("printed_by") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "rst_modifier_options" ADD CONSTRAINT "rst_modifier_options_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "rst_modifier_groups"("id");--> statement-breakpoint
ALTER TABLE "rst_product_modifier_groups" ADD CONSTRAINT "rst_product_modifier_groups_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "rst_product_modifier_groups" ADD CONSTRAINT "rst_product_modifier_groups_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "rst_modifier_groups"("id");--> statement-breakpoint
ALTER TABLE "rst_qr_order_lines" ADD CONSTRAINT "rst_qr_order_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "rst_qr_orders"("id");--> statement-breakpoint
ALTER TABLE "rst_qr_order_lines" ADD CONSTRAINT "rst_qr_order_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "rst_qr_order_lines" ADD CONSTRAINT "rst_qr_order_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "rst_qr_order_lines" ADD CONSTRAINT "rst_qr_order_lines_draft_line_id_fkey" FOREIGN KEY ("draft_line_id") REFERENCES "sale_draft_lines"("id");--> statement-breakpoint
ALTER TABLE "rst_qr_orders" ADD CONSTRAINT "rst_qr_orders_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_qr_orders" ADD CONSTRAINT "rst_qr_orders_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "rst_tables"("id");--> statement-breakpoint
ALTER TABLE "rst_qr_orders" ADD CONSTRAINT "rst_qr_orders_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "rst_qr_orders" ADD CONSTRAINT "rst_qr_orders_tab_id_fkey" FOREIGN KEY ("tab_id") REFERENCES "sale_drafts"("id");--> statement-breakpoint
ALTER TABLE "rst_qr_orders" ADD CONSTRAINT "rst_qr_orders_send_id_fkey" FOREIGN KEY ("send_id") REFERENCES "rst_tab_sends"("id");--> statement-breakpoint
ALTER TABLE "rst_sections" ADD CONSTRAINT "rst_sections_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_sections" ADD CONSTRAINT "rst_sections_floor_id_location_id_fkey" FOREIGN KEY ("floor_id","location_id") REFERENCES "rst_floors"("id","location_id");--> statement-breakpoint
ALTER TABLE "rst_sold_out" ADD CONSTRAINT "rst_sold_out_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_sold_out" ADD CONSTRAINT "rst_sold_out_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "rst_sold_out" ADD CONSTRAINT "rst_sold_out_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "rst_sold_out" ADD CONSTRAINT "rst_sold_out_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "rst_kitchen_tickets"("id");--> statement-breakpoint
ALTER TABLE "rst_sold_out" ADD CONSTRAINT "rst_sold_out_marked_by_fkey" FOREIGN KEY ("marked_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "rst_sold_out" ADD CONSTRAINT "rst_sold_out_cleared_by_fkey" FOREIGN KEY ("cleared_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "rst_station_categories" ADD CONSTRAINT "rst_station_categories_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "rst_stations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "rst_station_categories" ADD CONSTRAINT "rst_station_categories_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "rst_stations" ADD CONSTRAINT "rst_stations_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_tab_requests" ADD CONSTRAINT "rst_tab_requests_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "rst_tabs"("draft_id");--> statement-breakpoint
ALTER TABLE "rst_tab_requests" ADD CONSTRAINT "rst_tab_requests_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "rst_tab_sends" ADD CONSTRAINT "rst_tab_sends_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "sale_drafts"("id");--> statement-breakpoint
ALTER TABLE "rst_table_calls" ADD CONSTRAINT "rst_table_calls_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_table_calls" ADD CONSTRAINT "rst_table_calls_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "rst_tables"("id");--> statement-breakpoint
ALTER TABLE "rst_table_calls" ADD CONSTRAINT "rst_table_calls_acknowledged_by_fkey" FOREIGN KEY ("acknowledged_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "rst_tables" ADD CONSTRAINT "rst_tables_floor_id_location_id_fkey" FOREIGN KEY ("floor_id","location_id") REFERENCES "rst_floors"("id","location_id");--> statement-breakpoint
ALTER TABLE "rst_tables" ADD CONSTRAINT "rst_tables_section_id_floor_id_fkey" FOREIGN KEY ("section_id","floor_id") REFERENCES "rst_sections"("id","floor_id");--> statement-breakpoint
ALTER TABLE "rst_tabs" ADD CONSTRAINT "rst_tabs_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "sale_drafts"("id");--> statement-breakpoint
ALTER TABLE "rst_tabs" ADD CONSTRAINT "rst_tabs_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_tabs" ADD CONSTRAINT "rst_tabs_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "rst_tables"("id");--> statement-breakpoint
ALTER TABLE "rst_tabs" ADD CONSTRAINT "rst_tabs_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "rst_tabs" ADD CONSTRAINT "rst_tabs_owner_register_id_fkey" FOREIGN KEY ("owner_register_id") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "rst_tabs" ADD CONSTRAINT "rst_tabs_service_charge_waived_by_fkey" FOREIGN KEY ("service_charge_waived_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "rst_tabs" ADD CONSTRAINT "rst_tabs_fees_waived_by_fkey" FOREIGN KEY ("fees_waived_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "rst_tabs" ADD CONSTRAINT "rst_tabs_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "rst_sections"("id");