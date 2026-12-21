ALTER TABLE "settings" ADD COLUMN "business_type" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "business_type_locked_at" timestamp with time zone;--> statement-breakpoint
-- BT port wave 0: a shop installed before business types is general retail, locked; its new switches stay off.
UPDATE "settings" SET "business_type" = 'general_retail', "business_type_locked_at" = now() WHERE "installed_at" IS NOT NULL AND "business_type" IS NULL;
