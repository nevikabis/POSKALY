CREATE TABLE "price_list_assignments" (
	"id" varchar(24) PRIMARY KEY,
	"price_list_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"target" varchar(64) NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"assigned_by" varchar(24),
	"removed_at" timestamp with time zone,
	"removed_by" varchar(24),
	CONSTRAINT "price_list_assignments_kind_check" CHECK ("kind" in ('customer', 'group', 'channel', 'branch')),
	CONSTRAINT "price_list_assignments_target_check" CHECK (btrim("target") <> ''),
	CONSTRAINT "price_list_assignments_removed_check" CHECK ("removed_by" is null or "removed_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "price_list_items" (
	"id" varchar(24) PRIMARY KEY,
	"price_list_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"min_qty" numeric(20,6) DEFAULT '1' NOT NULL,
	"price" numeric(19,4),
	"percent_off" numeric(9,4),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_list_items_price_check" CHECK (("price" is null) <> ("percent_off" is null) and ("price" is null or "price" >= 0)),
	CONSTRAINT "price_list_items_percent_check" CHECK ("percent_off" is null or ("percent_off" > 0 and "percent_off" <= 100)),
	CONSTRAINT "price_list_items_min_qty_check" CHECK ("min_qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "price_lists" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"kind" text DEFAULT 'retail' NOT NULL,
	"currency" varchar(3) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"valid_from" date,
	"valid_to" date,
	"windows" jsonb DEFAULT '[]' NOT NULL,
	"rule_percent_off" numeric(9,4),
	"round_to" numeric(19,4),
	"notes" varchar(1000),
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" varchar(24),
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_lists_kind_check" CHECK ("kind" in ('retail', 'wholesale', 'member', 'branch', 'promotion', 'currency')),
	CONSTRAINT "price_lists_status_check" CHECK ("status" in ('active', 'off')),
	CONSTRAINT "price_lists_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "price_lists_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "price_lists_dates_check" CHECK ("valid_to" is null or "valid_from" is null or "valid_to" >= "valid_from"),
	CONSTRAINT "price_lists_windows_check" CHECK (jsonb_typeof("windows") = 'array'),
	CONSTRAINT "price_lists_rule_check" CHECK ("rule_percent_off" is null or ("rule_percent_off" >= 0 and "rule_percent_off" <= 100)),
	CONSTRAINT "price_lists_round_to_check" CHECK ("round_to" is null or "round_to" > 0),
	CONSTRAINT "price_lists_version_check" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_items" (
	"id" varchar(24) PRIMARY KEY,
	"supplier_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"supplier_sku" varchar(80),
	"pack_qty" numeric(20,6) DEFAULT '1' NOT NULL,
	"pack_label" varchar(40),
	"cost" numeric(21,6) DEFAULT '0' NOT NULL,
	"currency" varchar(3),
	"breaks" jsonb DEFAULT '[]' NOT NULL,
	"min_order_qty" numeric(20,6),
	"lead_days" integer,
	"is_preferred" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_bought_at" timestamp with time zone,
	"created_by" varchar(24),
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_items_pack_qty_check" CHECK ("pack_qty" > 0),
	CONSTRAINT "supplier_items_cost_check" CHECK ("cost" >= 0),
	CONSTRAINT "supplier_items_currency_check" CHECK ("currency" is null or "currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "supplier_items_breaks_check" CHECK (jsonb_typeof("breaks") = 'array'),
	CONSTRAINT "supplier_items_min_order_check" CHECK ("min_order_qty" is null or "min_order_qty" > 0),
	CONSTRAINT "supplier_items_lead_days_check" CHECK ("lead_days" is null or "lead_days" between 0 and 3650),
	CONSTRAINT "supplier_items_preferred_check" CHECK (not "is_preferred" or "is_active")
);
--> statement-breakpoint
CREATE TABLE "price_floors" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"location_id" varchar(24),
	"min_price" numeric(19,4) NOT NULL,
	"note" varchar(200),
	"status" text DEFAULT 'active' NOT NULL,
	"set_by" varchar(24),
	"voided_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_floors_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "price_floors_min_price_check" CHECK ("min_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_reservations" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"qty" numeric(20,6) NOT NULL,
	"holder_kind" text NOT NULL,
	"holder_id" varchar(24) NOT NULL,
	"expires_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_reservations_qty_check" CHECK ("qty" > 0),
	CONSTRAINT "stock_reservations_holder_kind_check" CHECK ("holder_kind" in ('sale_draft', 'transfer', 'manual', 'warranty_claim', 'installment_contract', 'service_job', 'sales_order'))
);
--> statement-breakpoint
CREATE TABLE "deliveries" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"order_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"from_location_id" varchar(24) NOT NULL,
	"method" text DEFAULT 'pickup' NOT NULL,
	"delivery_on" date,
	"driver_id" varchar(24),
	"note" text,
	"closes_order" boolean DEFAULT false NOT NULL,
	"stock_key" varchar(100),
	"received_by" varchar(200),
	"signature" text,
	"proof_files" jsonb DEFAULT '[]' NOT NULL,
	"proof_note" text,
	"invoice_sale_id" varchar(24),
	"events" jsonb DEFAULT '[]' NOT NULL,
	"request_key" varchar(100),
	"created_by" varchar(24),
	"dispatched_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deliveries_status_check" CHECK ("status" in ('ready', 'on_the_way', 'delivered', 'cancelled')),
	CONSTRAINT "deliveries_method_check" CHECK ("method" in ('pickup', 'own', 'courier')),
	CONSTRAINT "deliveries_proof_files_check" CHECK (jsonb_typeof("proof_files") = 'array'),
	CONSTRAINT "deliveries_events_check" CHECK (jsonb_typeof("events") = 'array')
);
--> statement-breakpoint
CREATE TABLE "delivery_lines" (
	"id" varchar(24) PRIMARY KEY,
	"delivery_id" varchar(24) NOT NULL,
	"order_line_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"qty" numeric(20,6) NOT NULL,
	"bin" varchar(40),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_lines_qty_check" CHECK ("qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "sales_order_lines" (
	"id" varchar(24) PRIMARY KEY,
	"order_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"name" text NOT NULL,
	"sku" text,
	"qty" numeric(20,6) NOT NULL,
	"qty_delivered" numeric(20,6) DEFAULT '0' NOT NULL,
	"qty_invoiced" numeric(20,6) DEFAULT '0' NOT NULL,
	"unit_price" numeric(19,4) NOT NULL,
	"price_source" text DEFAULT 'catalogue' NOT NULL,
	"line_discount" jsonb,
	"tax_group" jsonb,
	"tax_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_order_lines_qty_check" CHECK ("qty" > 0),
	CONSTRAINT "sales_order_lines_delivered_check" CHECK ("qty_delivered" >= 0 and "qty_delivered" <= "qty"),
	CONSTRAINT "sales_order_lines_invoiced_check" CHECK ("qty_invoiced" >= 0 and "qty_invoiced" <= "qty_delivered"),
	CONSTRAINT "sales_order_lines_price_check" CHECK ("unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sales_orders" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"ship_from_location_id" varchar(24),
	"customer_id" varchar(24) NOT NULL,
	"contact_id" varchar(24),
	"customer_po" varchar(40),
	"delivery_address" text,
	"promised_on" date,
	"invoice_mode" text DEFAULT 'per_delivery' NOT NULL,
	"reserve_stock" boolean DEFAULT true NOT NULL,
	"quotation_id" varchar(24),
	"account_rep_id" varchar(24),
	"currency" varchar(3) NOT NULL,
	"prices_include_tax" boolean DEFAULT false NOT NULL,
	"subtotal" numeric(19,4) DEFAULT '0' NOT NULL,
	"discount_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"tax_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"total" numeric(19,4) DEFAULT '0' NOT NULL,
	"tax_exemption" jsonb,
	"note" text,
	"internal_note" text,
	"events" jsonb DEFAULT '[]' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"request_key" varchar(100),
	"created_by" varchar(24),
	"confirmed_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_orders_status_check" CHECK ("status" in ('draft', 'confirmed', 'partly_delivered', 'delivered', 'closed', 'cancelled')),
	CONSTRAINT "sales_orders_invoice_mode_check" CHECK ("invoice_mode" in ('per_delivery', 'at_end')),
	CONSTRAINT "sales_orders_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "sales_orders_totals_check" CHECK ("subtotal" >= 0 and "discount_total" >= 0 and "tax_total" >= 0 and "total" >= 0),
	CONSTRAINT "sales_orders_events_check" CHECK (jsonb_typeof("events") = 'array'),
	CONSTRAINT "sales_orders_version_check" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE TABLE "cost_centres" (
	"id" varchar(24) PRIMARY KEY,
	"code" varchar(20) NOT NULL,
	"name" varchar(120) NOT NULL,
	"parent_id" varchar(24),
	"is_active" boolean DEFAULT true NOT NULL,
	"description" varchar(500),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cost_centres_parent_check" CHECK ("parent_id" is null or "parent_id" <> "id")
);
--> statement-breakpoint
CREATE TABLE "customer_projects" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"name" varchar(200) NOT NULL,
	"site_address" varchar(500),
	"status" text DEFAULT 'open' NOT NULL,
	"budget" numeric(19,4),
	"start_on" date,
	"end_on" date,
	"cost_centre_id" varchar(24),
	"note" varchar(1000),
	"created_by" varchar(24),
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_projects_status_check" CHECK ("status" in ('open', 'completed', 'closed', 'cancelled')),
	CONSTRAINT "customer_projects_budget_check" CHECK ("budget" is null or "budget" >= 0),
	CONSTRAINT "customer_projects_days_check" CHECK ("end_on" is null or "start_on" is null or "end_on" >= "start_on")
);
--> statement-breakpoint
CREATE TABLE "cut_jobs" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"status" text DEFAULT 'done' NOT NULL,
	"piece_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"start_length" numeric(20,6) NOT NULL,
	"cuts" jsonb NOT NULL,
	"cut_total" numeric(20,6) NOT NULL,
	"saw_loss" numeric(20,6) DEFAULT '0' NOT NULL,
	"wastage" numeric(20,6) DEFAULT '0' NOT NULL,
	"remnant" numeric(20,6) DEFAULT '0' NOT NULL,
	"remnant_piece_id" varchar(24),
	"cutting_fee" numeric(19,4) DEFAULT '0' NOT NULL,
	"sale_id" varchar(24),
	"note" varchar(500),
	"stock_key" varchar(100),
	"request_key" varchar(100),
	"created_by" varchar(24),
	"reversed_at" timestamp with time zone,
	"reversed_by" varchar(24),
	"reverse_reason" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cut_jobs_status_check" CHECK ("status" in ('done', 'reversed')),
	CONSTRAINT "cut_jobs_cuts_check" CHECK (jsonb_typeof("cuts") = 'array' and jsonb_array_length("cuts") between 1 and 50),
	CONSTRAINT "cut_jobs_amounts_check" CHECK ("start_length" > 0 and "cut_total" > 0 and "saw_loss" >= 0 and "wastage" >= 0 and "remnant" >= 0 and "cutting_fee" >= 0),
	CONSTRAINT "cut_jobs_balance_check" CHECK ("start_length" = "cut_total" + "saw_loss" + "wastage" + "remnant")
);
--> statement-breakpoint
CREATE TABLE "delivery_vehicle_assignments" (
	"id" varchar(24) PRIMARY KEY,
	"delivery_id" varchar(24) NOT NULL,
	"vehicle_id" varchar(24) NOT NULL,
	"driver_id" varchar(24),
	"load_kg" numeric(20,6),
	"status" text DEFAULT 'assigned' NOT NULL,
	"assigned_by" varchar(24),
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_vehicle_assignments_status_check" CHECK ("status" in ('assigned', 'released')),
	CONSTRAINT "delivery_vehicle_assignments_load_check" CHECK ("load_kg" is null or "load_kg" >= 0)
);
--> statement-breakpoint
CREATE TABLE "delivery_vehicles" (
	"id" varchar(24) PRIMARY KEY,
	"registration" varchar(40) NOT NULL,
	"name" varchar(120),
	"capacity_kg" numeric(20,6),
	"status" text DEFAULT 'active' NOT NULL,
	"default_driver_id" varchar(24),
	"note" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_vehicles_status_check" CHECK ("status" in ('active', 'maintenance', 'retired')),
	CONSTRAINT "delivery_vehicles_capacity_check" CHECK ("capacity_kg" is null or "capacity_kg" > 0)
);
--> statement-breakpoint
CREATE TABLE "invoice_charges" (
	"id" varchar(24) PRIMARY KEY,
	"doc_kind" text NOT NULL,
	"doc_id" varchar(24) NOT NULL,
	"sale_line_id" varchar(24),
	"code" text NOT NULL,
	"label" varchar(200) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"tax_rate" numeric(9,4),
	"tax" numeric(19,4) DEFAULT '0' NOT NULL,
	"total" numeric(19,4) NOT NULL,
	"cut_job_id" varchar(24),
	"status" text DEFAULT 'active' NOT NULL,
	"note" varchar(500),
	"created_by" varchar(24),
	"voided_at" timestamp with time zone,
	"voided_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_charges_doc_kind_check" CHECK ("doc_kind" in ('sale', 'quotation', 'sales_order')),
	CONSTRAINT "invoice_charges_code_check" CHECK ("code" in ('transport', 'loading', 'cutting', 'other')),
	CONSTRAINT "invoice_charges_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "invoice_charges_amounts_check" CHECK ("amount" >= 0 and "tax" >= 0 and "total" >= 0),
	CONSTRAINT "invoice_charges_sale_line_check" CHECK (("doc_kind" = 'sale') = ("sale_line_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "max_stock_levels" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"max_qty" numeric(20,6) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "max_stock_levels_item_key" UNIQUE NULLS NOT DISTINCT("product_id","variant_id","location_id"),
	CONSTRAINT "max_stock_levels_qty_check" CHECK ("max_qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "overstock_alerts" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"on_hand" numeric(20,6) NOT NULL,
	"max_qty" numeric(20,6) NOT NULL,
	"movement_kind" varchar(40) NOT NULL,
	"movement_id" varchar(24),
	"status" text DEFAULT 'open' NOT NULL,
	"seen_at" timestamp with time zone,
	"seen_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "overstock_alerts_day_key" UNIQUE NULLS NOT DISTINCT("product_id","variant_id","location_id","day"),
	CONSTRAINT "overstock_alerts_status_check" CHECK ("status" in ('open', 'seen')),
	CONSTRAINT "overstock_alerts_qty_check" CHECK ("on_hand" > "max_qty")
);
--> statement-breakpoint
CREATE TABLE "project_costs" (
	"id" varchar(24) PRIMARY KEY,
	"project_id" varchar(24) NOT NULL,
	"kind" text DEFAULT 'other' NOT NULL,
	"day" date NOT NULL,
	"description" varchar(300) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" varchar(24),
	"voided_at" timestamp with time zone,
	"voided_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_costs_kind_check" CHECK ("kind" in ('material', 'labour', 'transport', 'equipment', 'other')),
	CONSTRAINT "project_costs_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "project_costs_amount_check" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "project_links" (
	"id" varchar(24) PRIMARY KEY,
	"project_id" varchar(24) NOT NULL,
	"doc_kind" text NOT NULL,
	"doc_id" varchar(24) NOT NULL,
	"linked_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_links_doc_kind_check" CHECK ("doc_kind" in ('quotation', 'sales_order', 'delivery', 'sale', 'payment'))
);
--> statement-breakpoint
CREATE TABLE "stock_pieces" (
	"id" varchar(24) PRIMARY KEY,
	"code" varchar(40) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"length" numeric(20,6) NOT NULL,
	"status" text DEFAULT 'in_stock' NOT NULL,
	"source" text DEFAULT 'registered' NOT NULL,
	"parent_piece_id" varchar(24),
	"cut_job_id" varchar(24),
	"sale_id" varchar(24),
	"sale_line_id" varchar(24),
	"return_id" varchar(24),
	"bin" varchar(40),
	"note" varchar(500),
	"created_by" varchar(24),
	"sold_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_pieces_status_check" CHECK ("status" in ('in_stock', 'cut', 'sold', 'scrapped', 'void')),
	CONSTRAINT "stock_pieces_source_check" CHECK ("source" in ('registered', 'cut', 'remnant', 'return')),
	CONSTRAINT "stock_pieces_length_check" CHECK ("length" > 0),
	CONSTRAINT "stock_pieces_parent_check" CHECK ("parent_piece_id" is null or "parent_piece_id" <> "id"),
	CONSTRAINT "stock_pieces_sold_check" CHECK ("status" <> 'sold' or "sale_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "weigh_slips" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"sale_id" varchar(24) NOT NULL,
	"sale_line_id" varchar(24) NOT NULL,
	"product_id" varchar(24),
	"item_name" varchar(500) NOT NULL,
	"unit_symbol" varchar(40) NOT NULL,
	"quoted_qty" numeric(20,6),
	"gross_qty" numeric(20,6) NOT NULL,
	"tare_qty" numeric(20,6) DEFAULT '0' NOT NULL,
	"net_qty" numeric(20,6) NOT NULL,
	"unit_price" numeric(21,6) NOT NULL,
	"quoted_amount" numeric(19,4),
	"actual_amount" numeric(19,4) NOT NULL,
	"vehicle_id" varchar(24),
	"vehicle_number" varchar(40),
	"delivery_id" varchar(24),
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"print_count" integer DEFAULT 0 NOT NULL,
	"last_printed_at" timestamp with time zone,
	"issued_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "weigh_slips_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "weigh_slips_weights_check" CHECK ("gross_qty" > 0 and "tare_qty" >= 0 and "tare_qty" < "gross_qty" and "net_qty" = "gross_qty" - "tare_qty"),
	CONSTRAINT "weigh_slips_quoted_check" CHECK (("quoted_qty" is null) = ("quoted_amount" is null) and ("quoted_qty" is null or "quoted_qty" > 0)),
	CONSTRAINT "weigh_slips_print_count_check" CHECK ("print_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "auto_parts_settings" (
	"id" varchar(24) PRIMARY KEY,
	"key" varchar(16) DEFAULT 'default' NOT NULL,
	"core_return_days" smallint DEFAULT 30 NOT NULL,
	"reminders_on" boolean DEFAULT true NOT NULL,
	"reminder_lead_days" smallint DEFAULT 7 NOT NULL,
	"reminder_lead_km" integer DEFAULT 300 NOT NULL,
	"service_every_km" integer DEFAULT 3000 NOT NULL,
	"service_every_days" integer DEFAULT 90 NOT NULL,
	"km_per_day" integer DEFAULT 30 NOT NULL,
	"reminder_template" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auto_parts_settings_values_check" CHECK ("core_return_days" between 1 and 365 and "reminder_lead_days" between 0 and 60 and "reminder_lead_km" between 0 and 100000 and "service_every_km" between 1 and 1000000 and "service_every_days" between 1 and 3650 and "km_per_day" between 1 and 2000)
);
--> statement-breakpoint
CREATE TABLE "core_charge_rules" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"return_days" smallint DEFAULT 30 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "core_charge_rules_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "core_charge_rules_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "core_charge_rules_days_check" CHECK ("return_days" between 1 and 365)
);
--> statement-breakpoint
CREATE TABLE "core_deposit_events" (
	"id" varchar(24) PRIMARY KEY,
	"deposit_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"qty" numeric(20,6) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"method" varchar(30),
	"location_id" varchar(24) NOT NULL,
	"register_session_id" varchar(24),
	"actor_id" varchar(24),
	"note" varchar(300),
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "core_deposit_events_kind_check" CHECK ("kind" in ('charge', 'refund', 'forfeit')),
	CONSTRAINT "core_deposit_events_amount_check" CHECK ("qty" >= 0 and "amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "core_deposits" (
	"id" varchar(24) PRIMARY KEY,
	"sale_id" varchar(24) NOT NULL,
	"sale_number" varchar(40) NOT NULL,
	"sale_line_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"item_name" varchar(400) NOT NULL,
	"customer_id" varchar(24),
	"customer_name" varchar(200),
	"customer_vehicle_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"qty" numeric(20,6) NOT NULL,
	"unit_amount" numeric(19,4) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"method" varchar(30) NOT NULL,
	"due_on" date NOT NULL,
	"status" text DEFAULT 'outstanding' NOT NULL,
	"returned_qty" numeric(20,6) DEFAULT '0' NOT NULL,
	"refunded_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"forfeited_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"settled_at" timestamp with time zone,
	"note" varchar(500),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "core_deposits_status_check" CHECK ("status" in ('outstanding', 'returned', 'forfeited', 'void')),
	CONSTRAINT "core_deposits_amounts_check" CHECK ("qty" > 0 and "unit_amount" > 0 and "amount" > 0 and "refunded_amount" >= 0 and "forfeited_amount" >= 0 and "refunded_amount" + "forfeited_amount" <= "amount"),
	CONSTRAINT "core_deposits_returned_check" CHECK ("returned_qty" >= 0 and "returned_qty" <= "qty")
);
--> statement-breakpoint
CREATE TABLE "customer_vehicles" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"vehicle_model_id" varchar(24),
	"registration" varchar(40),
	"registration_key" varchar(40) DEFAULT '' NOT NULL,
	"vin" varchar(40),
	"vin_key" varchar(40) DEFAULT '' NOT NULL,
	"engine_no" varchar(40),
	"model_year" smallint,
	"colour" varchar(40),
	"label" varchar(80),
	"fleet_id" varchar(24),
	"fleet_unit_no" varchar(40),
	"last_odometer_km" integer,
	"last_odometer_on" date,
	"service_every_km" integer,
	"service_every_days" integer,
	"last_service_on" date,
	"last_service_km" integer,
	"next_service_on" date,
	"next_service_km" integer,
	"reminders_on" boolean DEFAULT true NOT NULL,
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_vehicles_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "customer_vehicles_year_check" CHECK ("model_year" is null or "model_year" between 1900 and 2100),
	CONSTRAINT "customer_vehicles_km_check" CHECK (coalesce("last_odometer_km", 0) >= 0 and coalesce("last_service_km", 0) >= 0 and coalesce("next_service_km", 0) >= 0),
	CONSTRAINT "customer_vehicles_interval_check" CHECK (("service_every_km" is null or "service_every_km" between 1 and 1000000) and ("service_every_days" is null or "service_every_days" between 1 and 3650)),
	CONSTRAINT "customer_vehicles_identity_check" CHECK ("registration_key" <> '' or "vin_key" <> '' or "label" is not null)
);
--> statement-breakpoint
CREATE TABLE "fleet_maintenance_logs" (
	"id" varchar(24) PRIMARY KEY,
	"plan_id" varchar(24) NOT NULL,
	"customer_vehicle_id" varchar(24) NOT NULL,
	"done_on" date NOT NULL,
	"odometer_km" integer,
	"cost" numeric(19,4),
	"sale_id" varchar(24),
	"note" varchar(300),
	"recorded_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fleet_maintenance_logs_km_check" CHECK ("odometer_km" is null or "odometer_km" >= 0),
	CONSTRAINT "fleet_maintenance_logs_cost_check" CHECK ("cost" is null or "cost" >= 0)
);
--> statement-breakpoint
CREATE TABLE "fleet_maintenance_plans" (
	"id" varchar(24) PRIMARY KEY,
	"fleet_id" varchar(24) NOT NULL,
	"customer_vehicle_id" varchar(24),
	"task" varchar(200) NOT NULL,
	"every_km" integer,
	"every_days" integer,
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fleet_maintenance_plans_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "fleet_maintenance_plans_every_check" CHECK (("every_km" is not null or "every_days" is not null) and coalesce("every_km", 1) between 1 and 1000000 and coalesce("every_days", 1) between 1 and 3650)
);
--> statement-breakpoint
CREATE TABLE "fleets" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"name" varchar(200) NOT NULL,
	"contact_name" varchar(200),
	"contact_phone" varchar(40),
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fleets_status_check" CHECK ("status" in ('active', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "part_diagram_hotspots" (
	"id" varchar(24) PRIMARY KEY,
	"diagram_id" varchar(24) NOT NULL,
	"callout" varchar(20) NOT NULL,
	"x" numeric(9,4) NOT NULL,
	"y" numeric(9,4) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"note" varchar(200),
	"position" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "part_diagram_hotspots_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "part_diagram_hotspots_xy_check" CHECK ("x" between 0 and 100 and "y" between 0 and 100)
);
--> statement-breakpoint
CREATE TABLE "part_diagrams" (
	"id" varchar(24) PRIMARY KEY,
	"title" varchar(200) NOT NULL,
	"vehicle_model_id" varchar(24),
	"image_url" varchar(2048) NOT NULL,
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "part_diagrams_status_check" CHECK ("status" in ('active', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "part_fitments" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"vehicle_model_id" varchar(24) NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"verification" text DEFAULT 'unverified' NOT NULL,
	"verified_by" varchar(24),
	"verified_at" timestamp with time zone,
	"position" varchar(60),
	"note" varchar(300),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "part_fitments_source_check" CHECK ("source" in ('manual', 'catalogue', 'supplier', 'oem', 'feedback')),
	CONSTRAINT "part_fitments_verification_check" CHECK ("verification" in ('unverified', 'verified')),
	CONSTRAINT "part_fitments_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "part_fitments_verified_check" CHECK (("verification" = 'verified') = ("verified_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "service_reminders" (
	"id" varchar(24) PRIMARY KEY,
	"customer_vehicle_id" varchar(24) NOT NULL,
	"due_key" varchar(40) NOT NULL,
	"due_on" date,
	"due_km" integer,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"phone" varchar(40),
	"body" varchar(1000),
	"skip_reason" varchar(200),
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_reminders_trigger_check" CHECK ("trigger" in ('date', 'km')),
	CONSTRAINT "service_reminders_status_check" CHECK ("status" in ('queued', 'sent', 'skipped', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "vehicle_line_links" (
	"id" varchar(24) PRIMARY KEY,
	"doc_kind" text NOT NULL,
	"document_id" varchar(24) NOT NULL,
	"document_number" varchar(40),
	"line_id" varchar(24) DEFAULT '' NOT NULL,
	"product_id" varchar(24),
	"item_name" varchar(400),
	"qty" numeric(20,6),
	"amount" numeric(19,4),
	"customer_id" varchar(24),
	"customer_vehicle_id" varchar(24),
	"vehicle_model_id" varchar(24),
	"odometer_km" integer,
	"return_reason" text,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vehicle_line_links_kind_check" CHECK ("doc_kind" in ('sale', 'return', 'service_job')),
	CONSTRAINT "vehicle_line_links_reason_check" CHECK (("return_reason" is null) or ("doc_kind" = 'return' and "return_reason" in ('wrong_fit', 'defective', 'not_needed', 'other'))),
	CONSTRAINT "vehicle_line_links_vehicle_check" CHECK ("customer_vehicle_id" is not null or "vehicle_model_id" is not null),
	CONSTRAINT "vehicle_line_links_km_check" CHECK ("odometer_km" is null or "odometer_km" >= 0)
);
--> statement-breakpoint
CREATE TABLE "vehicle_models" (
	"id" varchar(24) PRIMARY KEY,
	"vehicle_type" text NOT NULL,
	"make" varchar(80) NOT NULL,
	"model" varchar(120) NOT NULL,
	"year_from" smallint NOT NULL,
	"year_to" smallint,
	"engine" varchar(80),
	"engine_cc" integer,
	"fuel" text,
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vehicle_models_type_check" CHECK ("vehicle_type" in ('motorcycle', 'scooter', 'car', 'suv', 'microbus', 'pickup', 'truck', 'bus', 'cng', 'tractor', 'other')),
	CONSTRAINT "vehicle_models_fuel_check" CHECK ("fuel" is null or "fuel" in ('petrol', 'octane', 'diesel', 'cng', 'lpg', 'hybrid', 'electric', 'other')),
	CONSTRAINT "vehicle_models_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "vehicle_models_years_check" CHECK ("year_from" between 1900 and 2100 and ("year_to" is null or "year_to" between "year_from" and 2100)),
	CONSTRAINT "vehicle_models_cc_check" CHECK ("engine_cc" is null or "engine_cc" between 1 and 30000)
);
--> statement-breakpoint
CREATE TABLE "vehicle_odometer_readings" (
	"id" varchar(24) PRIMARY KEY,
	"customer_vehicle_id" varchar(24) NOT NULL,
	"reading_km" integer NOT NULL,
	"read_on" date NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"sale_id" varchar(24),
	"note" varchar(300),
	"recorded_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vehicle_odometer_readings_source_check" CHECK ("source" in ('manual', 'sale', 'service', 'return')),
	CONSTRAINT "vehicle_odometer_readings_km_check" CHECK ("reading_km" between 0 and 10000000)
);
--> statement-breakpoint
CREATE TABLE "trade_floor_policies" (
	"id" varchar(24) PRIMARY KEY,
	"trade_type" text NOT NULL,
	"policy" text DEFAULT 'ask' NOT NULL,
	"note" varchar(200),
	"set_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trade_floor_policies_trade_type_check" CHECK ("trade_type" ~ '^[a-z][a-z0-9_]{0,39}$'),
	CONSTRAINT "trade_floor_policies_policy_check" CHECK ("policy" in ('ask', 'allow'))
);
--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "account_rep_id" varchar(24);--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "lead_days" integer;--> statement-breakpoint
ALTER TABLE "stock_levels" ADD COLUMN "reserved" numeric(20,6) DEFAULT '0' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "price_list_assignments_live_key" ON "price_list_assignments" ("price_list_id","kind","target") WHERE "removed_at" is null;--> statement-breakpoint
CREATE INDEX "price_list_assignments_target_idx" ON "price_list_assignments" ("kind","target") WHERE "removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "price_list_items_tier_key" ON "price_list_items" ("price_list_id","product_id",coalesce("variant_id", ''),"min_qty");--> statement-breakpoint
CREATE INDEX "price_list_items_product_idx" ON "price_list_items" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "price_lists_name_key" ON "price_lists" (lower("name"));--> statement-breakpoint
CREATE INDEX "price_lists_status_idx" ON "price_lists" ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_items_live_key" ON "supplier_items" ("supplier_id","product_id",coalesce("variant_id", '')) WHERE "is_active";--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_items_preferred_key" ON "supplier_items" ("product_id",coalesce("variant_id", '')) WHERE "is_preferred" and "is_active";--> statement-breakpoint
CREATE INDEX "supplier_items_supplier_idx" ON "supplier_items" ("supplier_id","is_active");--> statement-breakpoint
CREATE INDEX "supplier_items_product_idx" ON "supplier_items" ("product_id");--> statement-breakpoint
CREATE INDEX "supplier_items_sku_idx" ON "supplier_items" ("supplier_id","supplier_sku");--> statement-breakpoint
CREATE UNIQUE INDEX "price_floors_product_location_key" ON "price_floors" ("product_id",coalesce("location_id", '')) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "price_floors_location_idx" ON "price_floors" ("location_id");--> statement-breakpoint
CREATE INDEX "stock_reservations_item_idx" ON "stock_reservations" ("product_id","variant_id","location_id") WHERE "released_at" is null;--> statement-breakpoint
CREATE INDEX "stock_reservations_holder_idx" ON "stock_reservations" ("holder_kind","holder_id");--> statement-breakpoint
CREATE INDEX "stock_reservations_expires_at_idx" ON "stock_reservations" ("expires_at") WHERE "released_at" is null and "expires_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "deliveries_number_key" ON "deliveries" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "deliveries_request_key_key" ON "deliveries" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "deliveries_order_idx" ON "deliveries" ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "deliveries_status_idx" ON "deliveries" ("status","delivery_on");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_lines_order_line_key" ON "delivery_lines" ("delivery_id","order_line_id");--> statement-breakpoint
CREATE INDEX "delivery_lines_order_line_idx" ON "delivery_lines" ("order_line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_order_lines_position_key" ON "sales_order_lines" ("order_id","position");--> statement-breakpoint
CREATE INDEX "sales_order_lines_product_idx" ON "sales_order_lines" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_orders_number_key" ON "sales_orders" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_orders_request_key_key" ON "sales_orders" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sales_orders_quotation_key" ON "sales_orders" ("quotation_id") WHERE "quotation_id" is not null and "status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "sales_orders_status_promised_idx" ON "sales_orders" ("status","promised_on");--> statement-breakpoint
CREATE INDEX "sales_orders_customer_idx" ON "sales_orders" ("customer_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "sales_orders_location_idx" ON "sales_orders" ("location_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "cost_centres_code_key" ON "cost_centres" ("code");--> statement-breakpoint
CREATE INDEX "cost_centres_parent_id_idx" ON "cost_centres" ("parent_id") WHERE "parent_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_projects_number_key" ON "customer_projects" ("number");--> statement-breakpoint
CREATE INDEX "customer_projects_customer_idx" ON "customer_projects" ("customer_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "cut_jobs_number_key" ON "cut_jobs" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "cut_jobs_request_key_key" ON "cut_jobs" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "cut_jobs_piece_idx" ON "cut_jobs" ("piece_id");--> statement-breakpoint
CREATE INDEX "cut_jobs_product_idx" ON "cut_jobs" ("product_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "cut_jobs_sale_idx" ON "cut_jobs" ("sale_id") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_vehicle_assignments_delivery_key" ON "delivery_vehicle_assignments" ("delivery_id") WHERE "status" = 'assigned';--> statement-breakpoint
CREATE INDEX "delivery_vehicle_assignments_vehicle_idx" ON "delivery_vehicle_assignments" ("vehicle_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_vehicles_registration_key" ON "delivery_vehicles" (upper("registration"));--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_charges_sale_line_key" ON "invoice_charges" ("sale_line_id") WHERE "sale_line_id" is not null;--> statement-breakpoint
CREATE INDEX "invoice_charges_doc_idx" ON "invoice_charges" ("doc_kind","doc_id");--> statement-breakpoint
CREATE INDEX "invoice_charges_code_idx" ON "invoice_charges" ("code","created_at");--> statement-breakpoint
CREATE INDEX "max_stock_levels_location_idx" ON "max_stock_levels" ("location_id");--> statement-breakpoint
CREATE INDEX "overstock_alerts_status_idx" ON "overstock_alerts" ("status","day");--> statement-breakpoint
CREATE INDEX "project_costs_project_idx" ON "project_costs" ("project_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "project_links_doc_key" ON "project_links" ("doc_kind","doc_id");--> statement-breakpoint
CREATE INDEX "project_links_project_idx" ON "project_links" ("project_id","doc_kind");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_pieces_code_key" ON "stock_pieces" ("code");--> statement-breakpoint
CREATE INDEX "stock_pieces_find_idx" ON "stock_pieces" ("product_id","location_id","status","length");--> statement-breakpoint
CREATE INDEX "stock_pieces_sale_line_idx" ON "stock_pieces" ("sale_line_id") WHERE "sale_line_id" is not null;--> statement-breakpoint
CREATE INDEX "stock_pieces_cut_job_idx" ON "stock_pieces" ("cut_job_id") WHERE "cut_job_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "weigh_slips_number_key" ON "weigh_slips" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "weigh_slips_sale_line_key" ON "weigh_slips" ("sale_line_id");--> statement-breakpoint
CREATE INDEX "weigh_slips_sale_idx" ON "weigh_slips" ("sale_id");--> statement-breakpoint
CREATE UNIQUE INDEX "auto_parts_settings_key" ON "auto_parts_settings" ("key");--> statement-breakpoint
CREATE UNIQUE INDEX "core_charge_rules_product_id_key" ON "core_charge_rules" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "core_deposit_events_once_key" ON "core_deposit_events" ("deposit_id","kind") WHERE "kind" in ('charge', 'forfeit');--> statement-breakpoint
CREATE INDEX "core_deposit_events_deposit_idx" ON "core_deposit_events" ("deposit_id");--> statement-breakpoint
CREATE INDEX "core_deposit_events_unposted_idx" ON "core_deposit_events" ("created_at") WHERE "posted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "core_deposits_sale_line_id_key" ON "core_deposits" ("sale_line_id");--> statement-breakpoint
CREATE INDEX "core_deposits_outstanding_idx" ON "core_deposits" ("due_on") WHERE "status" = 'outstanding';--> statement-breakpoint
CREATE INDEX "core_deposits_customer_idx" ON "core_deposits" ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_vehicles_registration_key" ON "customer_vehicles" ("registration_key") WHERE "registration_key" <> '' and "status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "customer_vehicles_vin_key" ON "customer_vehicles" ("vin_key") WHERE "vin_key" <> '' and "status" = 'active';--> statement-breakpoint
CREATE INDEX "customer_vehicles_customer_idx" ON "customer_vehicles" ("customer_id");--> statement-breakpoint
CREATE INDEX "customer_vehicles_fleet_idx" ON "customer_vehicles" ("fleet_id") WHERE "fleet_id" is not null;--> statement-breakpoint
CREATE INDEX "customer_vehicles_due_idx" ON "customer_vehicles" ("next_service_on") WHERE "status" = 'active' and "reminders_on";--> statement-breakpoint
CREATE INDEX "fleet_maintenance_logs_vehicle_idx" ON "fleet_maintenance_logs" ("customer_vehicle_id","done_on");--> statement-breakpoint
CREATE INDEX "fleet_maintenance_logs_plan_idx" ON "fleet_maintenance_logs" ("plan_id","done_on");--> statement-breakpoint
CREATE INDEX "fleet_maintenance_plans_fleet_idx" ON "fleet_maintenance_plans" ("fleet_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fleets_customer_id_key" ON "fleets" ("customer_id");--> statement-breakpoint
CREATE INDEX "part_diagram_hotspots_diagram_idx" ON "part_diagram_hotspots" ("diagram_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "part_diagram_hotspots_product_idx" ON "part_diagram_hotspots" ("product_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "part_diagrams_vehicle_idx" ON "part_diagrams" ("vehicle_model_id");--> statement-breakpoint
CREATE UNIQUE INDEX "part_fitments_pair_key" ON "part_fitments" ("product_id","vehicle_model_id");--> statement-breakpoint
CREATE INDEX "part_fitments_vehicle_idx" ON "part_fitments" ("vehicle_model_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "service_reminders_due_key" ON "service_reminders" ("customer_vehicle_id","due_key");--> statement-breakpoint
CREATE INDEX "service_reminders_queued_idx" ON "service_reminders" ("created_at") WHERE "status" = 'queued';--> statement-breakpoint
CREATE UNIQUE INDEX "vehicle_line_links_line_key" ON "vehicle_line_links" ("doc_kind","document_id","line_id");--> statement-breakpoint
CREATE INDEX "vehicle_line_links_vehicle_idx" ON "vehicle_line_links" ("customer_vehicle_id") WHERE "customer_vehicle_id" is not null;--> statement-breakpoint
CREATE INDEX "vehicle_line_links_wrong_fit_idx" ON "vehicle_line_links" ("vehicle_model_id") WHERE "return_reason" = 'wrong_fit';--> statement-breakpoint
CREATE UNIQUE INDEX "vehicle_models_identity_key" ON "vehicle_models" (lower("make"),lower("model"),"year_from",coalesce(lower("engine"), '')) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "vehicle_models_make_idx" ON "vehicle_models" (lower("make"),lower("model"));--> statement-breakpoint
CREATE INDEX "vehicle_odometer_readings_vehicle_idx" ON "vehicle_odometer_readings" ("customer_vehicle_id","read_on");--> statement-breakpoint
CREATE UNIQUE INDEX "trade_floor_policies_trade_type_key" ON "trade_floor_policies" ("trade_type");--> statement-breakpoint
ALTER TABLE "trade_type_terms" ADD CONSTRAINT "trade_type_terms_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "price_lists"("id");--> statement-breakpoint
ALTER TABLE "price_list_assignments" ADD CONSTRAINT "price_list_assignments_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "price_lists"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "price_list_assignments" ADD CONSTRAINT "price_list_assignments_assigned_by_fkey" FOREIGN KEY ("assigned_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "price_list_assignments" ADD CONSTRAINT "price_list_assignments_removed_by_fkey" FOREIGN KEY ("removed_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "price_lists"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "price_floors" ADD CONSTRAINT "price_floors_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "price_floors" ADD CONSTRAINT "price_floors_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "sales_orders"("id");--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_from_location_id_fkey" FOREIGN KEY ("from_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_invoice_sale_id_fkey" FOREIGN KEY ("invoice_sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id");--> statement-breakpoint
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "sales_order_lines"("id");--> statement-breakpoint
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "sales_orders"("id");--> statement-breakpoint
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_ship_from_fkey" FOREIGN KEY ("ship_from_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_quotation_id_fkey" FOREIGN KEY ("quotation_id") REFERENCES "quotations"("id");--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_account_rep_id_fkey" FOREIGN KEY ("account_rep_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "cost_centres" ADD CONSTRAINT "cost_centres_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "cost_centres"("id");--> statement-breakpoint
ALTER TABLE "customer_projects" ADD CONSTRAINT "customer_projects_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_projects" ADD CONSTRAINT "customer_projects_cost_centre_id_fkey" FOREIGN KEY ("cost_centre_id") REFERENCES "cost_centres"("id");--> statement-breakpoint
ALTER TABLE "cut_jobs" ADD CONSTRAINT "cut_jobs_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "cut_jobs" ADD CONSTRAINT "cut_jobs_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "cut_jobs" ADD CONSTRAINT "cut_jobs_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "delivery_vehicle_assignments" ADD CONSTRAINT "delivery_vehicle_assignments_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id");--> statement-breakpoint
ALTER TABLE "delivery_vehicle_assignments" ADD CONSTRAINT "delivery_vehicle_assignments_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "delivery_vehicles"("id");--> statement-breakpoint
ALTER TABLE "delivery_vehicle_assignments" ADD CONSTRAINT "delivery_vehicle_assignments_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "delivery_vehicles" ADD CONSTRAINT "delivery_vehicles_driver_id_fkey" FOREIGN KEY ("default_driver_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "max_stock_levels" ADD CONSTRAINT "max_stock_levels_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "max_stock_levels" ADD CONSTRAINT "max_stock_levels_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "project_costs" ADD CONSTRAINT "project_costs_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "customer_projects"("id");--> statement-breakpoint
ALTER TABLE "project_links" ADD CONSTRAINT "project_links_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "customer_projects"("id");--> statement-breakpoint
ALTER TABLE "stock_pieces" ADD CONSTRAINT "stock_pieces_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "stock_pieces" ADD CONSTRAINT "stock_pieces_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "stock_pieces" ADD CONSTRAINT "stock_pieces_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "stock_pieces" ADD CONSTRAINT "stock_pieces_parent_id_fkey" FOREIGN KEY ("parent_piece_id") REFERENCES "stock_pieces"("id");--> statement-breakpoint
ALTER TABLE "stock_pieces" ADD CONSTRAINT "stock_pieces_cut_job_id_fkey" FOREIGN KEY ("cut_job_id") REFERENCES "cut_jobs"("id");--> statement-breakpoint
ALTER TABLE "stock_pieces" ADD CONSTRAINT "stock_pieces_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "weigh_slips" ADD CONSTRAINT "weigh_slips_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "core_charge_rules" ADD CONSTRAINT "core_charge_rules_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "core_deposit_events" ADD CONSTRAINT "core_deposit_events_deposit_id_fkey" FOREIGN KEY ("deposit_id") REFERENCES "core_deposits"("id");--> statement-breakpoint
ALTER TABLE "core_deposits" ADD CONSTRAINT "core_deposits_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "core_deposits" ADD CONSTRAINT "core_deposits_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "customer_vehicles" ADD CONSTRAINT "customer_vehicles_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_vehicles" ADD CONSTRAINT "customer_vehicles_vehicle_model_id_fkey" FOREIGN KEY ("vehicle_model_id") REFERENCES "vehicle_models"("id");--> statement-breakpoint
ALTER TABLE "customer_vehicles" ADD CONSTRAINT "customer_vehicles_fleet_id_fkey" FOREIGN KEY ("fleet_id") REFERENCES "fleets"("id");--> statement-breakpoint
ALTER TABLE "fleet_maintenance_logs" ADD CONSTRAINT "fleet_maintenance_logs_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "fleet_maintenance_plans"("id");--> statement-breakpoint
ALTER TABLE "fleet_maintenance_logs" ADD CONSTRAINT "fleet_maintenance_logs_vehicle_id_fkey" FOREIGN KEY ("customer_vehicle_id") REFERENCES "customer_vehicles"("id");--> statement-breakpoint
ALTER TABLE "fleet_maintenance_plans" ADD CONSTRAINT "fleet_maintenance_plans_fleet_id_fkey" FOREIGN KEY ("fleet_id") REFERENCES "fleets"("id");--> statement-breakpoint
ALTER TABLE "fleet_maintenance_plans" ADD CONSTRAINT "fleet_maintenance_plans_vehicle_id_fkey" FOREIGN KEY ("customer_vehicle_id") REFERENCES "customer_vehicles"("id");--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "part_diagram_hotspots" ADD CONSTRAINT "part_diagram_hotspots_diagram_id_fkey" FOREIGN KEY ("diagram_id") REFERENCES "part_diagrams"("id");--> statement-breakpoint
ALTER TABLE "part_diagram_hotspots" ADD CONSTRAINT "part_diagram_hotspots_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "part_diagrams" ADD CONSTRAINT "part_diagrams_vehicle_model_id_fkey" FOREIGN KEY ("vehicle_model_id") REFERENCES "vehicle_models"("id");--> statement-breakpoint
ALTER TABLE "part_fitments" ADD CONSTRAINT "part_fitments_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "part_fitments" ADD CONSTRAINT "part_fitments_vehicle_model_id_fkey" FOREIGN KEY ("vehicle_model_id") REFERENCES "vehicle_models"("id");--> statement-breakpoint
ALTER TABLE "service_reminders" ADD CONSTRAINT "service_reminders_vehicle_id_fkey" FOREIGN KEY ("customer_vehicle_id") REFERENCES "customer_vehicles"("id");--> statement-breakpoint
ALTER TABLE "vehicle_line_links" ADD CONSTRAINT "vehicle_line_links_vehicle_id_fkey" FOREIGN KEY ("customer_vehicle_id") REFERENCES "customer_vehicles"("id");--> statement-breakpoint
ALTER TABLE "vehicle_line_links" ADD CONSTRAINT "vehicle_line_links_vehicle_model_id_fkey" FOREIGN KEY ("vehicle_model_id") REFERENCES "vehicle_models"("id");--> statement-breakpoint
ALTER TABLE "vehicle_odometer_readings" ADD CONSTRAINT "vehicle_odometer_readings_vehicle_id_fkey" FOREIGN KEY ("customer_vehicle_id") REFERENCES "customer_vehicles"("id");--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'quotation', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'hrApproval', 'attendanceWaiver', 'variablePayType', 'variablePayEntry', 'bonusTemplate', 'taxYear', 'taxDeclaration', 'providentFund', 'gratuity', 'payChange', 'letterTemplate', 'employeeLetter', 'appraisalForm', 'appraisalCycle', 'appraisal', 'training', 'employeeTraining', 'jobOpening', 'candidate', 'openShift', 'availability', 'expenseClaim', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon', 'promotion', 'customerTask', 'customerFeedback', 'reportSchedule', 'stockSerial', 'restaurantFloor', 'kitchenStation', 'modifierGroup', 'menuWindow', 'restaurantTab', 'kitchenTicket', 'restaurantBooking', 'restaurantWaitlist', 'restaurantChannels', 'restaurantDelivery', 'appointment', 'priceList', 'salesOrder', 'salesDelivery', 'supplierItem'));--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_source_kind_check", ADD CONSTRAINT "stock_movements_source_kind_check" CHECK ("source_kind" in ('sale', 'sale_return', 'goods_receipt', 'purchase_return', 'stock_adjustment', 'stock_count', 'transfer', 'opening_import', 'manual', 'delivery'));--> statement-breakpoint
ALTER TABLE "journals" DROP CONSTRAINT "journals_source_kind_check", ADD CONSTRAINT "journals_source_kind_check" CHECK ("source_kind" in ('sale', 'sale_return', 'register_session', 'loyalty', 'gift_card', 'store_credit', 'goods_receipt', 'supplier_bill', 'supplier_payment', 'purchase_return', 'stock_adjustment', 'stock_count', 'opening_stock', 'transfer', 'customer_receipt', 'expense', 'fund_transfer', 'opening_balance', 'opening_due', 'fixed_asset', 'customer_write_off', 'owner_money', 'loan', 'tax_settlement', 'pay_run', 'pay_run_payment', 'payroll_liability_payment', 'employee_advance', 'manual', 'core_deposit'));