CREATE TABLE "customer_branch_stats" (
	"customer_id" varchar(24),
	"location_id" varchar(24),
	"sales_count" integer DEFAULT 0 NOT NULL,
	"sales_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"returns_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"first_sale_at" timestamp with time zone,
	"last_sale_at" timestamp with time zone,
	CONSTRAINT "customer_branch_stats_pkey" PRIMARY KEY("customer_id","location_id"),
	CONSTRAINT "customer_branch_stats_amounts_check" CHECK ("sales_count" >= 0 and "sales_total" >= 0 and "returns_total" >= 0)
);
--> statement-breakpoint
CREATE TABLE "customer_consent_events" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"channel" text NOT NULL,
	"from_state" text NOT NULL,
	"to_state" text NOT NULL,
	"source" text NOT NULL,
	"note" text,
	"by_user_id" varchar(24),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_consent_events_channel_check" CHECK ("channel" in ('sms', 'email')),
	CONSTRAINT "customer_consent_events_from_state_check" CHECK ("from_state" in ('not_asked', 'subscribed', 'unsubscribed', 'invalid')),
	CONSTRAINT "customer_consent_events_to_state_check" CHECK ("to_state" in ('not_asked', 'subscribed', 'unsubscribed', 'invalid')),
	CONSTRAINT "customer_consent_events_source_check" CHECK ("source" in ('in_store', 'pos', 'import', 'unsubscribe_link', 'carrier_stop', 'system'))
);
--> statement-breakpoint
CREATE TABLE "campaign_recipients" (
	"campaign_id" varchar(24),
	"customer_id" varchar(24),
	"channel" text,
	"to" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"skip_reason" text,
	"customer_message_id" varchar(24),
	"queued_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "campaign_recipients_pkey" PRIMARY KEY("campaign_id","customer_id","channel"),
	CONSTRAINT "campaign_recipients_channel_check" CHECK ("channel" in ('sms', 'email')),
	CONSTRAINT "campaign_recipients_status_check" CHECK ("status" in ('pending', 'queued', 'skipped', 'sent', 'delivered', 'failed')),
	CONSTRAINT "campaign_recipients_skip_reason_check" CHECK ("skip_reason" in ('no_consent', 'no_address', 'invalid', 'frequency', 'unsubscribed', 'daily_cap')),
	CONSTRAINT "campaign_recipients_skipped_check" CHECK (("status" = 'skipped') = ("skip_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "campaigns" (
	"id" varchar(24) PRIMARY KEY,
	"kind" text DEFAULT 'one_off' NOT NULL,
	"name" text NOT NULL,
	"channels" text[] DEFAULT '{}'::text[] NOT NULL,
	"template_id" varchar(24),
	"content_snapshot" jsonb,
	"audience" jsonb DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"scheduled_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"paused_reason" text,
	"created_by" varchar(24),
	"counts" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "campaigns_kind_check" CHECK ("kind" in ('one_off', 'automation')),
	CONSTRAINT "campaigns_status_check" CHECK ("status" in ('draft', 'scheduled', 'sending', 'paused', 'sent', 'cancelled')),
	CONSTRAINT "campaigns_channels_check" CHECK ("channels" <@ array['sms', 'email']::text[])
);
--> statement-breakpoint
CREATE TABLE "coupon_codes" (
	"code" text PRIMARY KEY,
	"coupon_id" varchar(24) NOT NULL,
	"customer_id" varchar(24),
	"campaign_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coupon_redemptions" (
	"id" varchar(24) PRIMARY KEY,
	"coupon_id" varchar(24) NOT NULL,
	"code" text NOT NULL,
	"sale_id" varchar(24) NOT NULL,
	"customer_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	"release_reason" text,
	CONSTRAINT "coupon_redemptions_amount_check" CHECK ("amount" >= 0),
	CONSTRAINT "coupon_redemptions_release_reason_check" CHECK ("release_reason" in ('void', 'return')),
	CONSTRAINT "coupon_redemptions_released_check" CHECK (("released_at" is null) = ("release_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "coupons" (
	"id" varchar(24) PRIMARY KEY,
	"code" text,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"value" numeric(19,4) NOT NULL,
	"min_spend" numeric(19,4) DEFAULT '0' NOT NULL,
	"max_discount" numeric(19,4),
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"total_limit" integer,
	"per_customer_limit" integer,
	"eligibility" jsonb DEFAULT '{"everyone":true}' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupons_type_check" CHECK ("type" in ('percent', 'amount')),
	CONSTRAINT "coupons_value_check" CHECK ("value" > 0 and ("type" <> 'percent' or "value" <= 100)),
	CONSTRAINT "coupons_amounts_check" CHECK ("min_spend" >= 0 and ("max_discount" is null or "max_discount" >= 0)),
	CONSTRAINT "coupons_limits_check" CHECK (("total_limit" is null or "total_limit" >= 1) and ("per_customer_limit" is null or "per_customer_limit" >= 1)),
	CONSTRAINT "coupons_dates_check" CHECK ("starts_at" is null or "ends_at" is null or "ends_at" > "starts_at")
);
--> statement-breakpoint
CREATE TABLE "customer_messages" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"channel" text NOT NULL,
	"kind" text NOT NULL,
	"event" text,
	"campaign_id" varchar(24),
	"template_id" varchar(24),
	"to" text NOT NULL,
	"body_or_subject" text NOT NULL,
	"segments" integer,
	"status" text DEFAULT 'queued' NOT NULL,
	"error" text,
	"sent_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_messages_channel_check" CHECK ("channel" in ('sms', 'email')),
	CONSTRAINT "customer_messages_kind_check" CHECK ("kind" in ('automatic', 'promotional', 'service')),
	CONSTRAINT "customer_messages_status_check" CHECK ("status" in ('queued', 'sent', 'delivered', 'failed', 'cancelled')),
	CONSTRAINT "customer_messages_segments_check" CHECK ("segments" is null or "segments" >= 0)
);
--> statement-breakpoint
CREATE TABLE "customer_segments" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"rules" jsonb DEFAULT '{}' NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_automations" (
	"key" text PRIMARY KEY,
	"is_enabled" boolean DEFAULT false NOT NULL,
	"channels" text[] DEFAULT '{}'::text[] NOT NULL,
	"template_id" varchar(24),
	"options" jsonb DEFAULT '{}' NOT NULL,
	"segment_id" varchar(24),
	"campaign_id" varchar(24),
	"coupon_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "marketing_automations_key_check" CHECK ("key" in ('birthday', 'win_back', 'first_purchase', 'tier_up')),
	CONSTRAINT "marketing_automations_channels_check" CHECK ("channels" <@ array['sms', 'email']::text[])
);
--> statement-breakpoint
CREATE TABLE "message_templates" (
	"id" varchar(24) PRIMARY KEY,
	"kind" text NOT NULL,
	"event" text,
	"name" text,
	"content" jsonb DEFAULT '{}' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_templates_kind_check" CHECK ("kind" in ('automatic', 'promotional')),
	CONSTRAINT "message_templates_event_check" CHECK (("kind" = 'automatic') = ("event" is not null))
);
--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD COLUMN "customer_message_id" varchar(24);--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "marketing" jsonb DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "sms_deliveries" ADD COLUMN "customer_message_id" varchar(24);--> statement-breakpoint
ALTER TABLE "customer_groups" ADD COLUMN "colour" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "sms_consent" text DEFAULT 'not_asked' NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "sms_consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "email_consent" text DEFAULT 'not_asked' NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "email_consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "birthday_month" integer;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "birthday_day" integer;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "birth_year" integer;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "language" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "loyalty_lifetime_points" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "customer_branch_stats_location_id_last_sale_at_idx" ON "customer_branch_stats" ("location_id","last_sale_at" DESC);--> statement-breakpoint
CREATE INDEX "customer_branch_stats_location_id_sales_total_idx" ON "customer_branch_stats" ("location_id","sales_total" DESC);--> statement-breakpoint
CREATE INDEX "customer_consent_events_customer_id_at_id_idx" ON "customer_consent_events" ("customer_id","at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "customers_loyalty_lifetime_points_idx" ON "customers" ("loyalty_lifetime_points");--> statement-breakpoint
CREATE INDEX "customers_birthday_idx" ON "customers" ("birthday_month","birthday_day") WHERE "birthday_month" is not null;--> statement-breakpoint
CREATE INDEX "campaign_recipients_campaign_id_status_idx" ON "campaign_recipients" ("campaign_id","status");--> statement-breakpoint
CREATE INDEX "campaign_recipients_customer_id_idx" ON "campaign_recipients" ("customer_id");--> statement-breakpoint
CREATE INDEX "campaign_recipients_customer_message_id_idx" ON "campaign_recipients" ("customer_message_id") WHERE "customer_message_id" is not null;--> statement-breakpoint
CREATE INDEX "campaigns_status_scheduled_at_idx" ON "campaigns" ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "campaigns_kind_created_at_idx" ON "campaigns" ("kind","created_at" DESC);--> statement-breakpoint
CREATE INDEX "coupon_codes_coupon_id_idx" ON "coupon_codes" ("coupon_id");--> statement-breakpoint
CREATE INDEX "coupon_codes_customer_id_idx" ON "coupon_codes" ("customer_id") WHERE "customer_id" is not null;--> statement-breakpoint
CREATE INDEX "coupon_codes_campaign_id_idx" ON "coupon_codes" ("campaign_id") WHERE "campaign_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "coupon_redemptions_sale_id_key" ON "coupon_redemptions" ("sale_id");--> statement-breakpoint
CREATE INDEX "coupon_redemptions_coupon_id_customer_id_idx" ON "coupon_redemptions" ("coupon_id","customer_id") WHERE "released_at" is null;--> statement-breakpoint
CREATE INDEX "coupon_redemptions_at_idx" ON "coupon_redemptions" ("at" DESC);--> statement-breakpoint
CREATE INDEX "coupon_redemptions_customer_id_idx" ON "coupon_redemptions" ("customer_id") WHERE "customer_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "coupons_code_key" ON "coupons" ("code") WHERE "code" is not null;--> statement-breakpoint
CREATE INDEX "coupons_is_active_created_at_idx" ON "coupons" ("is_active","created_at" DESC);--> statement-breakpoint
CREATE INDEX "customer_messages_customer_id_created_at_id_idx" ON "customer_messages" ("customer_id","created_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "customer_messages_campaign_id_idx" ON "customer_messages" ("campaign_id") WHERE "campaign_id" is not null;--> statement-breakpoint
CREATE INDEX "customer_messages_created_at_idx" ON "customer_messages" ("created_at");--> statement-breakpoint
CREATE INDEX "customer_segments_created_at_idx" ON "customer_segments" ("created_at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "message_templates_event_key" ON "message_templates" ("event") WHERE "event" is not null;--> statement-breakpoint
CREATE INDEX "message_templates_kind_created_at_idx" ON "message_templates" ("kind","created_at" DESC);--> statement-breakpoint
ALTER TABLE "customer_branch_stats" ADD CONSTRAINT "customer_branch_stats_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customer_branch_stats" ADD CONSTRAINT "customer_branch_stats_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customer_consent_events" ADD CONSTRAINT "customer_consent_events_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_consent_events" ADD CONSTRAINT "customer_consent_events_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id");--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_customer_message_id_fkey" FOREIGN KEY ("customer_message_id") REFERENCES "customer_messages"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "message_templates"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "coupon_codes" ADD CONSTRAINT "coupon_codes_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id");--> statement-breakpoint
ALTER TABLE "coupon_codes" ADD CONSTRAINT "coupon_codes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "coupon_codes" ADD CONSTRAINT "coupon_codes_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id");--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id");--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_messages" ADD CONSTRAINT "customer_messages_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_messages" ADD CONSTRAINT "customer_messages_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id");--> statement-breakpoint
ALTER TABLE "customer_messages" ADD CONSTRAINT "customer_messages_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "message_templates"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "customer_messages" ADD CONSTRAINT "customer_messages_sent_by_fkey" FOREIGN KEY ("sent_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_segments" ADD CONSTRAINT "customer_segments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "marketing_automations" ADD CONSTRAINT "marketing_automations_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "message_templates"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "marketing_automations" ADD CONSTRAINT "marketing_automations_segment_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "customer_segments"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "marketing_automations" ADD CONSTRAINT "marketing_automations_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id");--> statement-breakpoint
ALTER TABLE "marketing_automations" ADD CONSTRAINT "marketing_automations_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_groups" ADD CONSTRAINT "customer_groups_colour_check" CHECK ("colour" in ('slate', 'red', 'amber', 'green', 'teal', 'blue', 'violet', 'pink'));--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_sms_consent_check" CHECK ("sms_consent" in ('not_asked', 'subscribed', 'unsubscribed', 'invalid'));--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_email_consent_check" CHECK ("email_consent" in ('not_asked', 'subscribed', 'unsubscribed', 'invalid'));--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_birthday_check" CHECK (("birthday_month" is null) = ("birthday_day" is null)
        and ("birth_year" is null or "birthday_month" is not null)
        and ("birthday_month" is null or "birthday_month" between 1 and 12)
        and ("birthday_day" is null or "birthday_day" between 1 and case when "birthday_month" = 2 then 29 when "birthday_month" in (4, 6, 9, 11) then 30 else 31 end)
        and ("birth_year" is null or "birth_year" between 1900 and 2100));--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon'));--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check", ADD CONSTRAINT "notifications_type_check" CHECK ("type" in ('low_stock', 'purchase_due', 'bill_due', 'customer_due', 'register_left_open', 'oversold', 'sync_needs_review', 'cron_stale', 'system', 'store_credit_expiring', 'recurring_expense', 'out_of_stock', 'batch_expiring', 'payment_received'));--> statement-breakpoint
-- Hand-written below (docs/CRM_PLAN.md §6.3, W0).
--
-- A customer's consent history is written once and never edited or deleted,
-- as their notes: the same guard as the append-only migration, with the one
-- UPDATE a customer merge makes (moving `customer_id`) let through.
CREATE TRIGGER "customer_consent_events_append_only" BEFORE UPDATE OR DELETE ON "customer_consent_events"
FOR EACH ROW EXECUTE FUNCTION "append_only_guard"('Consent changes are never edited or deleted', 'customer_id');
--> statement-breakpoint
-- Backfill (P9): the points each customer earned and kept, by the rule of
-- lib/loyalty `lifetimePoints()`: earn rows plus the reversals of earn rows,
-- never below 0. `updated_at` is left as it was: no one edited the customer.
UPDATE "customers" AS c
SET "loyalty_lifetime_points" = greatest(0, t.points)
FROM (
  SELECT "customer_id", sum("points") AS points
  FROM "loyalty_transactions"
  WHERE "kind" = 'earn' OR ("kind" = 'reverse' AND "reverses" = 'earn')
  GROUP BY "customer_id"
) AS t
WHERE t."customer_id" = c."id";
--> statement-breakpoint
-- Backfill (P10): each customer's sales at each branch, as the Purchases tab
-- counts them (lib/customers/customer-purchases.ts): voided sales left out,
-- a return counted at the branch that took it.
INSERT INTO "customer_branch_stats" ("customer_id", "location_id", "sales_count", "sales_total", "returns_total", "first_sale_at", "last_sale_at")
SELECT "customer_id", "location_id", sum(sales_count), sum(sales_total), sum(returns_total), min(first_sale_at), max(last_sale_at)
FROM (
  SELECT "customer_id", "location_id", count(*) AS sales_count, sum("total") AS sales_total, 0 AS returns_total,
    min("sold_at") AS first_sale_at, max("sold_at") AS last_sale_at
  FROM "sales"
  WHERE "customer_id" IS NOT NULL AND "status" <> 'voided'
  GROUP BY "customer_id", "location_id"
  UNION ALL
  SELECT "customer_id", "location_id", 0, 0, sum("total"), NULL, NULL
  FROM "sale_returns"
  WHERE "customer_id" IS NOT NULL
  GROUP BY "customer_id", "location_id"
) AS per_branch
GROUP BY "customer_id", "location_id";
