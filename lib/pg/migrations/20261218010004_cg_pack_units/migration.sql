CREATE TABLE "product_units" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"position" integer NOT NULL,
	"unit_id" varchar(24) NOT NULL,
	"factor" numeric(20,6) NOT NULL,
	"barcode" text,
	"barcode_normalized" text,
	"price" numeric(19,4),
	"buy" boolean DEFAULT true NOT NULL,
	"sell" boolean DEFAULT true NOT NULL,
	"default_buy" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_units_product_variant_unit_key" UNIQUE NULLS NOT DISTINCT("product_id","variant_id","unit_id"),
	CONSTRAINT "product_units_factor_check" CHECK ("factor" > 0 and "factor" <= 1000000000),
	CONSTRAINT "product_units_price_check" CHECK ("price" is null or "price" >= 0),
	CONSTRAINT "product_units_use_check" CHECK (("buy" or "sell") and (not "default_buy" or "buy"))
);
--> statement-breakpoint
ALTER TABLE "barcode_registry" ADD COLUMN "product_unit_id" varchar(24);--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "pack_unit_id" varchar(24);--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "pack_name" varchar(60);--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "pack_symbol" varchar(20);--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "pack_factor" numeric(20,6);--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "pack_qty" numeric(20,6);--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD COLUMN "pack_unit_id" varchar(24);--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD COLUMN "pack_name" varchar(60);--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD COLUMN "pack_symbol" varchar(20);--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD COLUMN "pack_factor" numeric(20,6);--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD COLUMN "pack_qty" numeric(20,6);--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD COLUMN "pack_unit_id" varchar(24);--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD COLUMN "pack_name" varchar(60);--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD COLUMN "pack_symbol" varchar(20);--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD COLUMN "pack_factor" numeric(20,6);--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD COLUMN "pack_qty" numeric(20,6);--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD COLUMN "pack_unit_id" varchar(24);--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD COLUMN "pack_name" varchar(60);--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD COLUMN "pack_symbol" varchar(20);--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD COLUMN "pack_factor" numeric(20,6);--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD COLUMN "pack_qty" numeric(20,6);--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "pack_unit_id" varchar(24);--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "pack_name" varchar(60);--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "pack_symbol" varchar(20);--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "pack_factor" numeric(20,6);--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "pack_qty" numeric(20,6);--> statement-breakpoint
CREATE UNIQUE INDEX "product_units_product_position_key" ON "product_units" ("product_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "product_units_default_buy_key" ON "product_units" ("product_id",coalesce("variant_id", '')) WHERE "default_buy";--> statement-breakpoint
CREATE INDEX "product_units_barcode_normalized_idx" ON "product_units" ("barcode_normalized");--> statement-breakpoint
CREATE INDEX "product_units_unit_id_idx" ON "product_units" ("unit_id");--> statement-breakpoint
ALTER TABLE "barcode_registry" ADD CONSTRAINT "barcode_registry_product_unit_id_product_units_id_fkey" FOREIGN KEY ("product_unit_id") REFERENCES "product_units"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_product_id_products_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_variant_id_product_variants_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_unit_id_units_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id");--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_pack_check" CHECK (("pack_unit_id" is null and "pack_name" is null and "pack_symbol" is null and "pack_factor" is null and "pack_qty" is null) or ("pack_unit_id" is not null and "pack_name" is not null and "pack_symbol" is not null and "pack_factor" > 0 and "pack_qty" > 0));--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_pack_check" CHECK (("pack_unit_id" is null and "pack_name" is null and "pack_symbol" is null and "pack_factor" is null and "pack_qty" is null) or ("pack_unit_id" is not null and "pack_name" is not null and "pack_symbol" is not null and "pack_factor" > 0 and "pack_qty" > 0));--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_pack_check" CHECK (("pack_unit_id" is null and "pack_name" is null and "pack_symbol" is null and "pack_factor" is null and "pack_qty" is null) or ("pack_unit_id" is not null and "pack_name" is not null and "pack_symbol" is not null and "pack_factor" > 0 and "pack_qty" > 0));--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_pack_check" CHECK (("pack_unit_id" is null and "pack_name" is null and "pack_symbol" is null and "pack_factor" is null and "pack_qty" is null) or ("pack_unit_id" is not null and "pack_name" is not null and "pack_symbol" is not null and "pack_factor" > 0 and "pack_qty" > 0));--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_pack_check" CHECK (("pack_unit_id" is null and "pack_name" is null and "pack_symbol" is null and "pack_factor" is null and "pack_qty" is null) or ("pack_unit_id" is not null and "pack_name" is not null and "pack_symbol" is not null and "pack_factor" > 0 and "pack_qty" > 0));