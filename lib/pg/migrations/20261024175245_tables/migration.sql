CREATE TABLE "audit_logs" (
	"id" varchar(24) PRIMARY KEY,
	"action" text NOT NULL,
	"resource" text NOT NULL,
	"resource_id" text,
	"resource_name" text,
	"user_id" varchar(24),
	"user_email" text,
	"user_role" text,
	"changes_before" jsonb,
	"changes_after" jsonb,
	"changes_fields" text[],
	"changes_summary" text,
	"changes_summary_key" text,
	"changes_summary_values" jsonb,
	"metadata" jsonb DEFAULT '{}' NOT NULL,
	"success" boolean DEFAULT true NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_logs_action_check" CHECK ("action" in ('CREATE', 'UPDATE', 'DELETE', 'LOGIN', 'LOGOUT', 'LOGIN_FAILED', 'PASSWORD_CHANGE', 'PASSWORD_RESET', 'TWO_FACTOR_CHANGE', 'SETTINGS_CHANGE', 'STATUS_CHANGE', 'STATUS_OVERRIDE', 'ROLE_CHANGE', 'PERMISSION_CHANGE', 'APPROVAL', 'REJECTION', 'SUSPENSION', 'PAYMENT', 'REFUND', 'EXPORT', 'IMPORT', 'BULK_ACTION', 'INVITE_SENT')),
	CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan'))
);
--> statement-breakpoint
CREATE TABLE "auth_accounts" (
	"id" varchar(24) PRIMARY KEY,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" varchar(24) NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_rate_limits" (
	"id" varchar(24) PRIMARY KEY,
	"key" text NOT NULL,
	"count" integer NOT NULL,
	"last_request" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_sessions" (
	"id" varchar(24) PRIMARY KEY,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" varchar(24) NOT NULL,
	"client" text
);
--> statement-breakpoint
CREATE TABLE "auth_two_factors" (
	"id" varchar(24) PRIMARY KEY,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"user_id" varchar(24) NOT NULL,
	"verified" boolean DEFAULT true,
	"failed_verification_count" integer DEFAULT 0,
	"locked_until" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "auth_verifications" (
	"id" varchar(24) PRIMARY KEY,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cron_runs" (
	"job" text PRIMARY KEY,
	"last_run_at" timestamp with time zone NOT NULL,
	"last_status" text DEFAULT 'ok' NOT NULL,
	"last_error" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cron_runs_last_status_check" CHECK ("last_status" in ('ok', 'failed')),
	CONSTRAINT "cron_runs_consecutive_failures_check" CHECK ("consecutive_failures" >= 0)
);
--> statement-breakpoint
CREATE TABLE "email_deliveries" (
	"id" varchar(24) PRIMARY KEY,
	"to" text NOT NULL,
	"subject" text NOT NULL,
	"from" text,
	"reply_to" text,
	"html" text,
	"text" text,
	"attachments" jsonb,
	"category" text DEFAULT 'transactional' NOT NULL,
	"headers" jsonb,
	"dedupe_key" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 4 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"last_error" text,
	"hard_bounce" boolean,
	"provider_message_id" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_deliveries_status_check" CHECK ("status" in ('queued', 'sending', 'retrying', 'sent', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "idempotency_records" (
	"id" varchar(24) PRIMARY KEY,
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"route_id" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" text NOT NULL,
	"locked_at" timestamp with time zone NOT NULL,
	"response_status" integer,
	"response_body" text,
	"response_headers" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_records_status_check" CHECK ("status" in ('in_progress', 'done'))
);
--> statement-breakpoint
CREATE TABLE "login_attempts" (
	"id" varchar(24) PRIMARY KEY,
	"identifier" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_attempt" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" varchar(24) PRIMARY KEY,
	"user_id" varchar(24) NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"link" text,
	"data" jsonb,
	"dedupe_key" text,
	"is_read" boolean DEFAULT false NOT NULL,
	"is_archived" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_type_check" CHECK ("type" in ('low_stock', 'purchase_due', 'bill_due', 'customer_due', 'register_left_open', 'oversold', 'sync_needs_review', 'cron_stale', 'system', 'store_credit_expiring', 'recurring_expense', 'out_of_stock', 'batch_expiring'))
);
--> statement-breakpoint
CREATE TABLE "password_resets" (
	"id" varchar(24) PRIMARY KEY,
	"user_id" varchar(24) NOT NULL,
	"token" text NOT NULL,
	"purpose" text DEFAULT 'reset' NOT NULL,
	"channel" text,
	"expires_at" timestamp with time zone DEFAULT now() + interval '1 hour' NOT NULL,
	"used" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "password_resets_purpose_check" CHECK ("purpose" in ('reset', 'invite')),
	CONSTRAINT "password_resets_channel_check" CHECK ("channel" in ('email', 'sms'))
);
--> statement-breakpoint
CREATE TABLE "phone_otps" (
	"id" varchar(24) PRIMARY KEY,
	"phone" text NOT NULL,
	"purpose" text NOT NULL,
	"user_id" varchar(24),
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phone_otps_purpose_check" CHECK ("purpose" in ('recovery', 'verify'))
);
--> statement-breakpoint
CREATE TABLE "rate_limit_counters" (
	"key" text PRIMARY KEY,
	"count" integer DEFAULT 0 NOT NULL,
	"reset_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"permissions" text[] DEFAULT '{}'::text[] NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"home_page" text,
	"dashboard_focus" text,
	"assigned_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"dismissed_preset_keys" text[],
	"catalogue_keys" text[],
	"limits" jsonb,
	"limits_updated_at" timestamp with time zone,
	"sign_in_hours" jsonb,
	"require_two_factor" boolean,
	"security_updated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roles_home_page_check" CHECK ("home_page" in ('dashboard', 'pos')),
	CONSTRAINT "roles_dashboard_focus_check" CHECK ("dashboard_focus" in ('overview', 'till', 'stock', 'purchasing', 'finance'))
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" varchar(24) PRIMARY KEY,
	"key" text DEFAULT 'singleton' NOT NULL,
	"general" jsonb DEFAULT '{}' NOT NULL,
	"appearance" jsonb DEFAULT '{}' NOT NULL,
	"email" jsonb DEFAULT '{}' NOT NULL,
	"sms" jsonb DEFAULT '{}' NOT NULL,
	"maintenance" jsonb DEFAULT '{}' NOT NULL,
	"security" jsonb DEFAULT '{}' NOT NULL,
	"storage" jsonb DEFAULT '{}' NOT NULL,
	"tax" jsonb DEFAULT '{}' NOT NULL,
	"numbering" jsonb DEFAULT '{}' NOT NULL,
	"receipt" jsonb DEFAULT '{}' NOT NULL,
	"tenders" jsonb DEFAULT '{}' NOT NULL,
	"pos" jsonb DEFAULT '{}' NOT NULL,
	"inventory" jsonb DEFAULT '{}' NOT NULL,
	"loyalty" jsonb DEFAULT '{}' NOT NULL,
	"gift_cards" jsonb DEFAULT '{}' NOT NULL,
	"accounting" jsonb DEFAULT '{}' NOT NULL,
	"notifications" jsonb DEFAULT '{}' NOT NULL,
	"installed_at" timestamp with time zone,
	"install_claimed_at" timestamp with time zone,
	"section_revisions" jsonb DEFAULT '{}' NOT NULL,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_key_check" CHECK ("key" = 'singleton')
);
--> statement-breakpoint
CREATE TABLE "sms_deliveries" (
	"id" varchar(24) PRIMARY KEY,
	"to" text NOT NULL,
	"body" text NOT NULL,
	"category" text DEFAULT 'notification' NOT NULL,
	"dedupe_key" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 4 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"provider" text DEFAULT 'twilio' NOT NULL,
	"provider_message_id" text,
	"segments" integer,
	"error_code" text,
	"last_error" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sms_deliveries_status_check" CHECK ("status" in ('queued', 'sending', 'retrying', 'sent', 'delivered', 'undelivered', 'failed')),
	CONSTRAINT "sms_deliveries_provider_check" CHECK ("provider" in ('twilio', 'http'))
);
--> statement-breakpoint
CREATE TABLE "user_branch_roles" (
	"user_id" varchar(24),
	"location_id" varchar(24),
	"role_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "user_branch_roles_pkey" PRIMARY KEY("user_id","location_id")
);
--> statement-breakpoint
CREATE TABLE "user_extra_roles" (
	"user_id" varchar(24),
	"role_id" varchar(24),
	"position" integer NOT NULL,
	CONSTRAINT "user_extra_roles_pkey" PRIMARY KEY("user_id","role_id")
);
--> statement-breakpoint
CREATE TABLE "user_locations" (
	"user_id" varchar(24),
	"location_id" varchar(24),
	"position" integer NOT NULL,
	CONSTRAINT "user_locations_pkey" PRIMARY KEY("user_id","location_id")
);
--> statement-breakpoint
CREATE TABLE "user_registers" (
	"user_id" varchar(24),
	"register_id" varchar(24),
	"position" integer NOT NULL,
	CONSTRAINT "user_registers_pkey" PRIMARY KEY("user_id","register_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"image_key" text,
	"role_id" varchar(24),
	"is_owner" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"two_factor_enabled" boolean DEFAULT false NOT NULL,
	"pos_pin_hash" text,
	"pos_pin_salt" text,
	"pos_pin_set_at" timestamp with time zone,
	"pos_pin_failed_attempts" integer DEFAULT 0 NOT NULL,
	"pos_pin_locked_until" timestamp with time zone,
	"preferences" jsonb DEFAULT '{}' NOT NULL,
	"job_title" text,
	"commission_rate" numeric(9,4),
	"sales_targets" jsonb,
	"phone" text,
	"phone_verified" text,
	"phone_verified_at" timestamp with time zone,
	"note_entries" jsonb DEFAULT '[]' NOT NULL,
	"access_ends_at" timestamp with time zone,
	"access_end_warned_for" timestamp with time zone,
	"access_end_logged_for" timestamp with time zone,
	"sign_in_extension_until" timestamp with time zone,
	"sign_in_extension_granted_by_id" varchar(24),
	"sign_in_extension_granted_by_name" text,
	"sign_in_extension_granted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_status_check" CHECK ("status" in ('active', 'suspended')),
	CONSTRAINT "users_commission_rate_check" CHECK ("commission_rate" between 0 and 100),
	CONSTRAINT "users_pos_pin_check" CHECK (("pos_pin_hash" is null) = ("pos_pin_salt" is null) and ("pos_pin_hash" is null) = ("pos_pin_set_at" is null)),
	CONSTRAINT "users_sign_in_extension_check" CHECK (("sign_in_extension_until" is null) = ("sign_in_extension_granted_by_id" is null) and ("sign_in_extension_until" is null) = ("sign_in_extension_granted_at" is null) and ("sign_in_extension_until" is null) = ("sign_in_extension_granted_by_name" is null))
);
--> statement-breakpoint
CREATE TABLE "barcode_registry" (
	"id" varchar(24) PRIMARY KEY,
	"value" text NOT NULL,
	"value_normalized" text NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"format" text NOT NULL,
	"source" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "barcode_registry_format_check" CHECK ("format" in ('ean13', 'upca', 'gtin14', 'code128')),
	CONSTRAINT "barcode_registry_source_check" CHECK ("source" in ('manufacturer', 'gs1', 'internal'))
);
--> statement-breakpoint
CREATE TABLE "brands" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"logo" text,
	"website" text,
	"order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"product_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"image" text,
	"parent_id" varchar(24),
	"tax_group_id" varchar(24),
	"loyalty_earn_percent" numeric(9,4),
	"order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"product_count" integer DEFAULT 0 NOT NULL,
	"options" jsonb DEFAULT '[]' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "global_variants" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"type" text DEFAULT 'text' NOT NULL,
	"values" jsonb DEFAULT '[]' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "global_variants_type_check" CHECK ("type" in ('text', 'color'))
);
--> statement-breakpoint
CREATE TABLE "invoice_templates" (
	"id" varchar(24) PRIMARY KEY,
	"category" text NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"preset_key" text,
	"locale" text DEFAULT 'en' NOT NULL,
	"canvas" jsonb NOT NULL,
	"format" jsonb NOT NULL,
	"elements" jsonb DEFAULT '[]' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"schema_version" integer NOT NULL,
	"created_by" text,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_templates_category_check" CHECK ("category" in ('receipt', 'invoice')),
	CONSTRAINT "invoice_templates_locale_check" CHECK ("locale" in ('en', 'bn', 'ar', 'es', 'fr', 'de', 'tr', 'hi', 'nl', 'zh', 'ja', 'zu', 'xh', 'af', 'sw', 'ha', 'yo', 'ig'))
);
--> statement-breakpoint
CREATE TABLE "locations" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"code" text,
	"address" text,
	"phone" text,
	"email" text,
	"receipt_header" text,
	"receipt_footer" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sells_at_counter" boolean DEFAULT true NOT NULL,
	"stocks_inventory" boolean DEFAULT true NOT NULL,
	"stock_from_location_id" varchar(24),
	"accepts_returns" boolean DEFAULT true NOT NULL,
	"default_tax_group_id" varchar(24),
	"timezone" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_available_at" (
	"product_id" varchar(24),
	"location_id" varchar(24),
	"position" integer NOT NULL,
	CONSTRAINT "product_available_at_pkey" PRIMARY KEY("product_id","location_id")
);
--> statement-breakpoint
CREATE TABLE "product_branch_prices" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"price" numeric(19,4) NOT NULL,
	"compare_price" numeric(19,4),
	CONSTRAINT "product_branch_prices_product_location_variant_key" UNIQUE NULLS NOT DISTINCT("product_id","location_id","variant_id")
);
--> statement-breakpoint
CREATE TABLE "product_group_prices" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"group_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"price" numeric(19,4) NOT NULL,
	CONSTRAINT "product_group_prices_product_group_variant_key" UNIQUE NULLS NOT DISTINCT("product_id","group_id","variant_id")
);
--> statement-breakpoint
CREATE TABLE "product_variants" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"sku" text,
	"sku_normalized" text,
	"barcode" text,
	"barcode_normalized" text,
	"barcode_format" text,
	"barcode_source" text,
	"price" numeric(19,4) NOT NULL,
	"compare_price" numeric(19,4),
	"cost" numeric(19,4),
	"stock" numeric(20,6) DEFAULT '0' NOT NULL,
	"option_values" jsonb DEFAULT '[]' NOT NULL,
	"image" text,
	"media_id" text,
	"reorder_level" numeric(20,6),
	CONSTRAINT "product_variants_barcode_format_check" CHECK ("barcode_format" in ('ean13', 'upca', 'gtin14', 'code128')),
	CONSTRAINT "product_variants_barcode_source_check" CHECK ("barcode_source" in ('manufacturer', 'gs1', 'internal'))
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"kind" text DEFAULT 'stock' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"description" text,
	"notes" text,
	"sku" text,
	"sku_normalized" text,
	"barcode" text,
	"barcode_normalized" text,
	"barcode_format" text,
	"barcode_source" text,
	"category_id" varchar(24),
	"brand_id" varchar(24),
	"unit_id" varchar(24),
	"tax_group_id" varchar(24),
	"loyalty_earn_percent" numeric(9,4),
	"charge_tax" boolean DEFAULT true NOT NULL,
	"track_stock" boolean DEFAULT true NOT NULL,
	"allow_negative" boolean DEFAULT false NOT NULL,
	"track_batches" boolean DEFAULT false NOT NULL,
	"reorder_level" numeric(20,6),
	"default_supplier_id" varchar(24),
	"price" numeric(19,4) NOT NULL,
	"compare_price" numeric(19,4),
	"cost" numeric(19,4),
	"price_range_min" numeric(19,4),
	"price_range_max" numeric(19,4),
	"options" jsonb DEFAULT '[]' NOT NULL,
	"media" jsonb DEFAULT '[]' NOT NULL,
	"images" text[] DEFAULT '{}'::text[] NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"external_ids" jsonb,
	"stock" numeric(20,6) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_kind_check" CHECK ("kind" in ('stock', 'service', 'gift_card')),
	CONSTRAINT "products_status_check" CHECK ("status" in ('active', 'draft', 'archived')),
	CONSTRAINT "products_barcode_format_check" CHECK ("barcode_format" in ('ean13', 'upca', 'gtin14', 'code128')),
	CONSTRAINT "products_barcode_source_check" CHECK ("barcode_source" in ('manufacturer', 'gs1', 'internal'))
);
--> statement-breakpoint
CREATE TABLE "registers" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"receipt_prefix" text,
	"printer_profile" text,
	"drawer_kick" boolean DEFAULT true NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tax_group_components" (
	"id" varchar(24) PRIMARY KEY,
	"tax_group_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"rate_id" varchar(24) NOT NULL,
	"compound" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tax_groups" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"code" text,
	"description" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tax_rates" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"code" text,
	"rate" numeric(9,4) NOT NULL,
	"scheduled_rate" numeric(9,4),
	"scheduled_from" timestamp with time zone,
	"description" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "units" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"symbol" text NOT NULL,
	"decimals" smallint DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customer_groups" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"description" text,
	"discount_percent" numeric(9,4) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_groups_discount_percent_check" CHECK ("discount_percent" >= 0 and "discount_percent" <= 100)
);
--> statement-breakpoint
CREATE TABLE "customer_notes" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"body" text NOT NULL,
	"author_id" varchar(24) NOT NULL,
	"author_name" text NOT NULL,
	"client_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customer_search_keys" (
	"customer_id" varchar(24),
	"kind" text,
	"key" text,
	CONSTRAINT "customer_search_keys_pkey" PRIMARY KEY("customer_id","kind","key"),
	CONSTRAINT "customer_search_keys_kind_check" CHECK ("kind" in ('name', 'phone'))
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"phone" text,
	"email" text,
	"company" text,
	"tax_id" text,
	"address" jsonb,
	"group_id" varchar(24),
	"tax_exempt" boolean DEFAULT false NOT NULL,
	"credit_limit" numeric(19,4) DEFAULT '0' NOT NULL,
	"payment_terms_days" integer DEFAULT 0 NOT NULL,
	"balance_due" numeric(19,4) DEFAULT '0' NOT NULL,
	"balance_store_credit" numeric(19,4) DEFAULT '0' NOT NULL,
	"balance_loyalty_points" bigint DEFAULT 0 NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"source" text DEFAULT 'backoffice' NOT NULL,
	"created_by" varchar(24),
	"created_location_id" varchar(24),
	"client_request_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_credit_limit_check" CHECK ("credit_limit" >= 0),
	CONSTRAINT "customers_payment_terms_days_check" CHECK ("payment_terms_days" >= 0),
	CONSTRAINT "customers_balance_store_credit_check" CHECK ("balance_store_credit" >= 0),
	CONSTRAINT "customers_source_check" CHECK ("source" in ('pos', 'backoffice', 'import'))
);
--> statement-breakpoint
CREATE TABLE "store_credit_accounts" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"currency" text NOT NULL,
	"balance" numeric(19,4) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_credit_accounts_balance_check" CHECK ("balance" >= 0)
);
--> statement-breakpoint
CREATE TABLE "store_credit_transactions" (
	"id" varchar(24) PRIMARY KEY,
	"account_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"currency" text NOT NULL,
	"type" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"remaining" numeric(19,4),
	"expires_at" timestamp with time zone,
	"lots" jsonb,
	"status" text,
	"source" text NOT NULL,
	"sale_id" varchar(24),
	"return_id" varchar(24),
	"location_id" varchar(24),
	"held_until" timestamp with time zone,
	"note" text,
	"created_by" text,
	"created_by_name" text,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_credit_transactions_amount_check" CHECK ("amount" >= 0),
	CONSTRAINT "store_credit_transactions_remaining_check" CHECK ("remaining" >= 0),
	CONSTRAINT "store_credit_transactions_type_check" CHECK ("type" in ('issue', 'redeem', 'expire')),
	CONSTRAINT "store_credit_transactions_status_check" CHECK ("status" in ('held', 'spent', 'released')),
	CONSTRAINT "store_credit_transactions_source_check" CHECK ("source" in ('return_refund', 'sale_reversal', 'goodwill', 'opening_balance', 'sale', 'adjustment', 'expiry', 'gift_card_transfer', 'exchange_credit'))
);
--> statement-breakpoint
CREATE TABLE "supplier_notes" (
	"id" varchar(24) PRIMARY KEY,
	"supplier_id" varchar(24) NOT NULL,
	"body" text NOT NULL,
	"author_id" varchar(24) NOT NULL,
	"author_name" text NOT NULL,
	"client_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supplier_search_keys" (
	"supplier_id" varchar(24),
	"kind" text,
	"key" text,
	CONSTRAINT "supplier_search_keys_pkey" PRIMARY KEY("supplier_id","kind","key"),
	CONSTRAINT "supplier_search_keys_kind_check" CHECK ("kind" in ('name', 'phone'))
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" varchar(24) PRIMARY KEY,
	"name" text NOT NULL,
	"code" text,
	"contact_name" text,
	"phone" text,
	"email" text,
	"website" text,
	"address" jsonb,
	"tax_id" text,
	"payment_terms_days" integer DEFAULT 0 NOT NULL,
	"balance_payable" numeric(19,4) DEFAULT '0' NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppliers_payment_terms_days_check" CHECK ("payment_terms_days" >= 0)
);
--> statement-breakpoint
CREATE TABLE "goods_receipt_lines" (
	"id" varchar(24) PRIMARY KEY,
	"goods_receipt_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"purchase_order_line_id" varchar(24),
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"product_name" varchar(200) NOT NULL,
	"variant_name" varchar(200),
	"sku" varchar(80),
	"unit_name" varchar(60) DEFAULT 'Piece' NOT NULL,
	"unit_symbol" varchar(20) DEFAULT 'pc' NOT NULL,
	"unit_decimals" smallint DEFAULT 0 NOT NULL,
	"quantity" numeric(20,6) NOT NULL,
	"unit_cost" numeric(21,6) NOT NULL,
	"tax_group_id" varchar(24),
	"billed_quantity" numeric(20,6) DEFAULT '0' NOT NULL,
	"returned_quantity" numeric(20,6) DEFAULT '0' NOT NULL,
	"batch_number" varchar(60),
	"expiry_date" date,
	"reversed_unit_cost" numeric(21,6),
	CONSTRAINT "goods_receipt_lines_goods_receipt_id_position_unique" UNIQUE("goods_receipt_id","position")
);
--> statement-breakpoint
CREATE TABLE "goods_receipts" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL UNIQUE,
	"supplier_id" varchar(24) NOT NULL,
	"supplier_name" varchar(200) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"purchase_order_id" varchar(24),
	"purchase_order_number" varchar(40),
	"received_at" timestamp with time zone NOT NULL,
	"currency" varchar(3) NOT NULL,
	"total_value" numeric(19,4) DEFAULT '0' NOT NULL,
	"billing_status" text DEFAULT 'unbilled' NOT NULL,
	"supplier_reference" varchar(120),
	"note" varchar(2000),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"status" text DEFAULT 'posted' NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" varchar(120),
	"reversal_reason" varchar(500),
	"reversed_stock_value" numeric(19,4),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goods_receipts_billing_status_check" CHECK ("billing_status" in ('unbilled', 'partially_billed', 'billed')),
	CONSTRAINT "goods_receipts_status_check" CHECK ("status" in ('posted', 'reversed'))
);
--> statement-breakpoint
CREATE TABLE "purchase_order_lines" (
	"id" varchar(24) PRIMARY KEY,
	"purchase_order_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"product_name" varchar(200) NOT NULL,
	"variant_name" varchar(200),
	"sku" varchar(80),
	"unit_name" varchar(60) DEFAULT 'Piece' NOT NULL,
	"unit_symbol" varchar(20) DEFAULT 'pc' NOT NULL,
	"unit_decimals" smallint DEFAULT 0 NOT NULL,
	"quantity" numeric(20,6) NOT NULL,
	"unit_cost" numeric(21,6) NOT NULL,
	"tax" jsonb DEFAULT '{"groupId":null,"rate":0,"inclusive":false,"taxable":0,"tax":0,"components":[]}' NOT NULL,
	"received_quantity" numeric(20,6) DEFAULT '0' NOT NULL,
	CONSTRAINT "purchase_order_lines_purchase_order_id_position_unique" UNIQUE("purchase_order_id","position")
);
--> statement-breakpoint
CREATE TABLE "purchase_orders" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL UNIQUE,
	"supplier_id" varchar(24) NOT NULL,
	"supplier_name" varchar(200) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"order_date" timestamp with time zone NOT NULL,
	"expected_date" timestamp with time zone,
	"prices_include_tax" boolean DEFAULT false NOT NULL,
	"currency" varchar(3) NOT NULL,
	"subtotal" numeric(19,4) DEFAULT '0' NOT NULL,
	"tax_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"total" numeric(19,4) DEFAULT '0' NOT NULL,
	"supplier_reference" varchar(120),
	"note" varchar(2000),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"sent_at" timestamp with time zone,
	"sent_by_user_id" varchar(24),
	"sent_by_name" varchar(120),
	"closed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"events" jsonb DEFAULT '[]' NOT NULL,
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_orders_status_check" CHECK ("status" in ('draft', 'sent', 'partially_received', 'received', 'closed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "purchase_return_applications" (
	"id" varchar(24) PRIMARY KEY,
	"purchase_return_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"bill_id" varchar(24) NOT NULL,
	"bill_number" varchar(40) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"at" timestamp with time zone,
	"batch" varchar(200),
	"location_id" varchar(24),
	"by_user_id" varchar(24),
	"by_name" varchar(120),
	CONSTRAINT "purchase_return_applications_purchase_return_id_position_unique" UNIQUE("purchase_return_id","position")
);
--> statement-breakpoint
CREATE TABLE "purchase_return_billed_parts" (
	"id" varchar(24) PRIMARY KEY,
	"purchase_return_line_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"bill_id" varchar(24) NOT NULL,
	"bill_number" varchar(40) NOT NULL,
	"bill_line_id" varchar(24) NOT NULL,
	"quantity" numeric(20,6) NOT NULL,
	"unit_taxable" numeric(21,6) NOT NULL,
	"taxable" numeric(19,4) NOT NULL,
	"tax" numeric(19,4) DEFAULT '0' NOT NULL,
	"total" numeric(19,4) NOT NULL,
	CONSTRAINT "purchase_return_billed_parts_purchase_return_line_id_position_unique" UNIQUE("purchase_return_line_id","position")
);
--> statement-breakpoint
CREATE TABLE "purchase_return_lines" (
	"id" varchar(24) PRIMARY KEY,
	"purchase_return_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"goods_receipt_line_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"product_name" varchar(200) NOT NULL,
	"variant_name" varchar(200),
	"sku" varchar(80),
	"unit_name" varchar(60) DEFAULT 'Piece' NOT NULL,
	"unit_symbol" varchar(20) DEFAULT 'pc' NOT NULL,
	"unit_decimals" smallint DEFAULT 0 NOT NULL,
	"quantity" numeric(20,6) NOT NULL,
	"unit_cost" numeric(21,6) NOT NULL,
	"stock_unit_cost" numeric(21,6),
	"from_unbilled_quantity" numeric(20,6) DEFAULT '0' NOT NULL,
	"from_billed_quantity" numeric(20,6) DEFAULT '0' NOT NULL,
	"unbilled_value" numeric(19,4) DEFAULT '0' NOT NULL,
	CONSTRAINT "purchase_return_lines_purchase_return_id_position_unique" UNIQUE("purchase_return_id","position")
);
--> statement-breakpoint
CREATE TABLE "purchase_return_refunds" (
	"id" varchar(24) PRIMARY KEY,
	"purchase_return_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"account_id" varchar(24) NOT NULL,
	"account_location_id" varchar(24),
	"method" varchar(60),
	"reference" varchar(120),
	"note" varchar(2000),
	"by_user_id" varchar(24),
	"by_name" varchar(120),
	"key" varchar(200),
	CONSTRAINT "purchase_return_refunds_purchase_return_id_position_unique" UNIQUE("purchase_return_id","position")
);
--> statement-breakpoint
CREATE TABLE "purchase_returns" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL UNIQUE,
	"supplier_id" varchar(24) NOT NULL,
	"supplier_name" varchar(200) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"goods_receipt_id" varchar(24) NOT NULL,
	"goods_receipt_number" varchar(40) NOT NULL,
	"returned_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	"currency" varchar(3) NOT NULL,
	"total_value" numeric(19,4) DEFAULT '0' NOT NULL,
	"unbilled_value" numeric(19,4) DEFAULT '0' NOT NULL,
	"billed_taxable" numeric(19,4) DEFAULT '0' NOT NULL,
	"billed_tax" numeric(19,4) DEFAULT '0' NOT NULL,
	"payable_credit" numeric(19,4) DEFAULT '0' NOT NULL,
	"unapplied_credit" numeric(19,4) DEFAULT '0' NOT NULL,
	"refunded_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"credit_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"note" varchar(2000),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_returns_reason_check" CHECK ("reason" in ('damaged', 'wrong_item', 'expired', 'excess', 'quality', 'other'))
);
--> statement-breakpoint
CREATE TABLE "stock_adjustment_lines" (
	"id" varchar(24) PRIMARY KEY,
	"stock_adjustment_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"product_name" varchar(200) NOT NULL,
	"variant_name" varchar(200),
	"sku" varchar(80),
	"qty_change" numeric(20,6) NOT NULL,
	"qty_before" numeric(20,6),
	"qty_after" numeric(20,6),
	"unit_cost" numeric(21,6),
	"batch_number" varchar(60),
	"expiry_date" date,
	"batch_moves" jsonb,
	CONSTRAINT "stock_adjustment_lines_stock_adjustment_id_position_unique" UNIQUE("stock_adjustment_id","position")
);
--> statement-breakpoint
CREATE TABLE "stock_adjustments" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL UNIQUE,
	"location_id" varchar(24) NOT NULL,
	"reason" text NOT NULL,
	"note" varchar(500),
	"status" text DEFAULT 'applied' NOT NULL,
	"movement_kind" text DEFAULT 'adjustment' NOT NULL,
	"total_qty_change" numeric(20,6) DEFAULT '0' NOT NULL,
	"total_value_change" numeric(21,6),
	"source_kind" text,
	"source_id" varchar(24),
	"source_number" varchar(60),
	"requested_by_user_id" varchar(24),
	"requested_by_name" varchar(120),
	"decided_by_user_id" varchar(24),
	"decided_by_name" varchar(120),
	"decided_at" timestamp with time zone,
	"decision_note" varchar(500),
	"applied_at" timestamp with time zone,
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_adjustments_reason_check" CHECK ("reason" in ('correction', 'damaged', 'expired', 'lost', 'theft', 'found', 'internal_use', 'other', 'count', 'transfer_rejected')),
	CONSTRAINT "stock_adjustments_status_check" CHECK ("status" in ('pending', 'applied', 'rejected')),
	CONSTRAINT "stock_adjustments_movement_kind_check" CHECK ("movement_kind" in ('adjustment', 'count')),
	CONSTRAINT "stock_adjustments_source_kind_check" CHECK ("source_kind" in ('manual', 'inventory_screen', 'stock_count', 'transfer'))
);
--> statement-breakpoint
CREATE TABLE "stock_batches" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"number" varchar(60) NOT NULL,
	"expiry" date,
	"on_hand" numeric(20,6) DEFAULT '0' NOT NULL,
	"unit_cost" numeric(21,6),
	"received_at" timestamp with time zone NOT NULL,
	"last_movement_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_batches_item_number_key" UNIQUE NULLS NOT DISTINCT("product_id","variant_id","location_id","number")
);
--> statement-breakpoint
CREATE TABLE "stock_count_lines" (
	"id" varchar(24) PRIMARY KEY,
	"stock_count_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"product_name" varchar(200) NOT NULL,
	"variant_name" varchar(200),
	"sku" varchar(80),
	"barcode" varchar(80),
	"expected" numeric(20,6) DEFAULT '0' NOT NULL,
	"expected_at" timestamp with time zone,
	"counted" numeric(20,6),
	"counted_at" timestamp with time zone,
	"counted_by_user_id" varchar(24),
	"counted_by_name" varchar(120),
	"superseded_by" varchar(60),
	"batch_counts" jsonb,
	"no_batch_counted" numeric(20,6),
	CONSTRAINT "stock_count_lines_stock_count_id_position_unique" UNIQUE("stock_count_id","position")
);
--> statement-breakpoint
CREATE TABLE "stock_counts" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL UNIQUE,
	"location_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'counting' NOT NULL,
	"scope" text DEFAULT 'partial' NOT NULL,
	"note" varchar(1000),
	"started_by_user_id" varchar(24),
	"started_by_name" varchar(120),
	"submitted_at" timestamp with time zone,
	"submitted_by_user_id" varchar(24),
	"submitted_by_name" varchar(120),
	"decided_at" timestamp with time zone,
	"decided_by_user_id" varchar(24),
	"decided_by_name" varchar(120),
	"cancelled_at" timestamp with time zone,
	"adjustment_id" varchar(24),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_counts_status_check" CHECK ("status" in ('counting', 'submitted', 'approved', 'cancelled')),
	CONSTRAINT "stock_counts_scope_check" CHECK ("scope" in ('full', 'partial'))
);
--> statement-breakpoint
CREATE TABLE "stock_levels" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"on_hand" numeric(20,6) DEFAULT '0' NOT NULL,
	"avg_cost" numeric(21,6),
	"reorder_level" numeric(20,6),
	"bin" varchar(40),
	"last_movement_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_levels_item_key" UNIQUE NULLS NOT DISTINCT("product_id","variant_id","location_id")
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" varchar(24) PRIMARY KEY,
	"key" varchar(240) NOT NULL UNIQUE,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"location_id" varchar(24) NOT NULL,
	"qty" numeric(20,6) NOT NULL,
	"unit_cost" numeric(21,6),
	"qty_after" numeric(20,6) NOT NULL,
	"avg_cost_after" numeric(21,6),
	"oversold" boolean DEFAULT false NOT NULL,
	"source_kind" text,
	"source_id" varchar(24),
	"source_number" varchar(60),
	"actor_user_id" varchar(24),
	"actor_name" varchar(120),
	"reason" varchar(300),
	"batch_id" varchar(60),
	"batches" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_kind_check" CHECK ("kind" in ('opening', 'sale', 'sale_return', 'purchase_receipt', 'purchase_return', 'adjustment', 'count', 'transfer_out', 'transfer_in')),
	CONSTRAINT "stock_movements_source_kind_check" CHECK ("source_kind" in ('sale', 'sale_return', 'goods_receipt', 'purchase_return', 'stock_adjustment', 'stock_count', 'transfer', 'opening_import', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "supplier_bill_credits" (
	"id" varchar(24) PRIMARY KEY,
	"supplier_bill_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"purchase_return_id" varchar(24) NOT NULL,
	"purchase_return_number" varchar(40) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "supplier_bill_credits_supplier_bill_id_position_unique" UNIQUE("supplier_bill_id","position")
);
--> statement-breakpoint
CREATE TABLE "supplier_bill_goods_receipts" (
	"supplier_bill_id" varchar(24),
	"goods_receipt_id" varchar(24),
	CONSTRAINT "supplier_bill_goods_receipts_pkey" PRIMARY KEY("supplier_bill_id","goods_receipt_id")
);
--> statement-breakpoint
CREATE TABLE "supplier_bill_lines" (
	"id" varchar(24) PRIMARY KEY,
	"supplier_bill_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"goods_receipt_id" varchar(24),
	"goods_receipt_line_id" varchar(24),
	"goods_receipt_number" varchar(40),
	"product_id" varchar(24),
	"variant_id" varchar(24),
	"description" varchar(300) NOT NULL,
	"sku" varchar(80),
	"quantity" numeric(20,6) NOT NULL,
	"unit_price" numeric(21,6) NOT NULL,
	"received_unit_cost" numeric(21,6),
	"tax" jsonb DEFAULT '{"groupId":null,"rate":0,"inclusive":false,"taxable":0,"tax":0,"components":[]}' NOT NULL,
	"taxable" numeric(19,4) NOT NULL,
	"tax_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"total" numeric(19,4) NOT NULL,
	"variance" numeric(19,4),
	"credited_quantity" numeric(20,6) DEFAULT '0' NOT NULL,
	"credited_taxable" numeric(19,4) DEFAULT '0' NOT NULL,
	"credited_tax" numeric(19,4) DEFAULT '0' NOT NULL,
	CONSTRAINT "supplier_bill_lines_supplier_bill_id_position_unique" UNIQUE("supplier_bill_id","position"),
	CONSTRAINT "supplier_bill_lines_kind_check" CHECK ("kind" in ('goods', 'charge'))
);
--> statement-breakpoint
CREATE TABLE "supplier_bill_payments" (
	"id" varchar(24) PRIMARY KEY,
	"supplier_bill_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"payment_id" varchar(24) NOT NULL,
	"payment_number" varchar(40) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"reversed_at" timestamp with time zone,
	CONSTRAINT "supplier_bill_payments_supplier_bill_id_position_unique" UNIQUE("supplier_bill_id","position")
);
--> statement-breakpoint
CREATE TABLE "supplier_bills" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL UNIQUE,
	"kind" text NOT NULL,
	"supplier_id" varchar(24) NOT NULL,
	"supplier_name" varchar(200) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"supplier_reference" varchar(120),
	"supplier_reference_key" varchar(120),
	"bill_date" timestamp with time zone NOT NULL,
	"due_date" timestamp with time zone NOT NULL,
	"prices_include_tax" boolean DEFAULT false NOT NULL,
	"currency" varchar(3) NOT NULL,
	"subtotal" numeric(19,4) DEFAULT '0' NOT NULL,
	"tax_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"total" numeric(19,4) DEFAULT '0' NOT NULL,
	"by_rate" jsonb DEFAULT '[]' NOT NULL,
	"variance_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"paid_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"credited_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"due_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'unpaid' NOT NULL,
	"note" varchar(2000),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"voided_at" timestamp with time zone,
	"voided_by_user_id" varchar(24),
	"voided_by_name" varchar(120),
	"void_reason" varchar(500),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_bills_kind_check" CHECK ("kind" in ('receipts', 'direct')),
	CONSTRAINT "supplier_bills_status_check" CHECK ("status" in ('unpaid', 'partially_paid', 'paid', 'void'))
);
--> statement-breakpoint
CREATE TABLE "supplier_payment_allocations" (
	"id" varchar(24) PRIMARY KEY,
	"supplier_payment_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"bill_id" varchar(24),
	"opening_due_id" varchar(24),
	"bill_number" varchar(40) NOT NULL,
	"location_id" varchar(24),
	"amount" numeric(19,4) NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"batch" varchar(200),
	"by_user_id" varchar(24),
	"by_name" varchar(120),
	CONSTRAINT "supplier_payment_allocations_supplier_payment_id_position_unique" UNIQUE("supplier_payment_id","position"),
	CONSTRAINT "supplier_payment_allocations_target_check" CHECK ("bill_id" is not null or "opening_due_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "supplier_payment_refunds" (
	"id" varchar(24) PRIMARY KEY,
	"supplier_payment_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"account_id" varchar(24) NOT NULL,
	"account_location_id" varchar(24),
	"method" varchar(60),
	"reference" varchar(120),
	"note" varchar(2000),
	"by_user_id" varchar(24),
	"by_name" varchar(120),
	"key" varchar(200),
	CONSTRAINT "supplier_payment_refunds_supplier_payment_id_position_unique" UNIQUE("supplier_payment_id","position")
);
--> statement-breakpoint
CREATE TABLE "supplier_payments" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL UNIQUE,
	"supplier_id" varchar(24) NOT NULL,
	"supplier_name" varchar(200) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"method" varchar(60),
	"account_id" varchar(24),
	"account_location_id" varchar(24),
	"reference" varchar(120),
	"note" varchar(2000),
	"allocated_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"unallocated_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"refunded_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"allocation_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" varchar(120),
	"reversal_reason" varchar(500),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_payments_status_check" CHECK ("status" in ('posted', 'reversed'))
);
--> statement-breakpoint
CREATE TABLE "transfer_items" (
	"id" varchar(24) PRIMARY KEY,
	"transfer_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"product_name" varchar(200) NOT NULL,
	"variant_name" varchar(200),
	"sku" varchar(80),
	"quantity" numeric(20,6) NOT NULL,
	"received_quantity" numeric(20,6) DEFAULT '0' NOT NULL,
	"rejected_quantity" numeric(20,6) DEFAULT '0' NOT NULL,
	"unit_cost" numeric(21,6),
	"batches" jsonb,
	CONSTRAINT "transfer_items_transfer_id_position_unique" UNIQUE("transfer_id","position")
);
--> statement-breakpoint
CREATE TABLE "transfers" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL UNIQUE,
	"from_location_id" varchar(24) NOT NULL,
	"to_location_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"note" varchar(2000),
	"reference" varchar(120),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"shipped_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"events" jsonb DEFAULT '[]' NOT NULL,
	"receipt_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transfers_status_check" CHECK ("status" in ('requested', 'draft', 'ready_to_ship', 'in_transit', 'completed', 'cancelled', 'declined'))
);
--> statement-breakpoint
CREATE TABLE "customer_advance_refunds" (
	"id" varchar(24) PRIMARY KEY,
	"receipt_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"method" text NOT NULL,
	"account_id" varchar(24) NOT NULL,
	"account_location_id" varchar(24),
	"reference" varchar(120),
	"reason" varchar(500) NOT NULL,
	"by_user_id" varchar(24),
	"by_name" varchar(120),
	"key" varchar(200),
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" varchar(120),
	"reversal_reason" varchar(500),
	CONSTRAINT "customer_advance_refunds_method_check" CHECK ("method" in ('cash', 'card', 'bank', 'manual')),
	CONSTRAINT "customer_advance_refunds_amount_check" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "customer_receipt_allocations" (
	"id" varchar(24) PRIMARY KEY,
	"receipt_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"sale_id" varchar(24),
	"opening_due_id" varchar(24),
	"sale_number" varchar(40) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"batch" varchar(200) NOT NULL,
	"by_user_id" varchar(24),
	"by_name" varchar(120),
	CONSTRAINT "customer_receipt_allocations_pays_check" CHECK ("sale_id" is not null or "opening_due_id" is not null),
	CONSTRAINT "customer_receipt_allocations_amount_check" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "customer_receipts" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"customer_name" varchar(200) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"channel" text DEFAULT 'backoffice' NOT NULL,
	"register_id" varchar(24),
	"register_session_id" varchar(24),
	"received_at" timestamp with time zone NOT NULL,
	"method" text NOT NULL,
	"account_id" varchar(24) NOT NULL,
	"account_location_id" varchar(24),
	"amount" numeric(19,4) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"reference" varchar(120),
	"note" varchar(2000),
	"allocated_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"unallocated_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"allocation_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"refunded_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" varchar(120),
	"reversal_reason" varchar(500),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_receipts_channel_check" CHECK ("channel" in ('backoffice', 'pos')),
	CONSTRAINT "customer_receipts_method_check" CHECK ("method" in ('cash', 'card', 'bank', 'manual')),
	CONSTRAINT "customer_receipts_status_check" CHECK ("status" in ('posted', 'reversed')),
	CONSTRAINT "customer_receipts_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "customer_receipts_amounts_check" CHECK ("allocated_amount" >= 0 and "unallocated_amount" >= 0 and "refunded_amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "customer_write_off_lines" (
	"id" varchar(24) PRIMARY KEY,
	"write_off_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"sale_id" varchar(24),
	"opening_due_id" varchar(24),
	"number" varchar(40) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	CONSTRAINT "customer_write_off_lines_amount_check" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "customer_write_offs" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"customer_name" varchar(200) NOT NULL,
	"kind" text NOT NULL,
	"receipt_id" varchar(24),
	"receipt_number" varchar(40),
	"written_off_at" timestamp with time zone NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"reason" varchar(500) NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" varchar(120),
	"reversal_reason" varchar(500),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_write_offs_kind_check" CHECK ("kind" in ('settlement', 'bad_debt')),
	CONSTRAINT "customer_write_offs_status_check" CHECK ("status" in ('posted', 'reversed')),
	CONSTRAINT "customer_write_offs_amount_check" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "gift_card_transactions" (
	"id" varchar(24) PRIMARY KEY,
	"gift_card_id" varchar(24) NOT NULL,
	"card_number" varchar(40) NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"balance_after" numeric(19,4) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"sale_id" varchar(24),
	"sale_number" varchar(40),
	"sale_line_id" varchar(24),
	"return_id" varchar(24),
	"return_number" varchar(40),
	"location_id" varchar(24),
	"source" text,
	"store_credit_customer_id" varchar(24),
	"store_credit_set" boolean DEFAULT false NOT NULL,
	"key" varchar(240) NOT NULL,
	"by" varchar(24),
	"by_name" varchar(200),
	"note" varchar(500),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gift_card_transactions_kind_check" CHECK ("kind" in ('issue', 'reload', 'redeem', 'refund', 'void', 'expire')),
	CONSTRAINT "gift_card_transactions_source_check" CHECK ("source" in ('sale', 'backoffice', 'import')),
	CONSTRAINT "gift_card_transactions_store_credit_check" CHECK ("store_credit_set" or "store_credit_customer_id" is null),
	CONSTRAINT "gift_card_transactions_amounts_check" CHECK ("amount" >= 0 and "balance_after" >= 0)
);
--> statement-breakpoint
CREATE TABLE "gift_cards" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"code" varchar(40) NOT NULL,
	"last4" varchar(4) NOT NULL,
	"pin_hash" varchar(300),
	"has_pin" boolean DEFAULT false NOT NULL,
	"pin_failed_attempts" integer DEFAULT 0 NOT NULL,
	"pin_locked_until" timestamp with time zone,
	"pin_lockouts" integer DEFAULT 0 NOT NULL,
	"currency" varchar(3) NOT NULL,
	"initial_value" numeric(19,4) NOT NULL,
	"balance" numeric(19,4) NOT NULL,
	"loaded" numeric(19,4) NOT NULL,
	"redeemed" numeric(19,4) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"expires_at" timestamp with time zone,
	"expiry_reminder_for" timestamp with time zone,
	"issued_at" timestamp with time zone NOT NULL,
	"issued_by" varchar(24),
	"issued_by_name" varchar(200),
	"issued_sale_id" varchar(24),
	"issued_sale_number" varchar(40),
	"issued_sale_line_id" varchar(24),
	"source" text DEFAULT 'sale' NOT NULL,
	"issue_purpose" text,
	"import_batch_id" varchar(80),
	"location_id" varchar(24),
	"customer_id" varchar(24),
	"recipient_email" varchar(320),
	"note" varchar(500),
	"last_used_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"voided_by" varchar(24),
	"voided_by_name" varchar(200),
	"void_reason" varchar(500),
	"blocked_at" timestamp with time zone,
	"blocked_by" varchar(24),
	"blocked_by_name" varchar(200),
	"block_reason" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gift_cards_status_check" CHECK ("status" in ('active', 'redeemed', 'void', 'expired', 'blocked')),
	CONSTRAINT "gift_cards_source_check" CHECK ("source" in ('sale', 'backoffice', 'import')),
	CONSTRAINT "gift_cards_issue_purpose_check" CHECK ("issue_purpose" in ('promotion', 'compensation', 'other')),
	CONSTRAINT "gift_cards_amounts_check" CHECK ("initial_value" >= 0 and "balance" >= 0 and "loaded" >= 0 and "redeemed" >= 0 and "pin_failed_attempts" >= 0 and "pin_lockouts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "loyalty_transactions" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"points" bigint NOT NULL,
	"value" numeric(19,4) NOT NULL,
	"value_per_point" numeric NOT NULL,
	"currency" varchar(3) NOT NULL,
	"basis" numeric(19,4),
	"basis_lines" jsonb,
	"rate" numeric,
	"tier" varchar(40),
	"plan_points" bigint,
	"plan_non_earning" numeric(19,4),
	"reverses" text,
	"sale_id" varchar(24),
	"sale_number" varchar(40),
	"return_id" varchar(24),
	"return_number" varchar(40),
	"location_id" varchar(24),
	"key" varchar(240) NOT NULL,
	"by" varchar(24),
	"by_name" varchar(200),
	"reason" varchar(500),
	"balance_after" numeric,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_transactions_kind_check" CHECK ("kind" in ('earn', 'redeem', 'reverse', 'adjust')),
	CONSTRAINT "loyalty_transactions_reverses_check" CHECK ("reverses" in ('earn', 'redeem')),
	CONSTRAINT "loyalty_transactions_points_check" CHECK ("points" <> 0),
	CONSTRAINT "loyalty_transactions_amounts_check" CHECK ("value_per_point" >= 0 and "basis" >= 0 and "rate" >= 0 and "plan_points" >= 0 and "plan_non_earning" >= 0)
);
--> statement-breakpoint
CREATE TABLE "register_cash_events" (
	"id" varchar(24) PRIMARY KEY,
	"register_session_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"reason" varchar(300),
	"by" varchar(24) NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"sale_id" varchar(24),
	"return_id" varchar(24),
	"return_number" varchar(40),
	"approval" jsonb,
	"request_id" varchar(80) NOT NULL,
	CONSTRAINT "register_cash_events_kind_check" CHECK ("kind" in ('in', 'out', 'refund', 'no_sale')),
	CONSTRAINT "register_cash_events_amount_check" CHECK ("amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "register_session_closings" (
	"register_session_id" varchar(24) PRIMARY KEY,
	"expected" jsonb NOT NULL,
	"counted" jsonb NOT NULL,
	"variance" jsonb NOT NULL,
	"total_variance" numeric(19,4) NOT NULL,
	"sales_count" integer NOT NULL,
	"gross_sales" numeric(19,4) NOT NULL,
	"refunds" numeric(19,4) NOT NULL,
	"cash_in" numeric(19,4) NOT NULL,
	"cash_out" numeric(19,4) NOT NULL,
	"receipts" numeric(19,4) DEFAULT '0' NOT NULL,
	"receipts_cash" numeric(19,4) DEFAULT '0' NOT NULL,
	"note" varchar(1000),
	"cash_count" jsonb,
	"cash_left" numeric(19,4),
	"cash_dropped" numeric(19,4),
	"by_cashier" jsonb,
	"approved_by" varchar(24),
	"approved_at" timestamp with time zone,
	"needs_approval" boolean DEFAULT false NOT NULL,
	CONSTRAINT "register_session_closings_amounts_check" CHECK ("cash_left" >= 0 and "cash_dropped" >= 0)
);
--> statement-breakpoint
CREATE TABLE "register_sessions" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"register_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"opened_by" varchar(24) NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"opening_float" numeric(19,4) DEFAULT '0' NOT NULL,
	"opening_count" jsonb,
	"opening_expected" numeric(19,4),
	"opening_note" varchar(1000),
	"open_request_id" varchar(64) NOT NULL,
	"closed_by" varchar(24),
	"closed_at" timestamp with time zone,
	"close_request_id" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "register_sessions_status_check" CHECK ("status" in ('open', 'closed')),
	CONSTRAINT "register_sessions_amounts_check" CHECK ("opening_float" >= 0 and "opening_expected" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sale_line_batches" (
	"id" varchar(24) PRIMARY KEY,
	"sale_line_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"number" text NOT NULL,
	"expiry" text,
	"qty" numeric(20,6) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sale_line_taxes" (
	"id" varchar(24) PRIMARY KEY,
	"sale_line_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"rate_id" varchar(24) NOT NULL,
	"name" text NOT NULL,
	"code" text,
	"rate" numeric(9,4) NOT NULL,
	"compound" boolean DEFAULT false NOT NULL,
	"taxable" numeric(19,4) NOT NULL,
	"tax" numeric(19,4) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sale_lines" (
	"id" varchar(24) PRIMARY KEY,
	"sale_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"kind" text DEFAULT 'stock' NOT NULL,
	"name" varchar(500) NOT NULL,
	"product_name" varchar(300) NOT NULL,
	"variant_name" varchar(200),
	"sku" varchar(200),
	"barcode" varchar(200),
	"image" varchar(2048),
	"unit_id" varchar(24),
	"unit_name" text NOT NULL,
	"unit_symbol" text NOT NULL,
	"unit_decimals" smallint NOT NULL,
	"qty" numeric(20,6) NOT NULL,
	"unit_price" numeric(21,6) NOT NULL,
	"unit_cost" numeric(21,6),
	"line_discount" jsonb,
	"sale_discount" numeric(19,4) DEFAULT '0' NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"tax_rate" numeric(9,4),
	"taxable" numeric(19,4),
	"tax" numeric(19,4),
	"tax_group_id" varchar(24),
	"note" varchar(1000),
	"returned_qty" numeric(20,6) DEFAULT '0' NOT NULL,
	"oversold" boolean DEFAULT false NOT NULL,
	"gift_card" jsonb,
	CONSTRAINT "sale_lines_kind_check" CHECK ("kind" in ('stock', 'service', 'gift_card')),
	CONSTRAINT "sale_lines_unit_decimals_check" CHECK ("unit_decimals" between 0 and 6),
	CONSTRAINT "sale_lines_tax_check" CHECK (("tax_rate" is null) = ("taxable" is null) and ("taxable" is null) = ("tax" is null)),
	CONSTRAINT "sale_lines_amounts_check" CHECK ("unit_price" >= 0 and "unit_cost" >= 0 and "sale_discount" >= 0 and "amount" >= 0 and "returned_qty" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sale_return_balance_refunds" (
	"id" varchar(24) PRIMARY KEY,
	"return_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"method" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"points" bigint,
	"card_number" varchar(40),
	"balance_after" numeric(19,4),
	"transaction_id" varchar(40),
	CONSTRAINT "sale_return_balance_refunds_method_check" CHECK ("method" in ('store_credit', 'gift_card', 'loyalty')),
	CONSTRAINT "sale_return_balance_refunds_amounts_check" CHECK ("amount" >= 0 and "balance_after" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sale_return_exchange_settlements" (
	"id" varchar(24) PRIMARY KEY,
	"return_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"by" varchar(24) NOT NULL,
	"by_name" varchar(200),
	"store_credit_transaction_id" varchar(24),
	"register_session_id" varchar(24),
	"request_id" varchar(64) NOT NULL,
	CONSTRAINT "sale_return_exchange_settlements_kind_check" CHECK ("kind" in ('store_credit', 'cash')),
	CONSTRAINT "sale_return_exchange_settlements_amount_check" CHECK ("amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sale_return_line_batches" (
	"id" varchar(24) PRIMARY KEY,
	"return_line_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"number" text NOT NULL,
	"expiry" text,
	"qty" numeric(20,6) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sale_return_lines" (
	"id" varchar(24) PRIMARY KEY,
	"return_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"sale_line_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"kind" text DEFAULT 'stock' NOT NULL,
	"name" varchar(500) NOT NULL,
	"sku" varchar(200),
	"qty" numeric(20,6) NOT NULL,
	"unit_price" numeric(21,6) NOT NULL,
	"unit_cost" numeric(21,6),
	"amount" numeric(19,4) NOT NULL,
	"tax" numeric(19,4) DEFAULT '0' NOT NULL,
	"condition" text DEFAULT 'sellable' NOT NULL,
	"restocked" boolean DEFAULT false NOT NULL,
	CONSTRAINT "sale_return_lines_kind_check" CHECK ("kind" in ('stock', 'service', 'gift_card')),
	CONSTRAINT "sale_return_lines_condition_check" CHECK ("condition" in ('sellable', 'damaged')),
	CONSTRAINT "sale_return_lines_amounts_check" CHECK ("qty" >= 0 and "unit_price" >= 0 and "unit_cost" >= 0 and "amount" >= 0 and "tax" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sale_returns" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"sale_id" varchar(24) NOT NULL,
	"sale_number" varchar(40) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"register_id" varchar(24),
	"register_session_id" varchar(24),
	"cashier_id" varchar(24) NOT NULL,
	"salesperson_id" varchar(24),
	"customer_id" varchar(24),
	"currency" varchar(3) NOT NULL,
	"reason" varchar(200) NOT NULL,
	"note" varchar(1000),
	"subtotal" numeric(19,4) NOT NULL,
	"tax" numeric(19,4) DEFAULT '0' NOT NULL,
	"total" numeric(19,4) NOT NULL,
	"refund_method" text NOT NULL,
	"refund_amount" numeric(19,4) NOT NULL,
	"refund_reference" varchar(120),
	"refund_request_id" varchar(80),
	"refund_store_credit_transaction_id" varchar(24),
	"approval" jsonb,
	"exchange_sale_id" varchar(24),
	"exchange_settled" numeric(19,4),
	"request_id" varchar(64) NOT NULL,
	"stock_key" varchar(120),
	"returned_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sale_returns_refund_method_check" CHECK ("refund_method" in ('cash', 'card', 'bank', 'manual', 'store_credit', 'exchange')),
	CONSTRAINT "sale_returns_amounts_check" CHECK ("subtotal" >= 0 and "tax" >= 0 and "total" >= 0 and "refund_amount" >= 0 and "exchange_settled" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sale_tenders" (
	"id" varchar(24) PRIMARY KEY,
	"sale_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"method" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"tendered" numeric(19,4),
	"change" numeric(19,4),
	"reference" varchar(120),
	"kind" text DEFAULT 'sale' NOT NULL,
	"collected_at" timestamp with time zone NOT NULL,
	"collected_by" varchar(24),
	"request_id" varchar(64),
	"session_id" varchar(24),
	"meta" jsonb,
	"settlement" jsonb,
	CONSTRAINT "sale_tenders_method_check" CHECK ("method" in ('cash', 'card', 'bank', 'manual', 'store_credit', 'loyalty', 'gift_card', 'credit')),
	CONSTRAINT "sale_tenders_kind_check" CHECK ("kind" in ('sale', 'balance')),
	CONSTRAINT "sale_tenders_amounts_check" CHECK ("amount" >= 0 and "tendered" >= 0 and "change" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sales" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"channel" text DEFAULT 'pos' NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"register_id" varchar(24),
	"register_session_id" varchar(24),
	"cashier_id" varchar(24) NOT NULL,
	"salesperson_id" varchar(24),
	"customer_id" varchar(24),
	"customer_name" varchar(200),
	"currency" varchar(3) NOT NULL,
	"subtotal" numeric(19,4) NOT NULL,
	"discount" numeric(19,4) DEFAULT '0' NOT NULL,
	"discount_meta" jsonb,
	"tax" numeric(19,4) DEFAULT '0' NOT NULL,
	"prices_include_tax" boolean DEFAULT false NOT NULL,
	"tax_exemption" jsonb,
	"rounding" jsonb,
	"total" numeric(19,4) NOT NULL,
	"paid_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"due" numeric(19,4) DEFAULT '0' NOT NULL,
	"due_kind" text,
	"payment_status" text DEFAULT 'paid' NOT NULL,
	"paid_at" timestamp with time zone,
	"status" text DEFAULT 'completed' NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" varchar(24),
	"void_reason" varchar(500),
	"approvals" jsonb,
	"returned_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"written_off_amount" numeric(19,4),
	"note" varchar(2000),
	"client_request_id" varchar(64),
	"local_receipt_number" varchar(32),
	"sold_at" timestamp with time zone NOT NULL,
	"synced_at" timestamp with time zone,
	"oversold_lines" jsonb,
	"stock_key" varchar(120),
	"entered_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_channel_check" CHECK ("channel" in ('pos', 'backoffice')),
	CONSTRAINT "sales_due_kind_check" CHECK ("due_kind" in ('deposit', 'credit')),
	CONSTRAINT "sales_payment_status_check" CHECK ("payment_status" in ('paid', 'partially_paid', 'unpaid')),
	CONSTRAINT "sales_status_check" CHECK ("status" in ('completed', 'voided', 'partially_returned', 'returned')),
	CONSTRAINT "sales_amounts_check" CHECK ("subtotal" >= 0 and "discount" >= 0 and "tax" >= 0 and "total" >= 0 and "paid_amount" >= 0 and "due" >= 0 and "returned_total" >= 0 and "written_off_amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "accounting_recoveries" (
	"id" varchar(24) PRIMARY KEY,
	"key" varchar(300) NOT NULL,
	"event" varchar(60) NOT NULL,
	"source_id" varchar(240) NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" varchar(2000) DEFAULT '' NOT NULL,
	"last_attempt_at" timestamp with time zone NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounting_recoveries_attempts_check" CHECK ("attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "bank_reconciliation_lines" (
	"reconciliation_id" varchar(24),
	"journal_id" varchar(24) NOT NULL,
	"line_id" varchar(24),
	"day" date NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	CONSTRAINT "bank_reconciliation_lines_pkey" PRIMARY KEY("reconciliation_id","line_id")
);
--> statement-breakpoint
CREATE TABLE "bank_reconciliations" (
	"id" varchar(24) PRIMARY KEY,
	"account_id" varchar(24) NOT NULL,
	"statement_day" date NOT NULL,
	"statement_balance" numeric(19,4) NOT NULL,
	"opening_balance" numeric(19,4) DEFAULT '0' NOT NULL,
	"previous_day" date,
	"currency" varchar(3) NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"note" varchar(500),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(200),
	"completed_at" timestamp with time zone,
	"completed_by_user_id" varchar(24),
	"completed_by_name" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_reconciliations_status_check" CHECK ("status" in ('draft', 'completed'))
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL,
	"day" date NOT NULL,
	"date" timestamp with time zone NOT NULL,
	"location_id" varchar(24),
	"category_account_id" varchar(24) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"description" varchar(300) NOT NULL,
	"payee" varchar(200),
	"paid_account_id" varchar(24),
	"paid_location_id" varchar(24),
	"reference" varchar(120),
	"receipt" jsonb,
	"settlement_paid_at" timestamp with time zone,
	"settlement_account_id" varchar(24),
	"settlement_location_id" varchar(24),
	"settlement_seq" integer,
	"settled_by_user_id" varchar(24),
	"settled_by_name" varchar(120),
	"settlement_sequence" integer DEFAULT 0 NOT NULL,
	"recurring_enabled" boolean,
	"recurring_interval" text,
	"recurring_next_due_day" date,
	"recurring_ends_day" date,
	"recurring_template_id" varchar(24),
	"recurring_auto_pay" boolean,
	"recurring_suggested_account_id" varchar(24),
	"note" varchar(1000),
	"revision" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by_user_id" varchar(24),
	"voided_by_name" varchar(120),
	"void_reason" varchar(500),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"updated_by_user_id" varchar(24),
	"updated_by_name" varchar(120),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expenses_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "expenses_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "expenses_settlement_sequence_check" CHECK ("settlement_sequence" >= 0),
	CONSTRAINT "expenses_revision_check" CHECK ("revision" >= 0),
	CONSTRAINT "expenses_version_check" CHECK ("version" >= 0),
	CONSTRAINT "expenses_settlement_check" CHECK (("settlement_paid_at" is null) = ("settlement_account_id" is null) and ("settlement_paid_at" is null) = ("settlement_seq" is null) and ("settlement_seq" is null or "settlement_seq" >= 1)),
	CONSTRAINT "expenses_recurring_check" CHECK (("recurring_enabled" is null) = ("recurring_interval" is null) and ("recurring_enabled" is not null or ("recurring_next_due_day" is null and "recurring_ends_day" is null and "recurring_template_id" is null and "recurring_auto_pay" is null and "recurring_suggested_account_id" is null))),
	CONSTRAINT "expenses_recurring_interval_check" CHECK ("recurring_interval" is null or "recurring_interval" in ('weekly', 'monthly', 'quarterly', 'yearly'))
);
--> statement-breakpoint
CREATE TABLE "fiscal_periods" (
	"id" varchar(24) PRIMARY KEY,
	"label" varchar(7) NOT NULL,
	"from" timestamp with time zone NOT NULL,
	"to" timestamp with time zone NOT NULL,
	"timezone" text NOT NULL,
	"status" text DEFAULT 'closed' NOT NULL,
	"closed_at" timestamp with time zone NOT NULL,
	"closed_by_user_id" varchar(24),
	"closed_by_name" varchar(200),
	"reopened_at" timestamp with time zone,
	"reopened_by_user_id" varchar(24),
	"reopened_by_name" varchar(200),
	"snapshot" jsonb NOT NULL,
	"snapshot_pending" boolean DEFAULT false NOT NULL,
	"note" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_periods_label_check" CHECK ("label" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "fiscal_periods_status_check" CHECK ("status" in ('closed', 'reopened'))
);
--> statement-breakpoint
CREATE TABLE "fixed_assets" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"name" varchar(120) NOT NULL,
	"description" varchar(500),
	"location_id" varchar(24),
	"asset_account_id" varchar(24) NOT NULL,
	"acquired_day" date NOT NULL,
	"acquired_at" timestamp with time zone NOT NULL,
	"cost" numeric(19,4) NOT NULL,
	"salvage_value" numeric(19,4) DEFAULT '0' NOT NULL,
	"useful_life_months" integer NOT NULL,
	"depreciation_start" varchar(7) NOT NULL,
	"method" text DEFAULT 'straight_line' NOT NULL,
	"funding" text NOT NULL,
	"paid_account_id" varchar(24),
	"paid_location_id" varchar(24),
	"currency" varchar(3) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"disposal_day" date,
	"disposal_at" timestamp with time zone,
	"disposal_proceeds" numeric(19,4),
	"disposal_account_id" varchar(24),
	"disposal_account_location_id" varchar(24),
	"disposal_note" varchar(500),
	"disposal_by_user_id" varchar(24),
	"disposal_by_name" varchar(200),
	"voided_at" timestamp with time zone,
	"voided_reason" varchar(500),
	"voided_by_user_id" varchar(24),
	"voided_by_name" varchar(200),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(200),
	"request_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fixed_assets_cost_check" CHECK ("cost" >= 0),
	CONSTRAINT "fixed_assets_salvage_value_check" CHECK ("salvage_value" >= 0),
	CONSTRAINT "fixed_assets_useful_life_check" CHECK ("useful_life_months" between 1 and 600),
	CONSTRAINT "fixed_assets_depreciation_start_check" CHECK ("depreciation_start" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "fixed_assets_method_check" CHECK ("method" in ('straight_line')),
	CONSTRAINT "fixed_assets_funding_check" CHECK ("funding" in ('paid', 'existing')),
	CONSTRAINT "fixed_assets_status_check" CHECK ("status" in ('active', 'disposed', 'voided')),
	CONSTRAINT "fixed_assets_disposal_check" CHECK (("disposal_day" is null) = ("disposal_at" is null) and ("disposal_day" is null) = ("disposal_proceeds" is null) and ("disposal_proceeds" is null or "disposal_proceeds" >= 0)),
	CONSTRAINT "fixed_assets_voided_check" CHECK (("voided_at" is null) = ("voided_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "fund_transfers" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL,
	"transferred_at" timestamp with time zone NOT NULL,
	"from_account_id" varchar(24) NOT NULL,
	"to_account_id" varchar(24) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"location_id" varchar(24),
	"from_location_id" varchar(24),
	"to_location_id" varchar(24),
	"reference" varchar(120),
	"note" varchar(1000),
	"status" text DEFAULT 'posted' NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" varchar(120),
	"reversal_reason" varchar(500),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fund_transfers_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "fund_transfers_status_check" CHECK ("status" in ('posted', 'reversed'))
);
--> statement-breakpoint
CREATE TABLE "journal_attachments" (
	"id" varchar(24) PRIMARY KEY,
	"journal_id" varchar(24) NOT NULL,
	"key" varchar(512) NOT NULL,
	"name" varchar(200) NOT NULL,
	"content_type" varchar(100) NOT NULL,
	"size" integer NOT NULL,
	"uploaded_by_user_id" varchar(24),
	"uploaded_by_name" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journal_attachments_size_check" CHECK ("size" >= 0)
);
--> statement-breakpoint
CREATE TABLE "journal_lines" (
	"id" varchar(24) PRIMARY KEY,
	"journal_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"position" integer NOT NULL,
	"account_id" varchar(24) NOT NULL,
	"account_code" varchar(20) NOT NULL,
	"system_key" text,
	"debit" numeric(19,4) DEFAULT '0' NOT NULL,
	"credit" numeric(19,4) DEFAULT '0' NOT NULL,
	"memo" varchar(500),
	"party_type" text,
	"party_id" varchar(24),
	"location_id" varchar(24),
	CONSTRAINT "journal_lines_debit_check" CHECK ("debit" >= 0),
	CONSTRAINT "journal_lines_credit_check" CHECK ("credit" >= 0),
	CONSTRAINT "journal_lines_one_side_check" CHECK (("debit" > 0) <> ("credit" > 0)),
	CONSTRAINT "journal_lines_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'loans_payable', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'other_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense')),
	CONSTRAINT "journal_lines_party_type_check" CHECK ("party_type" is null or "party_type" in ('customer', 'supplier'))
);
--> statement-breakpoint
CREATE TABLE "journals" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"date" timestamp with time zone NOT NULL,
	"day" date NOT NULL,
	"period" varchar(7) NOT NULL,
	"original_date" timestamp with time zone,
	"original_day" date,
	"redirected_from" text,
	"currency" varchar(3) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"source_kind" text NOT NULL,
	"source_id" varchar(24),
	"source_ref" varchar(60),
	"key" varchar(300) NOT NULL,
	"reversal_of" varchar(24),
	"memo" varchar(500),
	"location_id" varchar(24),
	"posted_by_user_id" varchar(24),
	"posted_by_name" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journals_id_day_key" UNIQUE("id","day"),
	CONSTRAINT "journals_period_check" CHECK ("period" ~ '^[0-9]{4}-[0-9]{2}$'),
	CONSTRAINT "journals_amount_check" CHECK ("amount" >= 0),
	CONSTRAINT "journals_source_kind_check" CHECK ("source_kind" in ('sale', 'sale_return', 'register_session', 'loyalty', 'gift_card', 'store_credit', 'goods_receipt', 'supplier_bill', 'supplier_payment', 'purchase_return', 'stock_adjustment', 'stock_count', 'opening_stock', 'transfer', 'customer_receipt', 'expense', 'fund_transfer', 'opening_balance', 'opening_due', 'fixed_asset', 'customer_write_off', 'owner_money', 'loan', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "ledger_accounts" (
	"id" varchar(24) PRIMARY KEY,
	"code" varchar(20) NOT NULL,
	"name" varchar(120) NOT NULL,
	"type" text NOT NULL,
	"subtype" text NOT NULL,
	"system_key" text,
	"parent_id" varchar(24),
	"is_system" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"description" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_accounts_type_check" CHECK ("type" in ('asset', 'liability', 'equity', 'income', 'expense')),
	CONSTRAINT "ledger_accounts_subtype_check" CHECK (("type" = 'asset' and "subtype" in ('cash', 'bank', 'receivable', 'inventory', 'tax', 'advance', 'current_asset', 'fixed_asset')) or ("type" = 'liability' and "subtype" in ('payable', 'tax', 'customer_balance', 'current_liability', 'long_term_liability')) or ("type" = 'equity' and "subtype" in ('equity', 'retained_earnings')) or ("type" = 'income' and "subtype" in ('sales', 'contra_sales', 'other_income')) or ("type" = 'expense' and "subtype" in ('cost_of_sales', 'operating_expense', 'other_expense'))),
	CONSTRAINT "ledger_accounts_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'loans_payable', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'other_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense'))
);
--> statement-breakpoint
CREATE TABLE "loan_repayments" (
	"id" varchar(24) PRIMARY KEY,
	"loan_id" varchar(24) NOT NULL,
	"seq" integer NOT NULL,
	"day" date NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"principal" numeric(19,4) NOT NULL,
	"interest" numeric(19,4) NOT NULL,
	"account_id" varchar(24) NOT NULL,
	"account_location_id" varchar(24),
	"reference" varchar(120),
	"note" varchar(1000),
	"status" text DEFAULT 'posted' NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" varchar(120),
	"reversal_reason" varchar(500),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"request_key" varchar(200),
	CONSTRAINT "loan_repayments_seq_check" CHECK ("seq" >= 1),
	CONSTRAINT "loan_repayments_principal_check" CHECK ("principal" >= 0),
	CONSTRAINT "loan_repayments_interest_check" CHECK ("interest" >= 0),
	CONSTRAINT "loan_repayments_status_check" CHECK ("status" in ('posted', 'reversed'))
);
--> statement-breakpoint
CREATE TABLE "loans" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"lender_name" varchar(120) NOT NULL,
	"day" date NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"account_id" varchar(24) NOT NULL,
	"account_location_id" varchar(24),
	"location_id" varchar(24),
	"interest_rate" numeric(9,4),
	"reference" varchar(120),
	"note" varchar(1000),
	"status" text DEFAULT 'posted' NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" varchar(120),
	"reversal_reason" varchar(500),
	"repaid_principal" numeric(19,4) DEFAULT '0' NOT NULL,
	"interest_paid" numeric(19,4) DEFAULT '0' NOT NULL,
	"repayment_seq" integer DEFAULT 0 NOT NULL,
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loans_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "loans_interest_rate_check" CHECK ("interest_rate" is null or ("interest_rate" >= 0 and "interest_rate" <= 1000)),
	CONSTRAINT "loans_status_check" CHECK ("status" in ('posted', 'reversed')),
	CONSTRAINT "loans_repaid_principal_check" CHECK ("repaid_principal" >= 0),
	CONSTRAINT "loans_interest_paid_check" CHECK ("interest_paid" >= 0),
	CONSTRAINT "loans_repayment_seq_check" CHECK ("repayment_seq" >= 0)
);
--> statement-breakpoint
CREATE TABLE "opening_balances" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL,
	"day" date NOT NULL,
	"date" timestamp with time zone NOT NULL,
	"account_id" varchar(24) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"location_id" varchar(24),
	"account_location_id" varchar(24),
	"note" varchar(1000),
	"status" text DEFAULT 'posted' NOT NULL,
	"live_account_key" varchar(40),
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" varchar(120),
	"reversal_reason" varchar(500),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opening_balances_status_check" CHECK ("status" in ('posted', 'reversed'))
);
--> statement-breakpoint
CREATE TABLE "opening_dues" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL,
	"party_type" text NOT NULL,
	"party_id" varchar(24) NOT NULL,
	"party_name" varchar(200) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"date" timestamp with time zone NOT NULL,
	"due_day" date NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"due" numeric(19,4) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"reference" varchar(120),
	"note" varchar(1000),
	"status" text DEFAULT 'posted' NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" varchar(120),
	"reversal_reason" varchar(500),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opening_dues_party_type_check" CHECK ("party_type" in ('customer', 'supplier')),
	CONSTRAINT "opening_dues_amount_check" CHECK ("amount" >= 0),
	CONSTRAINT "opening_dues_due_check" CHECK ("due" >= 0),
	CONSTRAINT "opening_dues_status_check" CHECK ("status" in ('posted', 'reversed'))
);
--> statement-breakpoint
CREATE TABLE "owner_money" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"kind" text NOT NULL,
	"day" date NOT NULL,
	"moved_at" timestamp with time zone NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"account_id" varchar(24) NOT NULL,
	"account_location_id" varchar(24),
	"location_id" varchar(24),
	"owner_name" varchar(120),
	"reference" varchar(120),
	"note" varchar(1000),
	"status" text DEFAULT 'posted' NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by_user_id" varchar(24),
	"reversed_by_name" varchar(120),
	"reversal_reason" varchar(500),
	"created_by_user_id" varchar(24),
	"created_by_name" varchar(120),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "owner_money_kind_check" CHECK ("kind" in ('capital', 'drawing')),
	CONSTRAINT "owner_money_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "owner_money_status_check" CHECK ("status" in ('posted', 'reversed'))
);
--> statement-breakpoint
CREATE INDEX "audit_logs_user_id_created_at_idx" ON "audit_logs" ("user_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "audit_logs_resource_resource_id_created_at_idx" ON "audit_logs" ("resource","resource_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "audit_logs_action_created_at_idx" ON "audit_logs" ("action","created_at" DESC);--> statement-breakpoint
CREATE INDEX "audit_logs_resource_action_created_at_idx" ON "audit_logs" ("resource","action","created_at" DESC);--> statement-breakpoint
CREATE INDEX "audit_logs_success_created_at_idx" ON "audit_logs" ("success","created_at" DESC);--> statement-breakpoint
CREATE INDEX "audit_logs_created_at_id_idx" ON "audit_logs" ("created_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "auth_accounts_user_id_idx" ON "auth_accounts" ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "auth_rate_limits_key_key" ON "auth_rate_limits" ("key");--> statement-breakpoint
CREATE UNIQUE INDEX "auth_sessions_token_key" ON "auth_sessions" ("token");--> statement-breakpoint
CREATE INDEX "auth_sessions_user_id_idx" ON "auth_sessions" ("user_id");--> statement-breakpoint
CREATE INDEX "auth_two_factors_secret_idx" ON "auth_two_factors" ("secret");--> statement-breakpoint
CREATE INDEX "auth_two_factors_user_id_idx" ON "auth_two_factors" ("user_id");--> statement-breakpoint
CREATE INDEX "auth_verifications_identifier_idx" ON "auth_verifications" ("identifier");--> statement-breakpoint
CREATE INDEX "email_deliveries_to_idx" ON "email_deliveries" ("to");--> statement-breakpoint
CREATE INDEX "email_deliveries_category_idx" ON "email_deliveries" ("category");--> statement-breakpoint
CREATE INDEX "email_deliveries_status_next_attempt_at_created_at_idx" ON "email_deliveries" ("status","next_attempt_at","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "email_deliveries_dedupe_key_key" ON "email_deliveries" ("dedupe_key") WHERE "dedupe_key" is not null;--> statement-breakpoint
CREATE INDEX "email_deliveries_created_at_idx" ON "email_deliveries" ("created_at");--> statement-breakpoint
CREATE INDEX "email_deliveries_expires_at_idx" ON "email_deliveries" ("expires_at") WHERE "expires_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "idempotency_records_scope_key_key" ON "idempotency_records" ("scope","key");--> statement-breakpoint
CREATE INDEX "idempotency_records_created_at_idx" ON "idempotency_records" ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "login_attempts_identifier_key" ON "login_attempts" ("identifier");--> statement-breakpoint
CREATE INDEX "login_attempts_updated_at_idx" ON "login_attempts" ("updated_at");--> statement-breakpoint
CREATE INDEX "notifications_user_id_created_at_idx" ON "notifications" ("user_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "notifications_user_id_is_read_idx" ON "notifications" ("user_id","is_read");--> statement-breakpoint
CREATE INDEX "notifications_user_id_is_archived_created_at_idx" ON "notifications" ("user_id","is_archived","created_at" DESC);--> statement-breakpoint
CREATE INDEX "notifications_user_id_updated_at_idx" ON "notifications" ("user_id","updated_at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_user_id_dedupe_key_key" ON "notifications" ("user_id","dedupe_key") WHERE "dedupe_key" is not null;--> statement-breakpoint
CREATE INDEX "notifications_created_at_idx" ON "notifications" ("created_at");--> statement-breakpoint
CREATE INDEX "password_resets_user_id_idx" ON "password_resets" ("user_id");--> statement-breakpoint
CREATE INDEX "password_resets_token_idx" ON "password_resets" ("token");--> statement-breakpoint
CREATE INDEX "password_resets_expires_at_idx" ON "password_resets" ("expires_at");--> statement-breakpoint
CREATE INDEX "phone_otps_phone_purpose_created_at_idx" ON "phone_otps" ("phone","purpose","created_at" DESC);--> statement-breakpoint
CREATE INDEX "phone_otps_expires_at_idx" ON "phone_otps" ("expires_at");--> statement-breakpoint
CREATE INDEX "rate_limit_counters_reset_at_idx" ON "rate_limit_counters" ("reset_at");--> statement-breakpoint
CREATE UNIQUE INDEX "roles_slug_key" ON "roles" ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "settings_key_key" ON "settings" ("key");--> statement-breakpoint
CREATE INDEX "sms_deliveries_to_idx" ON "sms_deliveries" ("to");--> statement-breakpoint
CREATE INDEX "sms_deliveries_category_idx" ON "sms_deliveries" ("category");--> statement-breakpoint
CREATE INDEX "sms_deliveries_status_next_attempt_at_created_at_idx" ON "sms_deliveries" ("status","next_attempt_at","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sms_deliveries_dedupe_key_key" ON "sms_deliveries" ("dedupe_key") WHERE "dedupe_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sms_deliveries_provider_message_id_key" ON "sms_deliveries" ("provider_message_id") WHERE "provider_message_id" is not null;--> statement-breakpoint
CREATE INDEX "sms_deliveries_created_at_idx" ON "sms_deliveries" ("created_at");--> statement-breakpoint
CREATE INDEX "sms_deliveries_expires_at_idx" ON "sms_deliveries" ("expires_at") WHERE "expires_at" is not null;--> statement-breakpoint
CREATE INDEX "user_branch_roles_role_id_idx" ON "user_branch_roles" ("role_id");--> statement-breakpoint
CREATE INDEX "user_extra_roles_role_id_idx" ON "user_extra_roles" ("role_id");--> statement-breakpoint
CREATE INDEX "user_locations_location_id_idx" ON "user_locations" ("location_id");--> statement-breakpoint
CREATE INDEX "user_registers_register_id_idx" ON "user_registers" ("register_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_key" ON "users" ("email");--> statement-breakpoint
CREATE INDEX "users_created_at_idx" ON "users" ("created_at" DESC);--> statement-breakpoint
CREATE INDEX "users_role_id_created_at_idx" ON "users" ("role_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "users_status_idx" ON "users" ("status");--> statement-breakpoint
CREATE INDEX "users_access_ends_at_idx" ON "users" ("access_ends_at") WHERE "access_ends_at" is not null;--> statement-breakpoint
CREATE INDEX "users_is_owner_idx" ON "users" ("is_owner") WHERE "is_owner";--> statement-breakpoint
CREATE UNIQUE INDEX "users_phone_verified_key" ON "users" ("phone_verified") WHERE "phone_verified" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "barcode_registry_value_normalized_key" ON "barcode_registry" ("value_normalized");--> statement-breakpoint
CREATE INDEX "barcode_registry_product_id_variant_id_idx" ON "barcode_registry" ("product_id","variant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "brands_slug_key" ON "brands" ("slug");--> statement-breakpoint
CREATE INDEX "brands_is_active_order_name_idx" ON "brands" ("is_active","order","name");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_slug_key" ON "categories" ("slug");--> statement-breakpoint
CREATE INDEX "categories_parent_id_order_idx" ON "categories" ("parent_id","order");--> statement-breakpoint
CREATE INDEX "categories_is_active_order_idx" ON "categories" ("is_active","order");--> statement-breakpoint
CREATE INDEX "categories_tax_group_id_idx" ON "categories" ("tax_group_id");--> statement-breakpoint
CREATE INDEX "global_variants_position_created_at_idx" ON "global_variants" ("position","created_at");--> statement-breakpoint
CREATE INDEX "global_variants_is_active_position_idx" ON "global_variants" ("is_active","position");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_templates_category_name_key" ON "invoice_templates" ("category","name_key");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_templates_one_default_per_category_key" ON "invoice_templates" ("category") WHERE "is_default";--> statement-breakpoint
CREATE INDEX "locations_is_active_name_idx" ON "locations" ("is_active","name");--> statement-breakpoint
CREATE UNIQUE INDEX "locations_one_default_key" ON "locations" ("is_default") WHERE "is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "locations_code_key" ON "locations" ("code") WHERE "code" is not null;--> statement-breakpoint
CREATE INDEX "product_available_at_location_id_idx" ON "product_available_at" ("location_id");--> statement-breakpoint
CREATE INDEX "product_branch_prices_location_id_idx" ON "product_branch_prices" ("location_id");--> statement-breakpoint
CREATE INDEX "product_group_prices_group_id_idx" ON "product_group_prices" ("group_id");--> statement-breakpoint
CREATE INDEX "product_variants_product_id_position_idx" ON "product_variants" ("product_id","position");--> statement-breakpoint
CREATE INDEX "product_variants_barcode_normalized_idx" ON "product_variants" ("barcode_normalized");--> statement-breakpoint
CREATE INDEX "product_variants_sku_normalized_idx" ON "product_variants" ("sku_normalized" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "products_created_at_idx" ON "products" ("created_at" DESC);--> statement-breakpoint
CREATE INDEX "products_status_created_at_idx" ON "products" ("status","created_at" DESC);--> statement-breakpoint
CREATE INDEX "products_category_id_status_created_at_idx" ON "products" ("category_id","status","created_at" DESC);--> statement-breakpoint
CREATE INDEX "products_brand_id_status_created_at_idx" ON "products" ("brand_id","status","created_at" DESC);--> statement-breakpoint
CREATE INDEX "products_unit_id_idx" ON "products" ("unit_id");--> statement-breakpoint
CREATE INDEX "products_tax_group_id_idx" ON "products" ("tax_group_id");--> statement-breakpoint
CREATE INDEX "products_default_supplier_id_idx" ON "products" ("default_supplier_id");--> statement-breakpoint
CREATE INDEX "products_name_idx" ON "products" ("name");--> statement-breakpoint
CREATE INDEX "products_barcode_normalized_idx" ON "products" ("barcode_normalized");--> statement-breakpoint
CREATE INDEX "products_sku_normalized_idx" ON "products" ("sku_normalized" text_pattern_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "registers_location_id_code_key" ON "registers" ("location_id","code");--> statement-breakpoint
CREATE INDEX "registers_location_id_is_active_name_idx" ON "registers" ("location_id","is_active","name");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_group_components_group_rate_key" ON "tax_group_components" ("tax_group_id","rate_id");--> statement-breakpoint
CREATE INDEX "tax_group_components_rate_id_idx" ON "tax_group_components" ("rate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_groups_name_key" ON "tax_groups" ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_groups_code_key" ON "tax_groups" ("code") WHERE "code" <> '';--> statement-breakpoint
CREATE UNIQUE INDEX "tax_rates_name_key" ON "tax_rates" ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_rates_code_key" ON "tax_rates" ("code") WHERE "code" <> '';--> statement-breakpoint
CREATE INDEX "tax_rates_scheduled_from_idx" ON "tax_rates" ("scheduled_from") WHERE "scheduled_from" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "units_name_key" ON "units" ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "units_symbol_key" ON "units" ("symbol");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_groups_name_key_key" ON "customer_groups" ("name_key");--> statement-breakpoint
CREATE INDEX "customer_notes_customer_id_created_at_id_idx" ON "customer_notes" ("customer_id","created_at" DESC,"id" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "customer_notes_author_id_client_key_key" ON "customer_notes" ("author_id","client_key") WHERE "client_key" is not null;--> statement-breakpoint
CREATE INDEX "customer_search_keys_kind_key_idx" ON "customer_search_keys" ("kind","key" text_pattern_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "customers_phone_key" ON "customers" ("phone") WHERE "phone" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "customers_email_key" ON "customers" ("email" text_pattern_ops) WHERE "email" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "customers_client_request_id_key" ON "customers" ("client_request_id") WHERE "client_request_id" is not null;--> statement-breakpoint
CREATE INDEX "customers_created_at_id_idx" ON "customers" ("created_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "customers_group_id_created_at_idx" ON "customers" ("group_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "customers_created_location_id_created_at_idx" ON "customers" ("created_location_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "customers_tags_idx" ON "customers" USING gin ("tags");--> statement-breakpoint
CREATE INDEX "customers_balance_due_idx" ON "customers" ("balance_due" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "store_credit_accounts_customer_id_currency_key" ON "store_credit_accounts" ("customer_id","currency");--> statement-breakpoint
CREATE UNIQUE INDEX "store_credit_transactions_idempotency_key_key" ON "store_credit_transactions" ("idempotency_key");--> statement-breakpoint
CREATE INDEX "store_credit_transactions_live_lots_idx" ON "store_credit_transactions" ("customer_id","currency","type","remaining","expires_at");--> statement-breakpoint
CREATE INDEX "store_credit_transactions_customer_id_created_at_id_idx" ON "store_credit_transactions" ("customer_id","created_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "store_credit_transactions_sale_id_type_idx" ON "store_credit_transactions" ("sale_id","type") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE INDEX "store_credit_transactions_type_status_held_until_idx" ON "store_credit_transactions" ("type","status","held_until");--> statement-breakpoint
CREATE INDEX "store_credit_transactions_type_expires_at_remaining_idx" ON "store_credit_transactions" ("type","expires_at","remaining");--> statement-breakpoint
CREATE INDEX "store_credit_transactions_account_id_idx" ON "store_credit_transactions" ("account_id");--> statement-breakpoint
CREATE INDEX "supplier_notes_supplier_id_created_at_id_idx" ON "supplier_notes" ("supplier_id","created_at" DESC,"id" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_notes_author_id_client_key_key" ON "supplier_notes" ("author_id","client_key") WHERE "client_key" is not null;--> statement-breakpoint
CREATE INDEX "supplier_search_keys_kind_key_idx" ON "supplier_search_keys" ("kind","key" text_pattern_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_code_key" ON "suppliers" ("code") WHERE "code" is not null and "code" <> '';--> statement-breakpoint
CREATE INDEX "suppliers_email_idx" ON "suppliers" ("email" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "suppliers_is_active_created_at_id_idx" ON "suppliers" ("is_active","created_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "suppliers_balance_payable_idx" ON "suppliers" ("balance_payable" DESC);--> statement-breakpoint
CREATE INDEX "goods_receipt_lines_purchase_order_line_id_index" ON "goods_receipt_lines" ("purchase_order_line_id");--> statement-breakpoint
CREATE INDEX "goods_receipt_lines_product_id_variant_id_index" ON "goods_receipt_lines" ("product_id","variant_id");--> statement-breakpoint
CREATE INDEX "goods_receipts_received_at_id_index" ON "goods_receipts" ("received_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "goods_receipts_supplier_id_received_at_index" ON "goods_receipts" ("supplier_id","received_at" DESC);--> statement-breakpoint
CREATE INDEX "goods_receipts_location_id_received_at_index" ON "goods_receipts" ("location_id","received_at" DESC);--> statement-breakpoint
CREATE INDEX "goods_receipts_purchase_order_id_index" ON "goods_receipts" ("purchase_order_id");--> statement-breakpoint
CREATE INDEX "goods_receipts_supplier_id_location_id_billing_status_index" ON "goods_receipts" ("supplier_id","location_id","billing_status");--> statement-breakpoint
CREATE UNIQUE INDEX "goods_receipts_request_key_index" ON "goods_receipts" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "purchase_order_lines_product_id_variant_id_index" ON "purchase_order_lines" ("product_id","variant_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_created_at_index" ON "purchase_orders" ("created_at" DESC);--> statement-breakpoint
CREATE INDEX "purchase_orders_status_created_at_index" ON "purchase_orders" ("status","created_at" DESC);--> statement-breakpoint
CREATE INDEX "purchase_orders_supplier_id_created_at_index" ON "purchase_orders" ("supplier_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "purchase_orders_location_id_created_at_index" ON "purchase_orders" ("location_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "purchase_orders_status_location_id_index" ON "purchase_orders" ("status","location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_orders_request_key_index" ON "purchase_orders" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "purchase_return_applications_bill_id_index" ON "purchase_return_applications" ("bill_id");--> statement-breakpoint
CREATE INDEX "purchase_return_billed_parts_bill_line_id_index" ON "purchase_return_billed_parts" ("bill_line_id");--> statement-breakpoint
CREATE INDEX "purchase_return_lines_goods_receipt_line_id_index" ON "purchase_return_lines" ("goods_receipt_line_id");--> statement-breakpoint
CREATE INDEX "purchase_return_lines_product_id_variant_id_index" ON "purchase_return_lines" ("product_id","variant_id");--> statement-breakpoint
CREATE INDEX "purchase_returns_returned_at_id_index" ON "purchase_returns" ("returned_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "purchase_returns_supplier_id_returned_at_index" ON "purchase_returns" ("supplier_id","returned_at" DESC);--> statement-breakpoint
CREATE INDEX "purchase_returns_location_id_returned_at_index" ON "purchase_returns" ("location_id","returned_at" DESC);--> statement-breakpoint
CREATE INDEX "purchase_returns_goods_receipt_id_index" ON "purchase_returns" ("goods_receipt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_returns_request_key_index" ON "purchase_returns" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "stock_adjustment_lines_product_id_variant_id_index" ON "stock_adjustment_lines" ("product_id","variant_id");--> statement-breakpoint
CREATE INDEX "stock_adjustments_status_created_at_index" ON "stock_adjustments" ("status","created_at" DESC);--> statement-breakpoint
CREATE INDEX "stock_adjustments_location_id_created_at_index" ON "stock_adjustments" ("location_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "stock_adjustments_created_at_index" ON "stock_adjustments" ("created_at" DESC);--> statement-breakpoint
CREATE INDEX "stock_adjustments_source_kind_source_id_index" ON "stock_adjustments" ("source_kind","source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_adjustments_request_key_index" ON "stock_adjustments" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "stock_batches_product_id_variant_id_location_id_expiry_index" ON "stock_batches" ("product_id","variant_id","location_id","expiry");--> statement-breakpoint
CREATE INDEX "stock_batches_expiry_on_hand_index" ON "stock_batches" ("expiry","on_hand");--> statement-breakpoint
CREATE INDEX "stock_count_lines_product_id_variant_id_index" ON "stock_count_lines" ("product_id","variant_id");--> statement-breakpoint
CREATE INDEX "stock_counts_status_created_at_index" ON "stock_counts" ("status","created_at" DESC);--> statement-breakpoint
CREATE INDEX "stock_counts_location_id_created_at_index" ON "stock_counts" ("location_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "stock_counts_created_at_index" ON "stock_counts" ("created_at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "stock_counts_request_key_index" ON "stock_counts" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "stock_levels_location_id_on_hand_index" ON "stock_levels" ("location_id","on_hand");--> statement-breakpoint
CREATE INDEX "stock_levels_location_id_product_id_index" ON "stock_levels" ("location_id","product_id");--> statement-breakpoint
CREATE INDEX "stock_movements_product_id_variant_id_at_id_index" ON "stock_movements" ("product_id","variant_id","at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "stock_movements_location_id_at_id_index" ON "stock_movements" ("location_id","at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "stock_movements_source_id_kind_index" ON "stock_movements" ("source_id","kind");--> statement-breakpoint
CREATE INDEX "stock_movements_oversold_at_index" ON "stock_movements" ("at" DESC) WHERE "oversold";--> statement-breakpoint
CREATE INDEX "stock_movements_at_kind_index" ON "stock_movements" ("at" DESC,"kind");--> statement-breakpoint
CREATE INDEX "supplier_bill_credits_purchase_return_id_index" ON "supplier_bill_credits" ("purchase_return_id");--> statement-breakpoint
CREATE INDEX "supplier_bill_goods_receipts_goods_receipt_id_index" ON "supplier_bill_goods_receipts" ("goods_receipt_id");--> statement-breakpoint
CREATE INDEX "supplier_bill_lines_goods_receipt_line_id_index" ON "supplier_bill_lines" ("goods_receipt_line_id");--> statement-breakpoint
CREATE INDEX "supplier_bill_lines_product_id_variant_id_index" ON "supplier_bill_lines" ("product_id","variant_id");--> statement-breakpoint
CREATE INDEX "supplier_bill_payments_payment_id_index" ON "supplier_bill_payments" ("payment_id");--> statement-breakpoint
CREATE INDEX "supplier_bills_bill_date_id_index" ON "supplier_bills" ("bill_date" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "supplier_bills_supplier_id_bill_date_index" ON "supplier_bills" ("supplier_id","bill_date" DESC);--> statement-breakpoint
CREATE INDEX "supplier_bills_location_id_bill_date_index" ON "supplier_bills" ("location_id","bill_date" DESC);--> statement-breakpoint
CREATE INDEX "supplier_bills_supplier_id_status_due_date_index" ON "supplier_bills" ("supplier_id","status","due_date");--> statement-breakpoint
CREATE INDEX "supplier_bills_status_due_date_index" ON "supplier_bills" ("status","due_date");--> statement-breakpoint
CREATE INDEX "supplier_bills_open_due_date_index" ON "supplier_bills" ("due_date","id") WHERE "due_amount" > 0;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_bills_supplier_id_supplier_reference_key_index" ON "supplier_bills" ("supplier_id","supplier_reference_key") WHERE "supplier_reference_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_bills_request_key_index" ON "supplier_bills" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "supplier_payment_allocations_bill_id_index" ON "supplier_payment_allocations" ("bill_id");--> statement-breakpoint
CREATE INDEX "supplier_payment_allocations_opening_due_id_index" ON "supplier_payment_allocations" ("opening_due_id") WHERE "opening_due_id" is not null;--> statement-breakpoint
CREATE INDEX "supplier_payments_paid_at_id_index" ON "supplier_payments" ("paid_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "supplier_payments_supplier_id_paid_at_index" ON "supplier_payments" ("supplier_id","paid_at" DESC);--> statement-breakpoint
CREATE INDEX "supplier_payments_location_id_paid_at_index" ON "supplier_payments" ("location_id","paid_at" DESC);--> statement-breakpoint
CREATE INDEX "supplier_payments_supplier_id_unallocated_amount_index" ON "supplier_payments" ("supplier_id","unallocated_amount");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_payments_request_key_index" ON "supplier_payments" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "transfer_items_product_id_variant_id_index" ON "transfer_items" ("product_id","variant_id");--> statement-breakpoint
CREATE INDEX "transfers_created_at_index" ON "transfers" ("created_at" DESC);--> statement-breakpoint
CREATE INDEX "transfers_status_created_at_index" ON "transfers" ("status","created_at" DESC);--> statement-breakpoint
CREATE INDEX "transfers_from_location_id_created_at_index" ON "transfers" ("from_location_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "transfers_to_location_id_created_at_index" ON "transfers" ("to_location_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "transfers_status_to_location_id_index" ON "transfers" ("status","to_location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "transfers_request_key_index" ON "transfers" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_advance_refunds_receipt_position_key" ON "customer_advance_refunds" ("receipt_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_receipt_allocations_receipt_position_key" ON "customer_receipt_allocations" ("receipt_id","position");--> statement-breakpoint
CREATE INDEX "customer_receipt_allocations_sale_idx" ON "customer_receipt_allocations" ("sale_id");--> statement-breakpoint
CREATE INDEX "customer_receipt_allocations_opening_due_idx" ON "customer_receipt_allocations" ("opening_due_id") WHERE "opening_due_id" is not null;--> statement-breakpoint
CREATE INDEX "customer_receipt_allocations_at_idx" ON "customer_receipt_allocations" ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_receipts_number_key" ON "customer_receipts" ("number");--> statement-breakpoint
CREATE INDEX "customer_receipts_received_at_idx" ON "customer_receipts" ("received_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "customer_receipts_customer_received_at_idx" ON "customer_receipts" ("customer_id","received_at" DESC);--> statement-breakpoint
CREATE INDEX "customer_receipts_location_received_at_idx" ON "customer_receipts" ("location_id","received_at" DESC);--> statement-breakpoint
CREATE INDEX "customer_receipts_customer_unallocated_idx" ON "customer_receipts" ("customer_id","unallocated_amount");--> statement-breakpoint
CREATE INDEX "customer_receipts_register_session_idx" ON "customer_receipts" ("register_session_id") WHERE "register_session_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_receipts_request_key_key" ON "customer_receipts" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "customer_receipts_status_reversed_at_idx" ON "customer_receipts" ("status","reversed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_write_off_lines_write_off_position_key" ON "customer_write_off_lines" ("write_off_id","position");--> statement-breakpoint
CREATE INDEX "customer_write_off_lines_sale_idx" ON "customer_write_off_lines" ("sale_id");--> statement-breakpoint
CREATE INDEX "customer_write_off_lines_opening_due_idx" ON "customer_write_off_lines" ("opening_due_id") WHERE "opening_due_id" is not null;--> statement-breakpoint
CREATE INDEX "customer_write_offs_customer_written_off_at_idx" ON "customer_write_offs" ("customer_id","written_off_at" DESC);--> statement-breakpoint
CREATE INDEX "customer_write_offs_written_off_at_idx" ON "customer_write_offs" ("written_off_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "customer_write_offs_receipt_idx" ON "customer_write_offs" ("receipt_id") WHERE "receipt_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_write_offs_request_key_key" ON "customer_write_offs" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "gift_card_transactions_key_key" ON "gift_card_transactions" ("key");--> statement-breakpoint
CREATE INDEX "gift_card_transactions_card_at_idx" ON "gift_card_transactions" ("gift_card_id","at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "gift_card_transactions_sale_kind_idx" ON "gift_card_transactions" ("sale_id","kind") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE INDEX "gift_card_transactions_kind_at_idx" ON "gift_card_transactions" ("kind","at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "gift_cards_code_key" ON "gift_cards" ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "gift_cards_number_key" ON "gift_cards" ("number");--> statement-breakpoint
CREATE INDEX "gift_cards_status_issued_at_idx" ON "gift_cards" ("status","issued_at" DESC);--> statement-breakpoint
CREATE INDEX "gift_cards_issued_at_idx" ON "gift_cards" ("issued_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "gift_cards_status_expires_at_idx" ON "gift_cards" ("status","expires_at") WHERE "expires_at" is not null;--> statement-breakpoint
CREATE INDEX "gift_cards_customer_issued_at_idx" ON "gift_cards" ("customer_id","issued_at" DESC) WHERE "customer_id" is not null;--> statement-breakpoint
CREATE INDEX "gift_cards_issued_sale_idx" ON "gift_cards" ("issued_sale_id") WHERE "issued_sale_id" is not null;--> statement-breakpoint
CREATE INDEX "gift_cards_last4_idx" ON "gift_cards" ("last4");--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_transactions_key_key" ON "loyalty_transactions" ("key");--> statement-breakpoint
CREATE INDEX "loyalty_transactions_customer_at_idx" ON "loyalty_transactions" ("customer_id","at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "loyalty_transactions_sale_kind_idx" ON "loyalty_transactions" ("sale_id","kind") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE INDEX "loyalty_transactions_kind_at_idx" ON "loyalty_transactions" ("kind","at" DESC);--> statement-breakpoint
CREATE INDEX "loyalty_transactions_at_location_idx" ON "loyalty_transactions" ("at","location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "register_cash_events_session_position_key" ON "register_cash_events" ("register_session_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "register_cash_events_session_request_key" ON "register_cash_events" ("register_session_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "register_sessions_number_key" ON "register_sessions" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "register_sessions_open_register_key" ON "register_sessions" ("register_id") WHERE "status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "register_sessions_open_request_id_key" ON "register_sessions" ("open_request_id");--> statement-breakpoint
CREATE INDEX "register_sessions_register_opened_at_idx" ON "register_sessions" ("register_id","opened_at" DESC);--> statement-breakpoint
CREATE INDEX "register_sessions_location_opened_at_idx" ON "register_sessions" ("location_id","opened_at" DESC);--> statement-breakpoint
CREATE INDEX "register_sessions_opened_at_idx" ON "register_sessions" ("opened_at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "sale_line_batches_line_position_key" ON "sale_line_batches" ("sale_line_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "sale_line_taxes_line_position_key" ON "sale_line_taxes" ("sale_line_id","position");--> statement-breakpoint
CREATE INDEX "sale_line_taxes_rate_idx" ON "sale_line_taxes" ("rate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sale_lines_sale_position_key" ON "sale_lines" ("sale_id","position");--> statement-breakpoint
CREATE INDEX "sale_lines_product_idx" ON "sale_lines" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sale_return_balance_refunds_return_position_key" ON "sale_return_balance_refunds" ("return_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "sale_return_exchange_settlements_return_position_key" ON "sale_return_exchange_settlements" ("return_id","position");--> statement-breakpoint
CREATE INDEX "sale_return_exchange_settlements_at_idx" ON "sale_return_exchange_settlements" ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "sale_return_line_batches_line_position_key" ON "sale_return_line_batches" ("return_line_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "sale_return_lines_return_position_key" ON "sale_return_lines" ("return_id","position");--> statement-breakpoint
CREATE INDEX "sale_return_lines_sale_line_idx" ON "sale_return_lines" ("sale_line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sale_returns_number_key" ON "sale_returns" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "sale_returns_request_id_key" ON "sale_returns" ("request_id");--> statement-breakpoint
CREATE INDEX "sale_returns_sale_idx" ON "sale_returns" ("sale_id");--> statement-breakpoint
CREATE INDEX "sale_returns_location_returned_at_idx" ON "sale_returns" ("location_id","returned_at" DESC);--> statement-breakpoint
CREATE INDEX "sale_returns_customer_returned_at_idx" ON "sale_returns" ("customer_id","returned_at" DESC) WHERE "customer_id" is not null;--> statement-breakpoint
CREATE INDEX "sale_returns_register_session_idx" ON "sale_returns" ("register_session_id") WHERE "register_session_id" is not null;--> statement-breakpoint
CREATE INDEX "sale_returns_exchange_sale_idx" ON "sale_returns" ("exchange_sale_id") WHERE "exchange_sale_id" is not null;--> statement-breakpoint
CREATE INDEX "sale_returns_returned_at_idx" ON "sale_returns" ("returned_at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "sale_tenders_sale_position_key" ON "sale_tenders" ("sale_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "sale_tenders_sale_request_key" ON "sale_tenders" ("sale_id","request_id") WHERE "request_id" is not null;--> statement-breakpoint
CREATE INDEX "sale_tenders_session_idx" ON "sale_tenders" ("session_id") WHERE "session_id" is not null;--> statement-breakpoint
CREATE INDEX "sale_tenders_collected_at_idx" ON "sale_tenders" ("collected_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_number_key" ON "sales" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_client_request_id_key" ON "sales" ("client_request_id") WHERE "client_request_id" is not null;--> statement-breakpoint
CREATE INDEX "sales_local_receipt_number_idx" ON "sales" ("local_receipt_number") WHERE "local_receipt_number" is not null;--> statement-breakpoint
CREATE INDEX "sales_location_sold_at_idx" ON "sales" ("location_id","sold_at" DESC);--> statement-breakpoint
CREATE INDEX "sales_register_sold_at_idx" ON "sales" ("register_id","sold_at" DESC);--> statement-breakpoint
CREATE INDEX "sales_cashier_sold_at_idx" ON "sales" ("cashier_id","sold_at" DESC);--> statement-breakpoint
CREATE INDEX "sales_salesperson_sold_at_idx" ON "sales" ("salesperson_id","sold_at" DESC) WHERE "salesperson_id" is not null;--> statement-breakpoint
CREATE INDEX "sales_customer_sold_at_idx" ON "sales" ("customer_id","sold_at" DESC) WHERE "customer_id" is not null;--> statement-breakpoint
CREATE INDEX "sales_register_session_idx" ON "sales" ("register_session_id") WHERE "register_session_id" is not null;--> statement-breakpoint
CREATE INDEX "sales_due_customer_idx" ON "sales" ("due","customer_id") WHERE "due" > 0;--> statement-breakpoint
CREATE INDEX "sales_status_sold_at_idx" ON "sales" ("status","sold_at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_recoveries_key_key" ON "accounting_recoveries" ("key");--> statement-breakpoint
CREATE INDEX "accounting_recoveries_next_attempt_idx" ON "accounting_recoveries" ("next_attempt_at","id");--> statement-breakpoint
CREATE INDEX "bank_reconciliation_lines_line_idx" ON "bank_reconciliation_lines" ("line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_reconciliations_draft_key" ON "bank_reconciliations" ("account_id") WHERE "status" = 'draft';--> statement-breakpoint
CREATE INDEX "bank_reconciliations_account_status_day_idx" ON "bank_reconciliations" ("account_id","status","statement_day" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "expenses_number_key" ON "expenses" ("number");--> statement-breakpoint
CREATE INDEX "expenses_day_id_idx" ON "expenses" ("day" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "expenses_location_day_idx" ON "expenses" ("location_id","day" DESC);--> statement-breakpoint
CREATE INDEX "expenses_category_day_idx" ON "expenses" ("category_account_id","day" DESC);--> statement-breakpoint
CREATE INDEX "expenses_unpaid_idx" ON "expenses" ("paid_account_id","settlement_seq","status");--> statement-breakpoint
CREATE INDEX "expenses_recurring_due_idx" ON "expenses" ("recurring_enabled","recurring_next_due_day");--> statement-breakpoint
CREATE UNIQUE INDEX "expenses_recurring_template_day_key" ON "expenses" ("recurring_template_id","day") WHERE "recurring_template_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "expenses_request_key_key" ON "expenses" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_periods_label_closed_key" ON "fiscal_periods" ("label") WHERE "status" = 'closed';--> statement-breakpoint
CREATE INDEX "fiscal_periods_status_to_idx" ON "fiscal_periods" ("status","to" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "fixed_assets_number_key" ON "fixed_assets" ("number");--> statement-breakpoint
CREATE INDEX "fixed_assets_status_acquired_idx" ON "fixed_assets" ("status","acquired_day" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "fixed_assets_request_key_key" ON "fixed_assets" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "fund_transfers_number_key" ON "fund_transfers" ("number");--> statement-breakpoint
CREATE INDEX "fund_transfers_transferred_id_idx" ON "fund_transfers" ("transferred_at" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "fund_transfers_from_account_idx" ON "fund_transfers" ("from_account_id","transferred_at" DESC);--> statement-breakpoint
CREATE INDEX "fund_transfers_to_account_idx" ON "fund_transfers" ("to_account_id","transferred_at" DESC);--> statement-breakpoint
CREATE INDEX "fund_transfers_location_idx" ON "fund_transfers" ("location_id","transferred_at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "fund_transfers_request_key_key" ON "fund_transfers" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "journal_attachments_journal_created_idx" ON "journal_attachments" ("journal_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "journal_attachments_key_key" ON "journal_attachments" ("key");--> statement-breakpoint
CREATE UNIQUE INDEX "journal_lines_journal_position_key" ON "journal_lines" ("journal_id","position");--> statement-breakpoint
CREATE INDEX "journal_lines_account_day_idx" ON "journal_lines" ("account_id","day");--> statement-breakpoint
CREATE INDEX "journal_lines_location_day_idx" ON "journal_lines" ("location_id","day");--> statement-breakpoint
CREATE INDEX "journal_lines_party_day_idx" ON "journal_lines" ("party_id","day") WHERE "party_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "journals_key_key" ON "journals" ("key");--> statement-breakpoint
CREATE UNIQUE INDEX "journals_number_key" ON "journals" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "journals_reversal_of_key" ON "journals" ("reversal_of") WHERE "reversal_of" is not null;--> statement-breakpoint
CREATE INDEX "journals_day_id_idx" ON "journals" ("day" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "journals_source_idx" ON "journals" ("source_kind","source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_accounts_code_key" ON "ledger_accounts" ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_accounts_system_key_key" ON "ledger_accounts" ("system_key") WHERE "system_key" is not null;--> statement-breakpoint
CREATE INDEX "ledger_accounts_type_code_idx" ON "ledger_accounts" ("type","code");--> statement-breakpoint
CREATE INDEX "ledger_accounts_parent_id_idx" ON "ledger_accounts" ("parent_id") WHERE "parent_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "loan_repayments_loan_seq_key" ON "loan_repayments" ("loan_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "loans_number_key" ON "loans" ("number");--> statement-breakpoint
CREATE INDEX "loans_day_id_idx" ON "loans" ("day" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "loans_location_day_idx" ON "loans" ("location_id","day" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "loans_request_key_key" ON "loans" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "opening_balances_number_key" ON "opening_balances" ("number");--> statement-breakpoint
CREATE INDEX "opening_balances_day_id_idx" ON "opening_balances" ("day" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "opening_balances_account_day_idx" ON "opening_balances" ("account_id","day" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "opening_balances_request_key_key" ON "opening_balances" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "opening_balances_live_account_key_key" ON "opening_balances" ("live_account_key") WHERE "live_account_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "opening_dues_number_key" ON "opening_dues" ("number");--> statement-breakpoint
CREATE INDEX "opening_dues_party_idx" ON "opening_dues" ("party_type","party_id","status","due");--> statement-breakpoint
CREATE INDEX "opening_dues_day_id_idx" ON "opening_dues" ("day" DESC,"id" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "opening_dues_request_key_key" ON "opening_dues" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "owner_money_number_key" ON "owner_money" ("number");--> statement-breakpoint
CREATE INDEX "owner_money_day_id_idx" ON "owner_money" ("day" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "owner_money_location_day_idx" ON "owner_money" ("location_id","day" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "owner_money_request_key_key" ON "owner_money" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "auth_accounts" ADD CONSTRAINT "auth_accounts_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth_two_factors" ADD CONSTRAINT "auth_two_factors_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "phone_otps" ADD CONSTRAINT "phone_otps_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_branch_roles" ADD CONSTRAINT "user_branch_roles_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_branch_roles" ADD CONSTRAINT "user_branch_roles_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "user_branch_roles" ADD CONSTRAINT "user_branch_roles_role_id_roles_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id");--> statement-breakpoint
ALTER TABLE "user_extra_roles" ADD CONSTRAINT "user_extra_roles_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_extra_roles" ADD CONSTRAINT "user_extra_roles_role_id_roles_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id");--> statement-breakpoint
ALTER TABLE "user_locations" ADD CONSTRAINT "user_locations_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_locations" ADD CONSTRAINT "user_locations_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "user_registers" ADD CONSTRAINT "user_registers_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_registers" ADD CONSTRAINT "user_registers_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_id_roles_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id");--> statement-breakpoint
ALTER TABLE "barcode_registry" ADD CONSTRAINT "barcode_registry_product_id_products_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "barcode_registry" ADD CONSTRAINT "barcode_registry_variant_id_product_variants_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_categories_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "categories"("id");--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_tax_group_id_tax_groups_id_fkey" FOREIGN KEY ("tax_group_id") REFERENCES "tax_groups"("id");--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_stock_from_location_id_locations_id_fkey" FOREIGN KEY ("stock_from_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_default_tax_group_id_tax_groups_id_fkey" FOREIGN KEY ("default_tax_group_id") REFERENCES "tax_groups"("id");--> statement-breakpoint
ALTER TABLE "product_available_at" ADD CONSTRAINT "product_available_at_product_id_products_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_available_at" ADD CONSTRAINT "product_available_at_location_id_locations_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "product_branch_prices" ADD CONSTRAINT "product_branch_prices_product_id_products_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_branch_prices" ADD CONSTRAINT "product_branch_prices_location_id_locations_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "product_branch_prices" ADD CONSTRAINT "product_branch_prices_variant_id_product_variants_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_group_prices" ADD CONSTRAINT "product_group_prices_product_id_products_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_group_prices" ADD CONSTRAINT "product_group_prices_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "customer_groups"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_group_prices" ADD CONSTRAINT "product_group_prices_variant_id_product_variants_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_product_id_products_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_category_id_categories_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_brand_id_brands_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_unit_id_units_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_tax_group_id_tax_groups_id_fkey" FOREIGN KEY ("tax_group_id") REFERENCES "tax_groups"("id");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_default_supplier_id_fkey" FOREIGN KEY ("default_supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "registers" ADD CONSTRAINT "registers_location_id_locations_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "tax_group_components" ADD CONSTRAINT "tax_group_components_tax_group_id_tax_groups_id_fkey" FOREIGN KEY ("tax_group_id") REFERENCES "tax_groups"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "tax_group_components" ADD CONSTRAINT "tax_group_components_rate_id_tax_rates_id_fkey" FOREIGN KEY ("rate_id") REFERENCES "tax_rates"("id");--> statement-breakpoint
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_search_keys" ADD CONSTRAINT "customer_search_keys_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "customer_groups"("id");--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_created_location_id_fkey" FOREIGN KEY ("created_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "store_credit_accounts" ADD CONSTRAINT "store_credit_accounts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "store_credit_transactions" ADD CONSTRAINT "store_credit_transactions_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "store_credit_accounts"("id");--> statement-breakpoint
ALTER TABLE "store_credit_transactions" ADD CONSTRAINT "store_credit_transactions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "store_credit_transactions" ADD CONSTRAINT "store_credit_transactions_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "store_credit_transactions" ADD CONSTRAINT "store_credit_transactions_return_id_fkey" FOREIGN KEY ("return_id") REFERENCES "sale_returns"("id");--> statement-breakpoint
ALTER TABLE "supplier_notes" ADD CONSTRAINT "supplier_notes_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "supplier_notes" ADD CONSTRAINT "supplier_notes_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "supplier_search_keys" ADD CONSTRAINT "supplier_search_keys_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_goods_receipt_id_fkey" FOREIGN KEY ("goods_receipt_id") REFERENCES "goods_receipts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_purchase_order_line_id_fkey" FOREIGN KEY ("purchase_order_line_id") REFERENCES "purchase_order_lines"("id");--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id");--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_sent_by_user_id_fkey" FOREIGN KEY ("sent_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "purchase_return_applications" ADD CONSTRAINT "purchase_return_applications_purchase_return_id_fkey" FOREIGN KEY ("purchase_return_id") REFERENCES "purchase_returns"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "purchase_return_applications" ADD CONSTRAINT "purchase_return_applications_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "supplier_bills"("id");--> statement-breakpoint
ALTER TABLE "purchase_return_applications" ADD CONSTRAINT "purchase_return_applications_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "purchase_return_applications" ADD CONSTRAINT "purchase_return_applications_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "purchase_return_billed_parts" ADD CONSTRAINT "purchase_return_billed_parts_purchase_return_line_id_fkey" FOREIGN KEY ("purchase_return_line_id") REFERENCES "purchase_return_lines"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "purchase_return_billed_parts" ADD CONSTRAINT "purchase_return_billed_parts_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "supplier_bills"("id");--> statement-breakpoint
ALTER TABLE "purchase_return_billed_parts" ADD CONSTRAINT "purchase_return_billed_parts_bill_line_id_fkey" FOREIGN KEY ("bill_line_id") REFERENCES "supplier_bill_lines"("id");--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_purchase_return_id_fkey" FOREIGN KEY ("purchase_return_id") REFERENCES "purchase_returns"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_goods_receipt_line_id_fkey" FOREIGN KEY ("goods_receipt_line_id") REFERENCES "goods_receipt_lines"("id");--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "purchase_return_refunds" ADD CONSTRAINT "purchase_return_refunds_purchase_return_id_fkey" FOREIGN KEY ("purchase_return_id") REFERENCES "purchase_returns"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "purchase_return_refunds" ADD CONSTRAINT "purchase_return_refunds_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "purchase_return_refunds" ADD CONSTRAINT "purchase_return_refunds_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "purchase_return_refunds" ADD CONSTRAINT "purchase_return_refunds_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_goods_receipt_id_fkey" FOREIGN KEY ("goods_receipt_id") REFERENCES "goods_receipts"("id");--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_stock_adjustment_id_fkey" FOREIGN KEY ("stock_adjustment_id") REFERENCES "stock_adjustments"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_stock_count_id_fkey" FOREIGN KEY ("stock_count_id") REFERENCES "stock_counts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_counted_by_user_id_fkey" FOREIGN KEY ("counted_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_submitted_by_user_id_fkey" FOREIGN KEY ("submitted_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_adjustment_id_fkey" FOREIGN KEY ("adjustment_id") REFERENCES "stock_adjustments"("id");--> statement-breakpoint
ALTER TABLE "stock_levels" ADD CONSTRAINT "stock_levels_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "stock_levels" ADD CONSTRAINT "stock_levels_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "stock_levels" ADD CONSTRAINT "stock_levels_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "supplier_bill_credits" ADD CONSTRAINT "supplier_bill_credits_supplier_bill_id_fkey" FOREIGN KEY ("supplier_bill_id") REFERENCES "supplier_bills"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "supplier_bill_credits" ADD CONSTRAINT "supplier_bill_credits_purchase_return_id_fkey" FOREIGN KEY ("purchase_return_id") REFERENCES "purchase_returns"("id");--> statement-breakpoint
ALTER TABLE "supplier_bill_goods_receipts" ADD CONSTRAINT "supplier_bill_goods_receipts_supplier_bill_id_fkey" FOREIGN KEY ("supplier_bill_id") REFERENCES "supplier_bills"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "supplier_bill_goods_receipts" ADD CONSTRAINT "supplier_bill_goods_receipts_goods_receipt_id_fkey" FOREIGN KEY ("goods_receipt_id") REFERENCES "goods_receipts"("id");--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_supplier_bill_id_fkey" FOREIGN KEY ("supplier_bill_id") REFERENCES "supplier_bills"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_goods_receipt_id_fkey" FOREIGN KEY ("goods_receipt_id") REFERENCES "goods_receipts"("id");--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_goods_receipt_line_id_fkey" FOREIGN KEY ("goods_receipt_line_id") REFERENCES "goods_receipt_lines"("id");--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "supplier_bill_payments" ADD CONSTRAINT "supplier_bill_payments_supplier_bill_id_fkey" FOREIGN KEY ("supplier_bill_id") REFERENCES "supplier_bills"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "supplier_bill_payments" ADD CONSTRAINT "supplier_bill_payments_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "supplier_payments"("id");--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_voided_by_user_id_fkey" FOREIGN KEY ("voided_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_supplier_payment_id_fkey" FOREIGN KEY ("supplier_payment_id") REFERENCES "supplier_payments"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "supplier_bills"("id");--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_opening_due_id_fkey" FOREIGN KEY ("opening_due_id") REFERENCES "opening_dues"("id");--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "supplier_payment_refunds" ADD CONSTRAINT "supplier_payment_refunds_supplier_payment_id_fkey" FOREIGN KEY ("supplier_payment_id") REFERENCES "supplier_payments"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "supplier_payment_refunds" ADD CONSTRAINT "supplier_payment_refunds_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "supplier_payment_refunds" ADD CONSTRAINT "supplier_payment_refunds_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "supplier_payment_refunds" ADD CONSTRAINT "supplier_payment_refunds_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "transfer_items" ADD CONSTRAINT "transfer_items_transfer_id_fkey" FOREIGN KEY ("transfer_id") REFERENCES "transfers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "transfer_items" ADD CONSTRAINT "transfer_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "transfer_items" ADD CONSTRAINT "transfer_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_from_location_id_fkey" FOREIGN KEY ("from_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_to_location_id_fkey" FOREIGN KEY ("to_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_advance_refunds" ADD CONSTRAINT "customer_advance_refunds_receipt_id_customer_receipts_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "customer_receipts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customer_advance_refunds" ADD CONSTRAINT "customer_advance_refunds_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "customer_advance_refunds" ADD CONSTRAINT "customer_advance_refunds_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "customer_advance_refunds" ADD CONSTRAINT "customer_advance_refunds_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_advance_refunds" ADD CONSTRAINT "customer_advance_refunds_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_receipt_allocations" ADD CONSTRAINT "customer_receipt_allocations_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "customer_receipts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customer_receipt_allocations" ADD CONSTRAINT "customer_receipt_allocations_sale_id_sales_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "customer_receipt_allocations" ADD CONSTRAINT "customer_receipt_allocations_opening_due_id_fkey" FOREIGN KEY ("opening_due_id") REFERENCES "opening_dues"("id");--> statement-breakpoint
ALTER TABLE "customer_receipt_allocations" ADD CONSTRAINT "customer_receipt_allocations_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "customer_receipt_allocations" ADD CONSTRAINT "customer_receipt_allocations_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_register_session_id_register_sessions_id_fkey" FOREIGN KEY ("register_session_id") REFERENCES "register_sessions"("id");--> statement-breakpoint
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_write_off_lines" ADD CONSTRAINT "customer_write_off_lines_write_off_id_fkey" FOREIGN KEY ("write_off_id") REFERENCES "customer_write_offs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customer_write_off_lines" ADD CONSTRAINT "customer_write_off_lines_sale_id_sales_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "customer_write_off_lines" ADD CONSTRAINT "customer_write_off_lines_opening_due_id_fkey" FOREIGN KEY ("opening_due_id") REFERENCES "opening_dues"("id");--> statement-breakpoint
ALTER TABLE "customer_write_off_lines" ADD CONSTRAINT "customer_write_off_lines_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "customer_write_offs" ADD CONSTRAINT "customer_write_offs_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_write_offs" ADD CONSTRAINT "customer_write_offs_receipt_id_customer_receipts_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "customer_receipts"("id");--> statement-breakpoint
ALTER TABLE "customer_write_offs" ADD CONSTRAINT "customer_write_offs_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_write_offs" ADD CONSTRAINT "customer_write_offs_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "gift_card_transactions" ADD CONSTRAINT "gift_card_transactions_gift_card_id_gift_cards_id_fkey" FOREIGN KEY ("gift_card_id") REFERENCES "gift_cards"("id");--> statement-breakpoint
ALTER TABLE "gift_card_transactions" ADD CONSTRAINT "gift_card_transactions_sale_id_sales_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "gift_card_transactions" ADD CONSTRAINT "gift_card_transactions_sale_line_id_sale_lines_id_fkey" FOREIGN KEY ("sale_line_id") REFERENCES "sale_lines"("id");--> statement-breakpoint
ALTER TABLE "gift_card_transactions" ADD CONSTRAINT "gift_card_transactions_return_id_sale_returns_id_fkey" FOREIGN KEY ("return_id") REFERENCES "sale_returns"("id");--> statement-breakpoint
ALTER TABLE "gift_card_transactions" ADD CONSTRAINT "gift_card_transactions_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "gift_card_transactions" ADD CONSTRAINT "gift_card_transactions_store_credit_customer_id_fkey" FOREIGN KEY ("store_credit_customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gift_card_transactions" ADD CONSTRAINT "gift_card_transactions_by_fkey" FOREIGN KEY ("by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "gift_cards" ADD CONSTRAINT "gift_cards_issued_by_fkey" FOREIGN KEY ("issued_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "gift_cards" ADD CONSTRAINT "gift_cards_issued_sale_id_sales_id_fkey" FOREIGN KEY ("issued_sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "gift_cards" ADD CONSTRAINT "gift_cards_issued_sale_line_id_sale_lines_id_fkey" FOREIGN KEY ("issued_sale_line_id") REFERENCES "sale_lines"("id");--> statement-breakpoint
ALTER TABLE "gift_cards" ADD CONSTRAINT "gift_cards_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "gift_cards" ADD CONSTRAINT "gift_cards_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "gift_cards" ADD CONSTRAINT "gift_cards_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "gift_cards" ADD CONSTRAINT "gift_cards_blocked_by_fkey" FOREIGN KEY ("blocked_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_sale_id_sales_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_return_id_sale_returns_id_fkey" FOREIGN KEY ("return_id") REFERENCES "sale_returns"("id");--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_by_fkey" FOREIGN KEY ("by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "register_cash_events" ADD CONSTRAINT "register_cash_events_register_session_id_fkey" FOREIGN KEY ("register_session_id") REFERENCES "register_sessions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "register_cash_events" ADD CONSTRAINT "register_cash_events_by_fkey" FOREIGN KEY ("by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "register_cash_events" ADD CONSTRAINT "register_cash_events_sale_id_sales_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "register_cash_events" ADD CONSTRAINT "register_cash_events_return_id_sale_returns_id_fkey" FOREIGN KEY ("return_id") REFERENCES "sale_returns"("id");--> statement-breakpoint
ALTER TABLE "register_session_closings" ADD CONSTRAINT "register_session_closings_register_session_id_fkey" FOREIGN KEY ("register_session_id") REFERENCES "register_sessions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "register_session_closings" ADD CONSTRAINT "register_session_closings_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "register_sessions" ADD CONSTRAINT "register_sessions_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "register_sessions" ADD CONSTRAINT "register_sessions_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "register_sessions" ADD CONSTRAINT "register_sessions_opened_by_fkey" FOREIGN KEY ("opened_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "register_sessions" ADD CONSTRAINT "register_sessions_closed_by_fkey" FOREIGN KEY ("closed_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "sale_line_batches" ADD CONSTRAINT "sale_line_batches_sale_line_id_sale_lines_id_fkey" FOREIGN KEY ("sale_line_id") REFERENCES "sale_lines"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sale_line_taxes" ADD CONSTRAINT "sale_line_taxes_sale_line_id_sale_lines_id_fkey" FOREIGN KEY ("sale_line_id") REFERENCES "sale_lines"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_sale_id_sales_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "sale_return_balance_refunds" ADD CONSTRAINT "sale_return_balance_refunds_return_id_sale_returns_id_fkey" FOREIGN KEY ("return_id") REFERENCES "sale_returns"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sale_return_exchange_settlements" ADD CONSTRAINT "sale_return_exchange_settlements_return_id_sale_returns_id_fkey" FOREIGN KEY ("return_id") REFERENCES "sale_returns"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sale_return_exchange_settlements" ADD CONSTRAINT "sale_return_exchange_settlements_by_fkey" FOREIGN KEY ("by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "sale_return_exchange_settlements" ADD CONSTRAINT "sale_return_exchange_settlements_store_credit_txn_id_fkey" FOREIGN KEY ("store_credit_transaction_id") REFERENCES "store_credit_transactions"("id");--> statement-breakpoint
ALTER TABLE "sale_return_exchange_settlements" ADD CONSTRAINT "sale_return_exchange_settlements_register_session_id_fkey" FOREIGN KEY ("register_session_id") REFERENCES "register_sessions"("id");--> statement-breakpoint
ALTER TABLE "sale_return_line_batches" ADD CONSTRAINT "sale_return_line_batches_return_line_id_fkey" FOREIGN KEY ("return_line_id") REFERENCES "sale_return_lines"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sale_return_lines" ADD CONSTRAINT "sale_return_lines_return_id_sale_returns_id_fkey" FOREIGN KEY ("return_id") REFERENCES "sale_returns"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sale_return_lines" ADD CONSTRAINT "sale_return_lines_sale_line_id_sale_lines_id_fkey" FOREIGN KEY ("sale_line_id") REFERENCES "sale_lines"("id");--> statement-breakpoint
ALTER TABLE "sale_return_lines" ADD CONSTRAINT "sale_return_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "sale_return_lines" ADD CONSTRAINT "sale_return_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_sale_id_sales_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_register_session_id_register_sessions_id_fkey" FOREIGN KEY ("register_session_id") REFERENCES "register_sessions"("id");--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_cashier_id_fkey" FOREIGN KEY ("cashier_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_salesperson_id_fkey" FOREIGN KEY ("salesperson_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_refund_store_credit_transaction_id_fkey" FOREIGN KEY ("refund_store_credit_transaction_id") REFERENCES "store_credit_transactions"("id");--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_exchange_sale_id_sales_id_fkey" FOREIGN KEY ("exchange_sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "sale_tenders" ADD CONSTRAINT "sale_tenders_sale_id_sales_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sale_tenders" ADD CONSTRAINT "sale_tenders_collected_by_fkey" FOREIGN KEY ("collected_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "sale_tenders" ADD CONSTRAINT "sale_tenders_session_id_register_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "register_sessions"("id");--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "registers"("id");--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_register_session_id_register_sessions_id_fkey" FOREIGN KEY ("register_session_id") REFERENCES "register_sessions"("id");--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_cashier_id_fkey" FOREIGN KEY ("cashier_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_salesperson_id_fkey" FOREIGN KEY ("salesperson_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_entered_by_fkey" FOREIGN KEY ("entered_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "bank_reconciliation_lines" ADD CONSTRAINT "bank_reconciliation_lines_journal_id_journals_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "journals"("id");--> statement-breakpoint
ALTER TABLE "bank_reconciliation_lines" ADD CONSTRAINT "bank_reconciliation_lines_line_id_journal_lines_id_fkey" FOREIGN KEY ("line_id") REFERENCES "journal_lines"("id");--> statement-breakpoint
ALTER TABLE "bank_reconciliation_lines" ADD CONSTRAINT "bank_reconciliation_lines_reconciliation_id_fkey" FOREIGN KEY ("reconciliation_id") REFERENCES "bank_reconciliations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bank_reconciliations" ADD CONSTRAINT "bank_reconciliations_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "bank_reconciliations" ADD CONSTRAINT "bank_reconciliations_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "bank_reconciliations" ADD CONSTRAINT "bank_reconciliations_completed_by_user_id_fkey" FOREIGN KEY ("completed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_category_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("category_account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_paid_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("paid_account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_paid_location_id_fkey" FOREIGN KEY ("paid_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_settlement_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("settlement_account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_settlement_location_id_fkey" FOREIGN KEY ("settlement_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_settled_by_user_id_fkey" FOREIGN KEY ("settled_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_recurring_template_id_expenses_id_fkey" FOREIGN KEY ("recurring_template_id") REFERENCES "expenses"("id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_recurring_suggested_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("recurring_suggested_account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_voided_by_user_id_fkey" FOREIGN KEY ("voided_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_updated_by_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "fiscal_periods" ADD CONSTRAINT "fiscal_periods_closed_by_user_id_fkey" FOREIGN KEY ("closed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "fiscal_periods" ADD CONSTRAINT "fiscal_periods_reopened_by_user_id_fkey" FOREIGN KEY ("reopened_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_asset_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("asset_account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_paid_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("paid_account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_paid_location_id_fkey" FOREIGN KEY ("paid_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_disposal_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("disposal_account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_disposal_account_location_id_fkey" FOREIGN KEY ("disposal_account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_disposal_by_user_id_fkey" FOREIGN KEY ("disposal_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_voided_by_user_id_fkey" FOREIGN KEY ("voided_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_from_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("from_account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_to_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("to_account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_from_location_id_fkey" FOREIGN KEY ("from_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_to_location_id_fkey" FOREIGN KEY ("to_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "journal_attachments" ADD CONSTRAINT "journal_attachments_journal_id_journals_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "journals"("id");--> statement-breakpoint
ALTER TABLE "journal_attachments" ADD CONSTRAINT "journal_attachments_uploaded_by_user_id_fkey" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_journal_id_day_fkey" FOREIGN KEY ("journal_id","day") REFERENCES "journals"("id","day") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "journals" ADD CONSTRAINT "journals_reversal_of_journals_id_fkey" FOREIGN KEY ("reversal_of") REFERENCES "journals"("id");--> statement-breakpoint
ALTER TABLE "journals" ADD CONSTRAINT "journals_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "journals" ADD CONSTRAINT "journals_posted_by_user_id_fkey" FOREIGN KEY ("posted_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_parent_id_ledger_accounts_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "loan_repayments" ADD CONSTRAINT "loan_repayments_loan_id_loans_id_fkey" FOREIGN KEY ("loan_id") REFERENCES "loans"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "loan_repayments" ADD CONSTRAINT "loan_repayments_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "loan_repayments" ADD CONSTRAINT "loan_repayments_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "loan_repayments" ADD CONSTRAINT "loan_repayments_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "loan_repayments" ADD CONSTRAINT "loan_repayments_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "opening_balances" ADD CONSTRAINT "opening_balances_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "opening_balances" ADD CONSTRAINT "opening_balances_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "opening_balances" ADD CONSTRAINT "opening_balances_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "opening_balances" ADD CONSTRAINT "opening_balances_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "opening_balances" ADD CONSTRAINT "opening_balances_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "opening_dues" ADD CONSTRAINT "opening_dues_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "opening_dues" ADD CONSTRAINT "opening_dues_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "opening_dues" ADD CONSTRAINT "opening_dues_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "owner_money" ADD CONSTRAINT "owner_money_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "owner_money" ADD CONSTRAINT "owner_money_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "owner_money" ADD CONSTRAINT "owner_money_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "owner_money" ADD CONSTRAINT "owner_money_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "owner_money" ADD CONSTRAINT "owner_money_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");