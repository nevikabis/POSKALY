CREATE TABLE "kiosk_order_lines" (
	"id" varchar(24) PRIMARY KEY,
	"order_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"name" varchar(500) NOT NULL,
	"variant_label" varchar(500),
	"qty" numeric(20,6) NOT NULL,
	"unit_price" numeric(21,6) NOT NULL,
	"line_total" numeric(19,4) NOT NULL,
	CONSTRAINT "kiosk_order_lines_qty_check" CHECK ("qty" > 0 and "qty" = trunc("qty") and "qty" <= 99),
	CONSTRAINT "kiosk_order_lines_amounts_check" CHECK ("unit_price" >= 0 and "line_total" >= 0)
);
--> statement-breakpoint
CREATE TABLE "kiosk_orders" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"ticket" varchar(32) NOT NULL,
	"business_date" varchar(10) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"kiosk_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'placed' NOT NULL,
	"customer_name" varchar(40),
	"currency" varchar(3) NOT NULL,
	"estimated_total" numeric(19,4) NOT NULL,
	"placed_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"payable_until" timestamp with time zone NOT NULL,
	"handover_mode" text NOT NULL,
	"claimed_by" varchar(24),
	"claimed_register_id" varchar(24),
	"claimed_session_id" varchar(64),
	"claim_token_hash" varchar(64),
	"claimed_at" timestamp with time zone,
	"claim_expires_at" timestamp with time zone,
	"sale_id" varchar(24),
	"paid_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"handed_over_at" timestamp with time zone,
	"handed_over_by" varchar(24),
	"cancelled_at" timestamp with time zone,
	"cancelled_by" varchar(24),
	"cancel_reason" varchar(500),
	"client_request_id" varchar(64) NOT NULL,
	"request_payload_hash" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kiosk_orders_status_check" CHECK ("status" in ('placed', 'paid', 'ready', 'handed_over', 'cancelled', 'expired')),
	CONSTRAINT "kiosk_orders_handover_mode_check" CHECK ("handover_mode" in ('at_payment', 'separate')),
	CONSTRAINT "kiosk_orders_estimated_total_check" CHECK ("estimated_total" >= 0)
);
--> statement-breakpoint
CREATE TABLE "kiosks" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'order' NOT NULL,
	"token_hash" varchar(64),
	"pairing_code_hash" varchar(64),
	"pairing_expires_at" timestamp with time zone,
	"category_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"default_locale" varchar(16) NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"paired_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kiosks_kind_check" CHECK ("kind" in ('order', 'board'))
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "hide_on_kiosk" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "kiosk_order_id" varchar(24);--> statement-breakpoint
CREATE UNIQUE INDEX "kiosk_order_lines_order_position_key" ON "kiosk_order_lines" ("order_id","position");--> statement-breakpoint
CREATE INDEX "kiosk_order_lines_product_id_idx" ON "kiosk_order_lines" ("product_id");--> statement-breakpoint
CREATE INDEX "kiosk_order_lines_variant_id_idx" ON "kiosk_order_lines" ("variant_id") WHERE "variant_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "kiosk_orders_number_key" ON "kiosk_orders" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "kiosk_orders_location_business_date_ticket_key" ON "kiosk_orders" ("location_id","business_date","ticket");--> statement-breakpoint
CREATE UNIQUE INDEX "kiosk_orders_kiosk_client_request_id_key" ON "kiosk_orders" ("kiosk_id","client_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kiosk_orders_sale_id_key" ON "kiosk_orders" ("sale_id") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE INDEX "kiosk_orders_location_status_placed_at_idx" ON "kiosk_orders" ("location_id","status","placed_at");--> statement-breakpoint
CREATE INDEX "kiosk_orders_kiosk_status_idx" ON "kiosk_orders" ("kiosk_id","status");--> statement-breakpoint
CREATE INDEX "kiosk_orders_expires_at_placed_idx" ON "kiosk_orders" ("expires_at") WHERE "status" = 'placed';--> statement-breakpoint
CREATE UNIQUE INDEX "kiosks_token_hash_key" ON "kiosks" ("token_hash") WHERE "token_hash" is not null;--> statement-breakpoint
CREATE INDEX "kiosks_pairing_code_hash_idx" ON "kiosks" ("pairing_code_hash") WHERE "pairing_code_hash" is not null;--> statement-breakpoint
CREATE INDEX "kiosks_location_id_active_name_idx" ON "kiosks" ("location_id","active","name");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_kiosk_order_id_key" ON "sales" ("kiosk_order_id") WHERE "kiosk_order_id" is not null;--> statement-breakpoint
ALTER TABLE "kiosk_order_lines" ADD CONSTRAINT "kiosk_order_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "kiosk_orders"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "kiosk_order_lines" ADD CONSTRAINT "kiosk_order_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "kiosk_order_lines" ADD CONSTRAINT "kiosk_order_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "kiosk_orders" ADD CONSTRAINT "kiosk_orders_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "kiosk_orders" ADD CONSTRAINT "kiosk_orders_kiosk_id_fkey" FOREIGN KEY ("kiosk_id") REFERENCES "kiosks"("id");--> statement-breakpoint
ALTER TABLE "kiosk_orders" ADD CONSTRAINT "kiosk_orders_claimed_by_fkey" FOREIGN KEY ("claimed_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "kiosk_orders" ADD CONSTRAINT "kiosk_orders_claimed_register_id_fkey" FOREIGN KEY ("claimed_register_id") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "kiosk_orders" ADD CONSTRAINT "kiosk_orders_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "kiosk_orders" ADD CONSTRAINT "kiosk_orders_handed_over_by_fkey" FOREIGN KEY ("handed_over_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "kiosk_orders" ADD CONSTRAINT "kiosk_orders_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "kiosks" ADD CONSTRAINT "kiosks_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "kiosks" ADD CONSTRAINT "kiosks_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_kiosk_order_id_fkey" FOREIGN KEY ("kiosk_order_id") REFERENCES "kiosk_orders"("id");