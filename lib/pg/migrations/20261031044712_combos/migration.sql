CREATE TABLE "product_combo_items" (
	"id" varchar(24) PRIMARY KEY,
	"combo_product_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"qty" numeric(20,6) NOT NULL,
	CONSTRAINT "product_combo_items_combo_item_key" UNIQUE NULLS NOT DISTINCT("combo_product_id","product_id","variant_id"),
	CONSTRAINT "product_combo_items_qty_check" CHECK ("qty" > 0),
	CONSTRAINT "product_combo_items_not_itself_check" CHECK ("product_id" <> "combo_product_id")
);
--> statement-breakpoint
CREATE TABLE "product_combos" (
	"product_id" varchar(24) PRIMARY KEY,
	"price_mode" text DEFAULT 'fixed' NOT NULL,
	"percent_off" numeric(9,4),
	CONSTRAINT "product_combos_price_mode_check" CHECK ("price_mode" in ('fixed', 'percent_off')),
	CONSTRAINT "product_combos_percent_off_check" CHECK (("price_mode" = 'percent_off') = ("percent_off" is not null) and ("percent_off" is null or ("percent_off" > 0 and "percent_off" < 100)))
);
--> statement-breakpoint
CREATE TABLE "sale_combos" (
	"id" varchar(24) PRIMARY KEY,
	"sale_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"name" varchar(500) NOT NULL,
	"sku" varchar(200),
	"barcode" varchar(200),
	"qty" numeric(20,6) NOT NULL,
	"unit_price" numeric(21,6) NOT NULL,
	"list_total" numeric(19,4) NOT NULL,
	"price_mode" text NOT NULL,
	"percent_off" numeric(9,4),
	"extra_discount" numeric(19,4) DEFAULT '0' NOT NULL,
	"returned_qty" numeric(20,6) DEFAULT '0' NOT NULL,
	CONSTRAINT "sale_combos_price_mode_check" CHECK ("price_mode" in ('fixed', 'percent_off')),
	CONSTRAINT "sale_combos_qty_check" CHECK ("qty" > 0 and "qty" = trunc("qty") and "returned_qty" = trunc("returned_qty") and "returned_qty" <= "qty"),
	CONSTRAINT "sale_combos_amounts_check" CHECK ("unit_price" >= 0 and "list_total" >= 0 and "percent_off" >= 0 and "extra_discount" >= 0 and "returned_qty" >= 0)
);
--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "combo_id" varchar(24);--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "combo_qty_each" numeric(20,6);--> statement-breakpoint
CREATE UNIQUE INDEX "product_combo_items_combo_position_key" ON "product_combo_items" ("combo_product_id","position");--> statement-breakpoint
CREATE INDEX "product_combo_items_product_id_idx" ON "product_combo_items" ("product_id");--> statement-breakpoint
CREATE INDEX "product_combo_items_variant_id_idx" ON "product_combo_items" ("variant_id") WHERE "variant_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sale_combos_sale_position_key" ON "sale_combos" ("sale_id","position");--> statement-breakpoint
CREATE INDEX "sale_combos_product_idx" ON "sale_combos" ("product_id");--> statement-breakpoint
CREATE INDEX "sale_lines_combo_idx" ON "sale_lines" ("combo_id") WHERE "combo_id" is not null;--> statement-breakpoint
ALTER TABLE "product_combo_items" ADD CONSTRAINT "product_combo_items_combo_product_id_fkey" FOREIGN KEY ("combo_product_id") REFERENCES "product_combos"("product_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_combo_items" ADD CONSTRAINT "product_combo_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "product_combo_items" ADD CONSTRAINT "product_combo_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "product_combos" ADD CONSTRAINT "product_combos_product_id_products_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sale_combos" ADD CONSTRAINT "sale_combos_sale_id_sales_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sale_combos" ADD CONSTRAINT "sale_combos_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_combo_id_sale_combos_id_fkey" FOREIGN KEY ("combo_id") REFERENCES "sale_combos"("id");--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_combo_check" CHECK (("combo_id" is null) = ("combo_qty_each" is null) and ("combo_qty_each" is null or "combo_qty_each" > 0));--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT "products_kind_check", ADD CONSTRAINT "products_kind_check" CHECK ("kind" in ('stock', 'service', 'gift_card', 'combo'));--> statement-breakpoint
ALTER TABLE "sale_lines" DROP CONSTRAINT "sale_lines_kind_check", ADD CONSTRAINT "sale_lines_kind_check" CHECK ("kind" in ('stock', 'service', 'gift_card', 'combo'));--> statement-breakpoint
ALTER TABLE "sale_return_lines" DROP CONSTRAINT "sale_return_lines_kind_check", ADD CONSTRAINT "sale_return_lines_kind_check" CHECK ("kind" in ('stock', 'service', 'gift_card', 'combo'));