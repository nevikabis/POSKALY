-- BT port wave 1 (docs/CLOUD_PORT.md): pharmacy medicine master, fashion size charts, style attributes, collections, RFID,
-- shared specs, product relations, customer trade types; grocery gross/tare/net on sale lines (posmic bt_line_weights).
CREATE TABLE "medicine_generics" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"name_key" varchar(120) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "medicine_generics_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "medicine_generics_name_check" CHECK (length(btrim("name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "medicine_ingredients" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"generic_id" varchar(24) NOT NULL,
	"position" smallint NOT NULL,
	"strength" numeric(20,6),
	"strength_unit" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "medicine_ingredients_unit_check" CHECK ("strength_unit" is null or "strength_unit" in ('mg', 'g', 'mcg', 'ml', 'mg/ml', 'mg/5ml', 'iu', '%', 'mmol')),
	CONSTRAINT "medicine_ingredients_strength_check" CHECK (("strength" is null) = ("strength_unit" is null) and coalesce("strength", 1) > 0),
	CONSTRAINT "medicine_ingredients_position_check" CHECK ("position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "medicine_lasa_links" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"other_product_id" varchar(24) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "medicine_lasa_links_order_check" CHECK ("product_id" < "other_product_id")
);
--> statement-breakpoint
CREATE TABLE "medicine_profiles" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"dosage_form" text,
	"prescription_required" boolean DEFAULT false NOT NULL,
	"controlled" boolean DEFAULT false NOT NULL,
	"high_risk" boolean DEFAULT false NOT NULL,
	"storage" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "medicine_profiles_dosage_form_check" CHECK ("dosage_form" is null or "dosage_form" in ('tablet', 'capsule', 'syrup', 'suspension', 'solution', 'drops', 'injection', 'infusion', 'inhaler', 'nasal_spray', 'cream', 'ointment', 'gel', 'lotion', 'powder', 'sachet', 'suppository', 'patch', 'other')),
	CONSTRAINT "medicine_profiles_storage_check" CHECK ("storage" is null or "storage" in ('room', 'refrigerated', 'frozen'))
);
--> statement-breakpoint
CREATE TABLE "size_chart_links" (
	"id" varchar(24) PRIMARY KEY,
	"chart_id" varchar(24) NOT NULL,
	"product_id" varchar(24),
	"category_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "size_chart_links_target_check" CHECK (("product_id" is null) <> ("category_id" is null))
);
--> statement-breakpoint
CREATE TABLE "size_charts" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"unit" text DEFAULT 'cm' NOT NULL,
	"measurements" jsonb DEFAULT '[]' NOT NULL,
	"rows" jsonb DEFAULT '[]' NOT NULL,
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "size_charts_unit_check" CHECK ("unit" in ('cm', 'in')),
	CONSTRAINT "size_charts_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "size_charts_name_check" CHECK (length(btrim("name")) > 0),
	CONSTRAINT "size_charts_shape_check" CHECK (jsonb_typeof("measurements") = 'array' and jsonb_typeof("rows") = 'array')
);
--> statement-breakpoint
CREATE TABLE "style_attributes" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"fabric" varchar(80),
	"fit" text,
	"neckline" text,
	"sleeve" text,
	"gender" text,
	"age_from" smallint,
	"age_to" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "style_attributes_fit_check" CHECK ("fit" is null or "fit" in ('slim', 'regular', 'relaxed', 'oversized')),
	CONSTRAINT "style_attributes_neckline_check" CHECK ("neckline" is null or "neckline" in ('round', 'v_neck', 'collar', 'mandarin', 'hooded', 'boat', 'square', 'other')),
	CONSTRAINT "style_attributes_sleeve_check" CHECK ("sleeve" is null or "sleeve" in ('sleeveless', 'short', 'three_quarter', 'long')),
	CONSTRAINT "style_attributes_gender_check" CHECK ("gender" is null or "gender" in ('men', 'women', 'unisex', 'boys', 'girls', 'kids')),
	CONSTRAINT "style_attributes_age_check" CHECK (("age_from" is null or "age_from" between 0 and 99) and ("age_to" is null or "age_to" between 0 and 99) and ("age_from" is null or "age_to" is null or "age_from" <= "age_to"))
);
--> statement-breakpoint
CREATE TABLE "collection_products" (
	"id" varchar(24) PRIMARY KEY,
	"collection_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "collections" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"season" varchar(60),
	"starts_on" date,
	"ends_on" date,
	"target_units" numeric(20,6),
	"target_sales" numeric(19,4),
	"note" varchar(500),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collections_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "collections_name_check" CHECK (length(btrim("name")) > 0),
	CONSTRAINT "collections_days_check" CHECK ("starts_on" is null or "ends_on" is null or "starts_on" <= "ends_on"),
	CONSTRAINT "collections_targets_check" CHECK (coalesce("target_units", 0) >= 0 and coalesce("target_sales", 0) >= 0)
);
--> statement-breakpoint
CREATE TABLE "rfid_gate_events" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"epc" varchar(64) NOT NULL,
	"tag_id" varchar(24),
	"product_id" varchar(24),
	"variant_id" varchar(24),
	"outcome" text NOT NULL,
	"read_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rfid_gate_events_outcome_check" CHECK ("outcome" in ('alert', 'sold', 'unknown', 'void'))
);
--> statement-breakpoint
CREATE TABLE "rfid_tags" (
	"id" varchar(24) PRIMARY KEY,
	"epc" varchar(64) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'in_stock' NOT NULL,
	"sale_id" varchar(24),
	"sold_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rfid_tags_status_check" CHECK ("status" in ('in_stock', 'sold', 'void')),
	CONSTRAINT "rfid_tags_epc_check" CHECK ("epc" ~ '^[0-9A-F]{8,64}$')
);
--> statement-breakpoint
CREATE TABLE "product_part_numbers" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"kind" text DEFAULT 'oem' NOT NULL,
	"number" varchar(60) NOT NULL,
	"number_normalized" varchar(60) NOT NULL,
	"maker" varchar(80),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_part_numbers_kind_check" CHECK ("kind" in ('oem', 'aftermarket', 'old', 'maker')),
	CONSTRAINT "product_part_numbers_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "product_part_numbers_number_check" CHECK (length(btrim("number")) > 0 and "number_normalized" ~ '^[A-Z0-9]{1,60}$')
);
--> statement-breakpoint
CREATE TABLE "product_relations" (
	"id" varchar(24) PRIMARY KEY,
	"kind" text NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"related_product_id" varchar(24) NOT NULL,
	"note" varchar(200),
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" varchar(24),
	"voided_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_relations_kind_check" CHECK ("kind" in ('compatible_with', 'supersedes', 'alternate')),
	CONSTRAINT "product_relations_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "product_relations_self_check" CHECK ("product_id" <> "related_product_id"),
	CONSTRAINT "product_relations_order_check" CHECK ("kind" = 'supersedes' or "product_id" < "related_product_id")
);
--> statement-breakpoint
CREATE TABLE "product_specs" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"values" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_specs_values_check" CHECK (jsonb_typeof("values") = 'object')
);
--> statement-breakpoint
CREATE TABLE "spec_fields" (
	"id" varchar(24) PRIMARY KEY,
	"key" varchar(40) NOT NULL,
	"label" varchar(80) NOT NULL,
	"kind" text NOT NULL,
	"unit" varchar(16),
	"choices" jsonb DEFAULT '[]' NOT NULL,
	"template" varchar(40),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"filterable" boolean DEFAULT true NOT NULL,
	"comparable" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "spec_fields_kind_check" CHECK ("kind" in ('number', 'text', 'choice', 'yes_no')),
	CONSTRAINT "spec_fields_status_check" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "spec_fields_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{0,39}$'),
	CONSTRAINT "spec_fields_label_check" CHECK (length(btrim("label")) > 0),
	CONSTRAINT "spec_fields_choices_check" CHECK (jsonb_typeof("choices") = 'array' and ("kind" = 'choice') = (jsonb_array_length("choices") > 0))
);
--> statement-breakpoint
CREATE TABLE "trade_type_terms" (
	"id" varchar(24) PRIMARY KEY,
	"trade_type" text NOT NULL,
	"price_list_id" varchar(24),
	"credit_limit" numeric(19,4),
	"payment_terms_days" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trade_type_terms_trade_type_check" CHECK ("trade_type" ~ '^[a-z][a-z0-9_]{0,39}$'),
	CONSTRAINT "trade_type_terms_credit_limit_check" CHECK ("credit_limit" is null or "credit_limit" >= 0),
	CONSTRAINT "trade_type_terms_payment_terms_check" CHECK ("payment_terms_days" is null or "payment_terms_days" between 0 and 3650)
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "tare_qty" numeric(20,6);--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "trade_type" text;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "gross_qty" numeric(20,6);--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "tare_qty" numeric(20,6);--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "tare_source" text;--> statement-breakpoint
ALTER TABLE "sale_return_lines" ADD COLUMN "gross_qty" numeric(20,6);--> statement-breakpoint
ALTER TABLE "sale_return_lines" ADD COLUMN "tare_qty" numeric(20,6);--> statement-breakpoint
ALTER TABLE "sale_returns" ADD COLUMN "gift_receipt" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "medicine_generics_name_key" ON "medicine_generics" ("name_key");--> statement-breakpoint
CREATE UNIQUE INDEX "medicine_ingredients_generic_key" ON "medicine_ingredients" ("product_id","generic_id");--> statement-breakpoint
CREATE INDEX "medicine_ingredients_generic_idx" ON "medicine_ingredients" ("generic_id");--> statement-breakpoint
CREATE UNIQUE INDEX "medicine_lasa_links_pair_key" ON "medicine_lasa_links" ("product_id","other_product_id");--> statement-breakpoint
CREATE INDEX "medicine_lasa_links_other_idx" ON "medicine_lasa_links" ("other_product_id");--> statement-breakpoint
CREATE INDEX "medicine_profiles_storage_idx" ON "medicine_profiles" ("storage");--> statement-breakpoint
CREATE UNIQUE INDEX "medicine_profiles_product_key" ON "medicine_profiles" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "size_chart_links_product_key" ON "size_chart_links" ("product_id") WHERE "product_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "size_chart_links_category_key" ON "size_chart_links" ("category_id") WHERE "category_id" is not null;--> statement-breakpoint
CREATE INDEX "size_chart_links_chart_idx" ON "size_chart_links" ("chart_id");--> statement-breakpoint
CREATE UNIQUE INDEX "style_attributes_product_key" ON "style_attributes" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "collection_products_key" ON "collection_products" ("collection_id","product_id");--> statement-breakpoint
CREATE INDEX "collection_products_product_idx" ON "collection_products" ("product_id");--> statement-breakpoint
CREATE INDEX "collections_status_idx" ON "collections" ("status");--> statement-breakpoint
CREATE INDEX "rfid_gate_events_location_idx" ON "rfid_gate_events" ("location_id","read_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rfid_tags_epc_key" ON "rfid_tags" ("epc");--> statement-breakpoint
CREATE INDEX "rfid_tags_item_idx" ON "rfid_tags" ("product_id","variant_id");--> statement-breakpoint
CREATE INDEX "rfid_tags_location_idx" ON "rfid_tags" ("location_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "product_part_numbers_product_number_key" ON "product_part_numbers" ("product_id","number_normalized") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "product_part_numbers_number_idx" ON "product_part_numbers" ("number_normalized");--> statement-breakpoint
CREATE UNIQUE INDEX "product_relations_pair_key" ON "product_relations" ("kind","product_id","related_product_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "product_relations_superseded_key" ON "product_relations" ("related_product_id") WHERE "kind" = 'supersedes' and "status" = 'active';--> statement-breakpoint
CREATE INDEX "product_relations_related_idx" ON "product_relations" ("related_product_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "product_specs_product_key" ON "product_specs" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "spec_fields_key_key" ON "spec_fields" ("key");--> statement-breakpoint
CREATE UNIQUE INDEX "trade_type_terms_trade_type_key" ON "trade_type_terms" ("trade_type");--> statement-breakpoint
ALTER TABLE "medicine_ingredients" ADD CONSTRAINT "medicine_ingredients_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "medicine_profiles"("product_id");--> statement-breakpoint
ALTER TABLE "medicine_ingredients" ADD CONSTRAINT "medicine_ingredients_generic_id_fkey" FOREIGN KEY ("generic_id") REFERENCES "medicine_generics"("id");--> statement-breakpoint
ALTER TABLE "medicine_lasa_links" ADD CONSTRAINT "medicine_lasa_links_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "medicine_lasa_links" ADD CONSTRAINT "medicine_lasa_links_other_product_id_fkey" FOREIGN KEY ("other_product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "medicine_profiles" ADD CONSTRAINT "medicine_profiles_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "size_chart_links" ADD CONSTRAINT "size_chart_links_chart_id_fkey" FOREIGN KEY ("chart_id") REFERENCES "size_charts"("id");--> statement-breakpoint
ALTER TABLE "size_chart_links" ADD CONSTRAINT "size_chart_links_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "size_chart_links" ADD CONSTRAINT "size_chart_links_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id");--> statement-breakpoint
ALTER TABLE "style_attributes" ADD CONSTRAINT "style_attributes_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "collection_products" ADD CONSTRAINT "collection_products_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "collections"("id");--> statement-breakpoint
ALTER TABLE "collection_products" ADD CONSTRAINT "collection_products_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "rfid_gate_events" ADD CONSTRAINT "rfid_gate_events_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rfid_tags" ADD CONSTRAINT "rfid_tags_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "rfid_tags" ADD CONSTRAINT "rfid_tags_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "rfid_tags" ADD CONSTRAINT "rfid_tags_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "product_part_numbers" ADD CONSTRAINT "product_part_numbers_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "product_relations" ADD CONSTRAINT "product_relations_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "product_relations" ADD CONSTRAINT "product_relations_related_product_id_fkey" FOREIGN KEY ("related_product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "product_specs" ADD CONSTRAINT "product_specs_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_tare_qty_check" CHECK ("tare_qty" is null or "tare_qty" > 0);--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_weight_check" CHECK (("gross_qty" is null and "tare_qty" is null and "tare_source" is null) or ("gross_qty" is not null and "tare_qty" is not null and "tare_source" is not null and "tare_qty" >= 0 and "tare_qty" < "gross_qty" and "qty" = "gross_qty" - "tare_qty" and ("tare_source" <> 'label' or "tare_qty" = 0)));--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_tare_source_check" CHECK ("tare_source" in ('label', 'product', 'manual', 'scale'));--> statement-breakpoint
ALTER TABLE "sale_return_lines" ADD CONSTRAINT "sale_return_lines_weight_check" CHECK (("gross_qty" is null and "tare_qty" is null) or ("gross_qty" is not null and "tare_qty" is not null and "tare_qty" >= 0 and "qty" = "gross_qty" - "tare_qty"));--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_trade_type_check" CHECK ("trade_type" is null or "trade_type" ~ '^[a-z][a-z0-9_]{0,39}$');
