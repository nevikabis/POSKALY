CREATE TABLE "customer_moqs" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"trade_type" text,
	"customer_id" varchar(24),
	"min_qty" numeric(20,6) NOT NULL,
	"pack_qty" numeric(20,6),
	"note" varchar(200),
	"status" text DEFAULT 'active' NOT NULL,
	"set_by" varchar(24),
	"voided_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_moqs_status_check" CHECK ("status" in ('active', 'void')),
	CONSTRAINT "customer_moqs_scope_check" CHECK ("trade_type" is null or "customer_id" is null),
	CONSTRAINT "customer_moqs_trade_type_check" CHECK ("trade_type" is null or "trade_type" ~ '^[a-z][a-z0-9_]{0,39}$'),
	CONSTRAINT "customer_moqs_qty_check" CHECK ("min_qty" > 0 and ("pack_qty" is null or "pack_qty" > 0))
);
--> statement-breakpoint
CREATE TABLE "customer_network" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"parent_id" varchar(24),
	"area_id" varchar(24),
	"rep_id" varchar(24),
	"set_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_network_parent_check" CHECK ("parent_id" is null or "parent_id" <> "customer_id")
);
--> statement-breakpoint
CREATE TABLE "moq_flags" (
	"id" varchar(24) PRIMARY KEY,
	"sale_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"customer_id" varchar(24),
	"qty" numeric(20,6) NOT NULL,
	"min_qty" numeric(20,6) NOT NULL,
	"pack_qty" numeric(20,6),
	"status" text DEFAULT 'open' NOT NULL,
	"cleared_by" varchar(24),
	"note" varchar(300),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "moq_flags_status_check" CHECK ("status" in ('open', 'cleared'))
);
--> statement-breakpoint
CREATE TABLE "moq_overrides" (
	"id" varchar(24) PRIMARY KEY,
	"document" text NOT NULL,
	"customer_id" varchar(24),
	"product_id" varchar(24) NOT NULL,
	"reason" varchar(300) NOT NULL,
	"granted_by" varchar(24),
	"expires_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"used_ref" varchar(60),
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "moq_overrides_document_check" CHECK ("document" in ('quotation', 'sales_order', 'sale')),
	CONSTRAINT "moq_overrides_status_check" CHECK ("status" in ('open', 'used', 'void')),
	CONSTRAINT "moq_overrides_reason_check" CHECK (length(trim("reason")) >= 3)
);
--> statement-breakpoint
CREATE TABLE "promotion_network_terms" (
	"id" varchar(24) PRIMARY KEY,
	"promotion_id" varchar(24) NOT NULL,
	"trade_types" jsonb DEFAULT '[]' NOT NULL,
	"territory_ids" jsonb DEFAULT '[]' NOT NULL,
	"set_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promotion_network_terms_lists_check" CHECK (jsonb_typeof("trade_types") = 'array' and jsonb_typeof("territory_ids") = 'array')
);
--> statement-breakpoint
CREATE TABLE "sales_areas" (
	"id" varchar(24) PRIMARY KEY,
	"territory_id" varchar(24) NOT NULL,
	"name" varchar(120) NOT NULL,
	"rep_id" varchar(24),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_areas_status_check" CHECK ("status" in ('active', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "sales_territories" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"code" varchar(30),
	"rep_id" varchar(24),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_territories_status_check" CHECK ("status" in ('active', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "credit_hold_overrides" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"hold_kind" text NOT NULL,
	"document" text NOT NULL,
	"document_ref" varchar(200),
	"days_overdue" integer,
	"amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"reason" varchar(500) NOT NULL,
	"overridden_by" varchar(24),
	"overridden_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_hold_overrides_hold_kind_check" CHECK ("hold_kind" in ('overdue', 'blacklist')),
	CONSTRAINT "credit_hold_overrides_document_check" CHECK ("document" in ('sale', 'sales_order', 'b2b_order')),
	CONSTRAINT "credit_hold_overrides_reason_check" CHECK (length(trim("reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "customer_credit_blocks" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"reason" varchar(500) NOT NULL,
	"blocked_by" varchar(24),
	"blocked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lifted_by" varchar(24),
	"lifted_at" timestamp with time zone,
	"lift_reason" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_credit_blocks_status_check" CHECK ("status" in ('active', 'lifted')),
	CONSTRAINT "customer_credit_blocks_lifted_check" CHECK (("status" = 'lifted') = ("lifted_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "wholesale_notes" (
	"id" varchar(24) PRIMARY KEY,
	"number" text NOT NULL,
	"party" text NOT NULL,
	"kind" text NOT NULL,
	"party_id" varchar(24) NOT NULL,
	"invoice_id" varchar(24) NOT NULL,
	"invoice_number" text NOT NULL,
	"location_id" varchar(24),
	"reason" text NOT NULL,
	"note" varchar(500),
	"amount" numeric(19,4) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"day" date NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"issued_by" varchar(24),
	"status" text DEFAULT 'issued' NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" varchar(24),
	"void_reason" varchar(500),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wholesale_notes_party_check" CHECK ("party" in ('customer', 'supplier')),
	CONSTRAINT "wholesale_notes_kind_check" CHECK ("kind" in ('credit', 'debit')),
	CONSTRAINT "wholesale_notes_reason_check" CHECK ("reason" in ('wrong_price', 'short_supply', 'allowance', 'price_difference', 'damaged', 'other')),
	CONSTRAINT "wholesale_notes_status_check" CHECK ("status" in ('issued', 'void')),
	CONSTRAINT "wholesale_notes_amount_check" CHECK ("amount" > 0),
	CONSTRAINT "wholesale_notes_void_check" CHECK (("status" = 'void') = ("voided_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "supplier_scheme_claims" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"supplier_id" varchar(24) NOT NULL,
	"from_day" date NOT NULL,
	"to_day" date NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"recovered_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"note" varchar(500),
	"created_by" varchar(24),
	"created_by_name" varchar(120),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_scheme_claims_status_check" CHECK ("status" in ('open', 'partly_settled', 'settled', 'cancelled')),
	CONSTRAINT "supplier_scheme_claims_amount_check" CHECK ("amount" > 0 and "recovered_amount" >= 0 and "recovered_amount" <= "amount"),
	CONSTRAINT "supplier_scheme_claims_period_check" CHECK ("to_day" >= "from_day")
);
--> statement-breakpoint
CREATE TABLE "supplier_scheme_entries" (
	"id" varchar(24) PRIMARY KEY,
	"scheme_id" varchar(24) NOT NULL,
	"supplier_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"sale_id" varchar(24) NOT NULL,
	"sale_number" varchar(40) NOT NULL,
	"sale_line_id" varchar(24) NOT NULL,
	"sale_return_id" varchar(24),
	"sale_return_line_id" varchar(24),
	"product_id" varchar(24) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"qty" numeric(20,6) NOT NULL,
	"free_qty" numeric(20,6) DEFAULT '0' NOT NULL,
	"given_value" numeric(19,4) NOT NULL,
	"cost_value" numeric(19,4) NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"claim_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_scheme_entries_kind_check" CHECK ("kind" in ('accrual', 'reversal')),
	CONSTRAINT "supplier_scheme_entries_amount_check" CHECK (("kind" = 'accrual' and "amount" > 0 and "sale_return_line_id" is null) or ("kind" = 'reversal' and "amount" < 0)),
	CONSTRAINT "supplier_scheme_entries_qty_check" CHECK ("qty" > 0 and "free_qty" >= 0 and "given_value" >= 0 and "cost_value" >= 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_scheme_products" (
	"id" varchar(24) PRIMARY KEY,
	"scheme_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supplier_scheme_settlements" (
	"id" varchar(24) PRIMARY KEY,
	"claim_id" varchar(24) NOT NULL,
	"supplier_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"account_id" varchar(24),
	"account_location_id" varchar(24),
	"method" varchar(30),
	"reference" varchar(120),
	"product_id" varchar(24),
	"variant_id" varchar(24),
	"qty" numeric(20,6),
	"location_id" varchar(24),
	"adjustment_id" varchar(24),
	"at" timestamp with time zone NOT NULL,
	"note" varchar(500),
	"by_user_id" varchar(24),
	"by_name" varchar(120),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_scheme_settlements_kind_check" CHECK ("kind" in ('money', 'goods')),
	CONSTRAINT "supplier_scheme_settlements_shape_check" CHECK ("amount" > 0 and (("kind" = 'money' and "account_id" is not null) or ("kind" = 'goods' and "product_id" is not null and "qty" > 0 and "location_id" is not null)))
);
--> statement-breakpoint
CREATE TABLE "supplier_schemes" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"supplier_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"buy_qty" numeric(20,6),
	"get_qty" numeric(20,6),
	"rate_percent" numeric(9,4),
	"supplier_share_percent" numeric(9,4) NOT NULL,
	"shop_share_percent" numeric(9,4) NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"promotion_id" varchar(24),
	"status" text DEFAULT 'active' NOT NULL,
	"note" varchar(500),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_schemes_kind_check" CHECK ("kind" in ('free_goods', 'rate')),
	CONSTRAINT "supplier_schemes_status_check" CHECK ("status" in ('active', 'ended', 'cancelled')),
	CONSTRAINT "supplier_schemes_rule_check" CHECK (("kind" = 'free_goods' and "buy_qty" > 0 and "get_qty" > 0 and "rate_percent" is null) or ("kind" = 'rate' and "rate_percent" > 0 and "rate_percent" <= 100 and "buy_qty" is null and "get_qty" is null)),
	CONSTRAINT "supplier_schemes_share_check" CHECK ("supplier_share_percent" >= 0 and "shop_share_percent" >= 0 and "supplier_share_percent" + "shop_share_percent" = 100),
	CONSTRAINT "supplier_schemes_period_check" CHECK ("ends_on" >= "starts_on")
);
--> statement-breakpoint
CREATE TABLE "purchase_requisition_lines" (
	"id" varchar(24) PRIMARY KEY,
	"requisition_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"qty" numeric(20,6) NOT NULL,
	"ordered_qty" numeric(20,6) DEFAULT '0' NOT NULL,
	"note" varchar(300),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_requisition_lines_qty_check" CHECK ("qty" > 0 and "ordered_qty" >= 0 and "ordered_qty" <= "qty")
);
--> statement-breakpoint
CREATE TABLE "purchase_requisition_orders" (
	"id" varchar(24) PRIMARY KEY,
	"requisition_id" varchar(24) NOT NULL,
	"requisition_line_id" varchar(24) NOT NULL,
	"conversion_key" varchar(200) NOT NULL,
	"purchase_order_id" varchar(24),
	"purchase_order_line_id" varchar(24),
	"qty" numeric(20,6) NOT NULL,
	"status" text DEFAULT 'reserved' NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_requisition_orders_status_check" CHECK ("status" in ('reserved', 'linked', 'released')),
	CONSTRAINT "purchase_requisition_orders_qty_check" CHECK ("qty" > 0),
	CONSTRAINT "purchase_requisition_orders_linked_check" CHECK ("status" <> 'linked' or ("purchase_order_id" is not null and "purchase_order_line_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "purchase_requisitions" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"needed_by" date,
	"reason" varchar(500),
	"requested_by" varchar(24) NOT NULL,
	"requested_by_name" varchar(120),
	"decided_by" varchar(24),
	"decided_by_name" varchar(120),
	"decided_at" timestamp with time zone,
	"decision_note" varchar(500),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_requisitions_status_check" CHECK ("status" in ('pending', 'approved', 'rejected', 'partly_ordered', 'ordered', 'cancelled')),
	CONSTRAINT "purchase_requisitions_approver_check" CHECK ("decided_by" is null or "decided_by" <> "requested_by")
);
--> statement-breakpoint
CREATE TABLE "customer_contract_customers" (
	"id" varchar(24) PRIMARY KEY,
	"contract_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"assigned_by" varchar(24),
	"removed_at" timestamp with time zone,
	"removed_by" varchar(24),
	CONSTRAINT "customer_contract_customers_removed_check" CHECK ("removed_by" is null or "removed_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "customer_contract_lines" (
	"id" varchar(24) PRIMARY KEY,
	"contract_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"pack_unit_id" varchar(24),
	"price" numeric(19,4),
	"percent_off" numeric(9,4),
	"min_qty" numeric(20,6),
	"valid_from" date NOT NULL,
	"valid_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_contract_lines_price_check" CHECK (("price" is null) <> ("percent_off" is null) and ("price" is null or "price" >= 0)),
	CONSTRAINT "customer_contract_lines_percent_check" CHECK ("percent_off" is null or ("percent_off" > 0 and "percent_off" <= 100)),
	CONSTRAINT "customer_contract_lines_min_qty_check" CHECK ("min_qty" is null or "min_qty" > 0),
	CONSTRAINT "customer_contract_lines_dates_check" CHECK ("valid_to" is null or "valid_to" >= "valid_from"),
	CONSTRAINT "customer_contract_lines_position_check" CHECK ("position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "customer_contracts" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"notes" varchar(1000),
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"activated_at" timestamp with time zone,
	"expired_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_by" varchar(24),
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_contracts_status_check" CHECK ("status" in ('draft', 'active', 'expired', 'archived')),
	CONSTRAINT "customer_contracts_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "customer_contracts_version_check" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE TABLE "b2b_carts" (
	"id" varchar(24) PRIMARY KEY,
	"portal_user_id" varchar(24) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"lines" jsonb DEFAULT '[]' NOT NULL,
	"customer_po" varchar(40),
	"requested_on" date,
	"note" text,
	"delivery_address_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "b2b_carts_lines_check" CHECK (jsonb_typeof("lines") = 'array')
);
--> statement-breakpoint
CREATE TABLE "b2b_requests" (
	"id" varchar(24) PRIMARY KEY,
	"seq" integer NOT NULL,
	"number" varchar(20) NOT NULL,
	"customer_id" varchar(24) NOT NULL,
	"portal_user_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"lines" jsonb NOT NULL,
	"currency" varchar(3) NOT NULL,
	"total" numeric(19,4) DEFAULT '0' NOT NULL,
	"over_by" numeric(19,4) DEFAULT '0' NOT NULL,
	"customer_po" varchar(40),
	"requested_on" date,
	"delivery_address" text,
	"note" text,
	"decided_by_portal_user_id" varchar(24),
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"order_id" varchar(24),
	"quotation_id" varchar(24),
	"request_key" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "b2b_requests_kind_check" CHECK ("kind" in ('order', 'quote')),
	CONSTRAINT "b2b_requests_status_check" CHECK ("status" in ('awaiting_approval', 'quote_requested', 'approved', 'rejected')),
	CONSTRAINT "b2b_requests_kind_status_check" CHECK (("kind" = 'quote' and "status" = 'quote_requested') or ("kind" = 'order' and "status" <> 'quote_requested')),
	CONSTRAINT "b2b_requests_lines_check" CHECK (jsonb_typeof("lines") = 'array' and jsonb_array_length("lines") > 0),
	CONSTRAINT "b2b_requests_totals_check" CHECK ("total" >= 0 and "over_by" >= 0),
	CONSTRAINT "b2b_requests_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "b2b_requests_decision_check" CHECK ("kind" = 'quote' or ("status" in ('approved', 'rejected')) = ("decided_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "customer_company_profiles" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"legal_name" varchar(200),
	"registration_number" varchar(80),
	"order_approval_over" numeric(19,4),
	"delivery_addresses" jsonb DEFAULT '[]' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_company_profiles_approval_check" CHECK ("order_approval_over" is null or "order_approval_over" >= 0),
	CONSTRAINT "customer_company_profiles_addresses_check" CHECK (jsonb_typeof("delivery_addresses") = 'array')
);
--> statement-breakpoint
CREATE TABLE "customer_contacts" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"name" varchar(200) NOT NULL,
	"job_title" varchar(120),
	"email" varchar(254),
	"phone" varchar(32),
	"is_main" boolean DEFAULT false NOT NULL,
	"gets_invoices" boolean DEFAULT false NOT NULL,
	"gets_deliveries" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_contacts_reach_check" CHECK ("email" is not null or "phone" is not null or "is_active" = false)
);
--> statement-breakpoint
CREATE TABLE "portal_users" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"contact_id" varchar(24) NOT NULL,
	"role" text DEFAULT 'buyer' NOT NULL,
	"status" text DEFAULT 'invited' NOT NULL,
	"approval_over" numeric(19,4),
	"token_version" integer DEFAULT 0 NOT NULL,
	"invited_at" timestamp with time zone DEFAULT now() NOT NULL,
	"invite_channel" varchar(8),
	"last_sign_in_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_users_role_check" CHECK ("role" in ('buyer', 'approver', 'viewer')),
	CONSTRAINT "portal_users_status_check" CHECK ("status" in ('invited', 'active', 'off')),
	CONSTRAINT "portal_users_approval_check" CHECK ("approval_over" is null or ("approval_over" >= 0 and "role" = 'buyer')),
	CONSTRAINT "portal_users_token_version_check" CHECK ("token_version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "customer_portal_codes" (
	"id" varchar(24) PRIMARY KEY,
	"channel" text NOT NULL,
	"address_hash" varchar(64) NOT NULL,
	"code_hash" varchar(64) NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_portal_codes_channel_check" CHECK ("channel" in ('sms', 'email')),
	CONSTRAINT "customer_portal_codes_attempts_check" CHECK ("attempts" >= 0 and "max_attempts" between 1 and 10)
);
--> statement-breakpoint
CREATE TABLE "code_imports" (
	"id" varchar(24) PRIMARY KEY,
	"pool_id" varchar(24) NOT NULL,
	"file_name" varchar(200),
	"batch_ref" varchar(80),
	"added" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"supplier_id" varchar(24),
	"currency" varchar(3),
	"unit_cost" numeric(21,6),
	"exchange_rate" numeric(21,6),
	"claim_id" varchar(24),
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_imports_counts_check" CHECK ("added" >= 0 and "skipped" >= 0),
	CONSTRAINT "code_imports_cost_check" CHECK (("unit_cost" is null or ("unit_cost" >= 0 and "currency" is not null and "exchange_rate" > 0)) and ("currency" is null or "currency" ~ '^[A-Z]{3}$'))
);
--> statement-breakpoint
CREATE TABLE "code_pools" (
	"id" varchar(24) PRIMARY KEY,
	"name" varchar(120) NOT NULL,
	"low_alert_at" integer DEFAULT 20 NOT NULL,
	"low_alerted_at" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_pools_name_check" CHECK (btrim("name") <> ''),
	CONSTRAINT "code_pools_low_alert_check" CHECK ("low_alert_at" between 0 and 100000)
);
--> statement-breakpoint
CREATE TABLE "codes" (
	"id" varchar(24) PRIMARY KEY,
	"pool_id" varchar(24) NOT NULL,
	"import_id" varchar(24),
	"status" text DEFAULT 'available' NOT NULL,
	"key_id" text NOT NULL,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"tag" text NOT NULL,
	"code_hash" varchar(64) NOT NULL,
	"mask" varchar(24) NOT NULL,
	"expires_on" date,
	"fulfilment_id" varchar(24),
	"sale_id" varchar(24),
	"sale_line_id" varchar(24),
	"customer_id" varchar(24),
	"held_at" timestamp with time zone,
	"sold_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"voided_by" varchar(24),
	"unit_cost" numeric(21,6),
	"defective_at" timestamp with time zone,
	"defect_reason" varchar(300),
	"defect_fulfilment_id" varchar(24),
	"replacement_of" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "codes_status_check" CHECK ("status" in ('available', 'held', 'sold', 'revoked', 'void', 'defective'))
);
--> statement-breakpoint
CREATE TABLE "digital_customer_blocks" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"reason" varchar(300) NOT NULL,
	"blocked_by" varchar(24),
	"blocked_at" timestamp with time zone NOT NULL,
	"lifted_by" varchar(24),
	"lifted_at" timestamp with time zone,
	"lift_note" varchar(300),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "digital_customer_blocks_reason_check" CHECK (btrim("reason") <> '')
);
--> statement-breakpoint
CREATE TABLE "digital_daily_tallies" (
	"id" varchar(24) PRIMARY KEY,
	"customer_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"day" date NOT NULL,
	"units" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "digital_daily_tallies_units_check" CHECK ("units" >= 0)
);
--> statement-breakpoint
CREATE TABLE "digital_items" (
	"id" varchar(24) PRIMARY KEY,
	"product_id" varchar(24) NOT NULL,
	"delivery" text NOT NULL,
	"pool_id" varchar(24),
	"print_on_receipt" boolean DEFAULT true NOT NULL,
	"instructions" varchar(1000),
	"file_key" text,
	"file_name" varchar(200),
	"file_size_bytes" integer,
	"file_content_type" varchar(120),
	"link_hours" integer DEFAULT 168 NOT NULL,
	"max_downloads" integer DEFAULT 5 NOT NULL,
	"credit_amount" numeric(19,4),
	"credit_unit" text,
	"credit_expires_days" integer,
	"channels" jsonb DEFAULT '{"receipt":true,"sms":true,"email":true,"portal":true}' NOT NULL,
	"daily_limit" integer,
	"region" text,
	"region_note" varchar(120),
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" varchar(24),
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "digital_items_delivery_check" CHECK ("delivery" in ('code', 'file', 'provider', 'credit')),
	CONSTRAINT "digital_items_credit_unit_check" CHECK ("credit_unit" is null or "credit_unit" in ('minutes', 'sessions', 'birr')),
	CONSTRAINT "digital_items_link_check" CHECK ("link_hours" between 1 and 720 and "max_downloads" between 1 and 100),
	CONSTRAINT "digital_items_version_check" CHECK ("version" > 0),
	CONSTRAINT "digital_items_daily_limit_check" CHECK ("daily_limit" is null or "daily_limit" between 1 and 1000),
	CONSTRAINT "digital_items_region_check" CHECK ("region" is null or "region" in ('global', 'asia', 'south_asia', 'east_asia', 'middle_east', 'europe', 'uk', 'usa', 'north_america', 'latin_america', 'africa', 'oceania'))
);
--> statement-breakpoint
CREATE TABLE "digital_replacements" (
	"id" varchar(24) PRIMARY KEY,
	"fulfilment_id" varchar(24) NOT NULL,
	"sale_id" varchar(24) NOT NULL,
	"old_code_id" varchar(24) NOT NULL,
	"new_code_id" varchar(24) NOT NULL,
	"reason" varchar(300) NOT NULL,
	"unit_cost" numeric(21,6),
	"location_id" varchar(24),
	"idempotency_key" varchar(80) NOT NULL,
	"posted_at" timestamp with time zone,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "digital_replacements_reason_check" CHECK (btrim("reason") <> '')
);
--> statement-breakpoint
CREATE TABLE "digital_review_rules" (
	"id" varchar(24) PRIMARY KEY,
	"hold_over" numeric(19,4),
	"hold_first_order" boolean DEFAULT false NOT NULL,
	"updated_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "digital_review_rules_hold_over_check" CHECK ("hold_over" is null or "hold_over" >= 0)
);
--> statement-breakpoint
CREATE TABLE "digital_supplier_claim_codes" (
	"id" varchar(24) PRIMARY KEY,
	"claim_id" varchar(24) NOT NULL,
	"code_id" varchar(24) NOT NULL,
	"unit_cost" numeric(21,6),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "digital_supplier_claim_recoveries" (
	"id" varchar(24) PRIMARY KEY,
	"claim_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"codes" integer DEFAULT 0 NOT NULL,
	"import_id" varchar(24),
	"account_id" varchar(24),
	"account_location_id" varchar(24),
	"location_id" varchar(24),
	"method" varchar(60),
	"reference" varchar(120),
	"note" varchar(500),
	"received_at" timestamp with time zone NOT NULL,
	"idempotency_key" varchar(80) NOT NULL,
	"posted_at" timestamp with time zone,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "digital_supplier_claim_recoveries_kind_check" CHECK ("kind" in ('codes', 'money')),
	CONSTRAINT "digital_supplier_claim_recoveries_amount_check" CHECK ("amount" >= 0 and "codes" >= 0),
	CONSTRAINT "digital_supplier_claim_recoveries_shape_check" CHECK (("kind" = 'money' and "amount" > 0 and "account_id" is not null) or ("kind" = 'codes' and "codes" > 0 and "import_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "digital_supplier_claims" (
	"id" varchar(24) PRIMARY KEY,
	"supplier_id" varchar(24) NOT NULL,
	"import_id" varchar(24) NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"codes_claimed" integer NOT NULL,
	"codes_recovered" integer DEFAULT 0 NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"recovered_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"note" varchar(500),
	"reject_reason" varchar(300),
	"closed_at" timestamp with time zone,
	"closed_by" varchar(24),
	"idempotency_key" varchar(80),
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "digital_supplier_claims_status_check" CHECK ("status" in ('open', 'partly_settled', 'settled', 'rejected')),
	CONSTRAINT "digital_supplier_claims_counts_check" CHECK ("codes_claimed" >= 1 and "codes_recovered" >= 0),
	CONSTRAINT "digital_supplier_claims_amounts_check" CHECK ("amount" >= 0 and "recovered_amount" >= 0),
	CONSTRAINT "digital_supplier_claims_version_check" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE TABLE "fulfilment_attempts" (
	"id" varchar(24) PRIMARY KEY,
	"fulfilment_id" varchar(24) NOT NULL,
	"event" text NOT NULL,
	"state" text NOT NULL,
	"try_no" integer DEFAULT 1 NOT NULL,
	"destination" varchar(500),
	"response_code" varchar(40),
	"response_body" text,
	"request_body" text,
	"signature_header" varchar(200),
	"duration_ms" integer,
	"next_try_at" timestamp with time zone,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfilment_attempts_event_check" CHECK ("event" in ('code.sent', 'link.sent', 'credit.added', 'provision.create', 'provision.revoke', 'code.revoke', 'link.revoke', 'credit.revoke')),
	CONSTRAINT "fulfilment_attempts_state_check" CHECK ("state" in ('delivered', 'failed', 'retrying', 'pending', 'stopped', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE "fulfilments" (
	"id" varchar(24) PRIMARY KEY,
	"item_id" varchar(24) NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"product_name" varchar(200) NOT NULL,
	"sale_id" varchar(24) NOT NULL,
	"sale_line_id" varchar(24) NOT NULL,
	"sale_number" varchar(40) NOT NULL,
	"unit_no" integer DEFAULT 1 NOT NULL,
	"customer_id" varchar(24),
	"location_id" varchar(24),
	"delivery" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"next_try_at" timestamp with time zone,
	"last_error" varchar(300),
	"destination" varchar(200),
	"delivered_via" jsonb DEFAULT '[]' NOT NULL,
	"download_token" varchar(40),
	"link_expires_at" timestamp with time zone,
	"max_downloads" integer,
	"downloads_used" integer DEFAULT 0 NOT NULL,
	"credit_amount" numeric(19,4),
	"credit_unit" text,
	"credit_expires_on" date,
	"receipt_line" varchar(300),
	"delivered_at" timestamp with time zone,
	"revoke_state" text DEFAULT 'none' NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoke_tries" integer DEFAULT 0 NOT NULL,
	"hold_reasons" jsonb DEFAULT '[]' NOT NULL,
	"reviewed_by" varchar(24),
	"reviewed_at" timestamp with time zone,
	"review_note" varchar(300),
	"sold_on" date,
	"region_line" varchar(160),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fulfilments_status_check" CHECK ("status" in ('pending', 'retrying', 'delivered', 'stopped', 'skipped', 'held', 'rejected')),
	CONSTRAINT "fulfilments_revoke_check" CHECK ("revoke_state" in ('none', 'pending', 'done', 'failed')),
	CONSTRAINT "fulfilments_delivery_check" CHECK ("delivery" in ('code', 'file', 'provider', 'credit')),
	CONSTRAINT "fulfilments_counts_check" CHECK ("tries" >= 0 and "downloads_used" >= 0 and "unit_no" >= 1)
);
--> statement-breakpoint
CREATE TABLE "provision_endpoints" (
	"id" varchar(24) PRIMARY KEY,
	"item_id" varchar(24) NOT NULL,
	"url" varchar(500) NOT NULL,
	"secret_ref" text NOT NULL,
	"undo_on_refund" boolean DEFAULT false NOT NULL,
	"last_test_at" timestamp with time zone,
	"last_test_ok" boolean,
	"last_test_response" varchar(40),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provision_endpoints_url_check" CHECK ("url" like 'https://%')
);
--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "account_type" text DEFAULT 'person' NOT NULL;--> statement-breakpoint
CREATE INDEX "customers_company_idx" ON "customers" ("name") WHERE "account_type" = 'company';--> statement-breakpoint
CREATE UNIQUE INDEX "customer_moqs_scope_key" ON "customer_moqs" ("product_id",coalesce("trade_type", ''),coalesce("customer_id", '')) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "customer_moqs_customer_idx" ON "customer_moqs" ("customer_id") WHERE "customer_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_network_customer_key" ON "customer_network" ("customer_id");--> statement-breakpoint
CREATE INDEX "customer_network_parent_idx" ON "customer_network" ("parent_id") WHERE "parent_id" is not null;--> statement-breakpoint
CREATE INDEX "customer_network_area_idx" ON "customer_network" ("area_id") WHERE "area_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "moq_flags_sale_product_key" ON "moq_flags" ("sale_id","product_id");--> statement-breakpoint
CREATE INDEX "moq_flags_open_idx" ON "moq_flags" ("created_at" DESC NULLS LAST) WHERE "status" = 'open';--> statement-breakpoint
CREATE INDEX "moq_overrides_open_idx" ON "moq_overrides" ("product_id","document") WHERE "status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_network_terms_promotion_key" ON "promotion_network_terms" ("promotion_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_areas_territory_name_key" ON "sales_areas" ("territory_id",lower("name")) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "sales_areas_territory_idx" ON "sales_areas" ("territory_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_territories_name_key" ON "sales_territories" (lower("name")) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "credit_hold_overrides_customer_idx" ON "credit_hold_overrides" ("customer_id","overridden_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "customer_credit_blocks_active_key" ON "customer_credit_blocks" ("customer_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "customer_credit_blocks_customer_idx" ON "customer_credit_blocks" ("customer_id","blocked_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "wholesale_notes_number_key" ON "wholesale_notes" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "wholesale_notes_request_key" ON "wholesale_notes" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "wholesale_notes_party_idx" ON "wholesale_notes" ("party","party_id","issued_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "wholesale_notes_invoice_idx" ON "wholesale_notes" ("invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_scheme_claims_number_key" ON "supplier_scheme_claims" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_scheme_claims_request_key" ON "supplier_scheme_claims" ("request_key");--> statement-breakpoint
CREATE INDEX "supplier_scheme_claims_supplier_idx" ON "supplier_scheme_claims" ("supplier_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_scheme_entries_accrual_key" ON "supplier_scheme_entries" ("sale_line_id","scheme_id") WHERE "kind" = 'accrual';--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_scheme_entries_reversal_key" ON "supplier_scheme_entries" ("sale_return_line_id","scheme_id") WHERE "kind" = 'reversal' and "sale_return_line_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_scheme_entries_void_key" ON "supplier_scheme_entries" ("sale_line_id","scheme_id") WHERE "kind" = 'reversal' and "sale_return_line_id" is null;--> statement-breakpoint
CREATE INDEX "supplier_scheme_entries_unclaimed_idx" ON "supplier_scheme_entries" ("supplier_id","day") WHERE "claim_id" is null;--> statement-breakpoint
CREATE INDEX "supplier_scheme_entries_scheme_idx" ON "supplier_scheme_entries" ("scheme_id");--> statement-breakpoint
CREATE INDEX "supplier_scheme_entries_claim_idx" ON "supplier_scheme_entries" ("claim_id");--> statement-breakpoint
CREATE INDEX "supplier_scheme_entries_sale_idx" ON "supplier_scheme_entries" ("sale_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_scheme_products_key" ON "supplier_scheme_products" ("scheme_id","product_id");--> statement-breakpoint
CREATE INDEX "supplier_scheme_products_product_idx" ON "supplier_scheme_products" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_scheme_settlements_request_key" ON "supplier_scheme_settlements" ("request_key");--> statement-breakpoint
CREATE INDEX "supplier_scheme_settlements_claim_idx" ON "supplier_scheme_settlements" ("claim_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_schemes_promotion_id_key" ON "supplier_schemes" ("promotion_id");--> statement-breakpoint
CREATE INDEX "supplier_schemes_supplier_idx" ON "supplier_schemes" ("supplier_id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_requisition_lines_position_key" ON "purchase_requisition_lines" ("requisition_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_requisition_orders_conversion_key" ON "purchase_requisition_orders" ("conversion_key","requisition_line_id");--> statement-breakpoint
CREATE INDEX "purchase_requisition_orders_requisition_idx" ON "purchase_requisition_orders" ("requisition_id");--> statement-breakpoint
CREATE INDEX "purchase_requisition_orders_po_idx" ON "purchase_requisition_orders" ("purchase_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_requisitions_number_key" ON "purchase_requisitions" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_requisitions_request_key" ON "purchase_requisitions" ("request_key");--> statement-breakpoint
CREATE INDEX "purchase_requisitions_status_idx" ON "purchase_requisitions" ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_contract_customers_live_key" ON "customer_contract_customers" ("contract_id","customer_id") WHERE "removed_at" is null;--> statement-breakpoint
CREATE INDEX "customer_contract_customers_customer_idx" ON "customer_contract_customers" ("customer_id") WHERE "removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_contract_lines_position_key" ON "customer_contract_lines" ("contract_id","position");--> statement-breakpoint
CREATE INDEX "customer_contract_lines_product_idx" ON "customer_contract_lines" ("product_id");--> statement-breakpoint
CREATE INDEX "customer_contracts_status_idx" ON "customer_contracts" ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "b2b_carts_user_key" ON "b2b_carts" ("portal_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "b2b_requests_number_key" ON "b2b_requests" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "b2b_requests_seq_key" ON "b2b_requests" ("seq");--> statement-breakpoint
CREATE UNIQUE INDEX "b2b_requests_request_key_key" ON "b2b_requests" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "b2b_requests_customer_idx" ON "b2b_requests" ("customer_id","status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "b2b_requests_status_idx" ON "b2b_requests" ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_company_profiles_customer_key" ON "customer_company_profiles" ("customer_id");--> statement-breakpoint
CREATE INDEX "customer_contacts_customer_idx" ON "customer_contacts" ("customer_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_contacts_customer_email_key" ON "customer_contacts" ("customer_id","email") WHERE "email" is not null and "is_active";--> statement-breakpoint
CREATE INDEX "customer_contacts_email_idx" ON "customer_contacts" ("email") WHERE "email" is not null;--> statement-breakpoint
CREATE INDEX "customer_contacts_phone_idx" ON "customer_contacts" ("phone") WHERE "phone" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_contacts_main_key" ON "customer_contacts" ("customer_id") WHERE "is_main" and "is_active";--> statement-breakpoint
CREATE UNIQUE INDEX "portal_users_contact_key" ON "portal_users" ("contact_id");--> statement-breakpoint
CREATE INDEX "portal_users_customer_idx" ON "portal_users" ("customer_id","role");--> statement-breakpoint
CREATE INDEX "customer_portal_codes_address_created_idx" ON "customer_portal_codes" ("address_hash","created_at" DESC);--> statement-breakpoint
CREATE INDEX "customer_portal_codes_expires_at_idx" ON "customer_portal_codes" ("expires_at");--> statement-breakpoint
CREATE INDEX "code_imports_pool_idx" ON "code_imports" ("pool_id","created_at");--> statement-breakpoint
CREATE INDEX "code_imports_supplier_idx" ON "code_imports" ("supplier_id","created_at") WHERE "supplier_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "code_pools_name_key" ON "code_pools" (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "codes_hash_key" ON "codes" ("code_hash");--> statement-breakpoint
CREATE INDEX "codes_import_idx" ON "codes" ("import_id","status") WHERE "import_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "codes_fulfilment_key" ON "codes" ("fulfilment_id") WHERE "fulfilment_id" is not null;--> statement-breakpoint
CREATE INDEX "codes_take_idx" ON "codes" ("pool_id","status","expires_on","id");--> statement-breakpoint
CREATE INDEX "codes_sale_idx" ON "codes" ("sale_id") WHERE "sale_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "digital_customer_blocks_live_key" ON "digital_customer_blocks" ("customer_id") WHERE "lifted_at" is null;--> statement-breakpoint
CREATE INDEX "digital_customer_blocks_customer_idx" ON "digital_customer_blocks" ("customer_id","blocked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "digital_daily_tallies_key" ON "digital_daily_tallies" ("customer_id","product_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "digital_items_product_key" ON "digital_items" ("product_id");--> statement-breakpoint
CREATE INDEX "digital_items_pool_idx" ON "digital_items" ("pool_id") WHERE "pool_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "digital_replacements_key" ON "digital_replacements" ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "digital_replacements_old_code_key" ON "digital_replacements" ("old_code_id");--> statement-breakpoint
CREATE INDEX "digital_replacements_fulfilment_idx" ON "digital_replacements" ("fulfilment_id","created_at");--> statement-breakpoint
CREATE INDEX "digital_replacements_unposted_idx" ON "digital_replacements" ("id") WHERE "posted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "digital_review_rules_one_row_key" ON "digital_review_rules" ((true));--> statement-breakpoint
CREATE UNIQUE INDEX "digital_supplier_claim_codes_code_key" ON "digital_supplier_claim_codes" ("code_id");--> statement-breakpoint
CREATE INDEX "digital_supplier_claim_codes_claim_idx" ON "digital_supplier_claim_codes" ("claim_id");--> statement-breakpoint
CREATE UNIQUE INDEX "digital_supplier_claim_recoveries_key" ON "digital_supplier_claim_recoveries" ("claim_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "digital_supplier_claim_recoveries_claim_idx" ON "digital_supplier_claim_recoveries" ("claim_id","created_at");--> statement-breakpoint
CREATE INDEX "digital_supplier_claim_recoveries_unposted_idx" ON "digital_supplier_claim_recoveries" ("id") WHERE "posted_at" is null and "kind" = 'money';--> statement-breakpoint
CREATE UNIQUE INDEX "digital_supplier_claims_key" ON "digital_supplier_claims" ("idempotency_key") WHERE "idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "digital_supplier_claims_supplier_idx" ON "digital_supplier_claims" ("supplier_id","created_at");--> statement-breakpoint
CREATE INDEX "digital_supplier_claims_status_idx" ON "digital_supplier_claims" ("status","created_at");--> statement-breakpoint
CREATE INDEX "fulfilment_attempts_fulfilment_idx" ON "fulfilment_attempts" ("fulfilment_id","at");--> statement-breakpoint
CREATE INDEX "fulfilment_attempts_log_idx" ON "fulfilment_attempts" ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfilments_unit_key" ON "fulfilments" ("sale_line_id","unit_no");--> statement-breakpoint
CREATE UNIQUE INDEX "fulfilments_token_key" ON "fulfilments" ("download_token") WHERE "download_token" is not null;--> statement-breakpoint
CREATE INDEX "fulfilments_sale_idx" ON "fulfilments" ("sale_id");--> statement-breakpoint
CREATE INDEX "fulfilments_log_idx" ON "fulfilments" ("created_at");--> statement-breakpoint
CREATE INDEX "fulfilments_due_idx" ON "fulfilments" ("next_try_at") WHERE "status" in ('pending', 'retrying');--> statement-breakpoint
CREATE INDEX "fulfilments_held_idx" ON "fulfilments" ("created_at") WHERE "status" = 'held';--> statement-breakpoint
CREATE INDEX "fulfilments_daily_idx" ON "fulfilments" ("customer_id","product_id","sold_on") WHERE "customer_id" is not null and "sold_on" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "provision_endpoints_item_key" ON "provision_endpoints" ("item_id");--> statement-breakpoint
ALTER TABLE "customer_moqs" ADD CONSTRAINT "customer_moqs_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "customer_moqs" ADD CONSTRAINT "customer_moqs_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_network" ADD CONSTRAINT "customer_network_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_network" ADD CONSTRAINT "customer_network_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_network" ADD CONSTRAINT "customer_network_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "sales_areas"("id");--> statement-breakpoint
ALTER TABLE "customer_network" ADD CONSTRAINT "customer_network_rep_id_fkey" FOREIGN KEY ("rep_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "moq_flags" ADD CONSTRAINT "moq_flags_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "moq_flags" ADD CONSTRAINT "moq_flags_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "moq_overrides" ADD CONSTRAINT "moq_overrides_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "moq_overrides" ADD CONSTRAINT "moq_overrides_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "promotion_network_terms" ADD CONSTRAINT "promotion_network_terms_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id");--> statement-breakpoint
ALTER TABLE "sales_areas" ADD CONSTRAINT "sales_areas_territory_id_fkey" FOREIGN KEY ("territory_id") REFERENCES "sales_territories"("id");--> statement-breakpoint
ALTER TABLE "sales_areas" ADD CONSTRAINT "sales_areas_rep_id_fkey" FOREIGN KEY ("rep_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "sales_territories" ADD CONSTRAINT "sales_territories_rep_id_fkey" FOREIGN KEY ("rep_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "credit_hold_overrides" ADD CONSTRAINT "credit_hold_overrides_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_credit_blocks" ADD CONSTRAINT "customer_credit_blocks_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "supplier_scheme_claims" ADD CONSTRAINT "supplier_scheme_claims_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "supplier_scheme_entries" ADD CONSTRAINT "supplier_scheme_entries_scheme_id_fkey" FOREIGN KEY ("scheme_id") REFERENCES "supplier_schemes"("id");--> statement-breakpoint
ALTER TABLE "supplier_scheme_entries" ADD CONSTRAINT "supplier_scheme_entries_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "supplier_scheme_entries" ADD CONSTRAINT "supplier_scheme_entries_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "supplier_scheme_claims"("id");--> statement-breakpoint
ALTER TABLE "supplier_scheme_products" ADD CONSTRAINT "supplier_scheme_products_scheme_id_fkey" FOREIGN KEY ("scheme_id") REFERENCES "supplier_schemes"("id");--> statement-breakpoint
ALTER TABLE "supplier_scheme_products" ADD CONSTRAINT "supplier_scheme_products_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "supplier_scheme_settlements" ADD CONSTRAINT "supplier_scheme_settlements_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "supplier_scheme_claims"("id");--> statement-breakpoint
ALTER TABLE "supplier_schemes" ADD CONSTRAINT "supplier_schemes_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "supplier_schemes" ADD CONSTRAINT "supplier_schemes_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id");--> statement-breakpoint
ALTER TABLE "purchase_requisition_lines" ADD CONSTRAINT "purchase_requisition_lines_requisition_id_fkey" FOREIGN KEY ("requisition_id") REFERENCES "purchase_requisitions"("id");--> statement-breakpoint
ALTER TABLE "purchase_requisition_lines" ADD CONSTRAINT "purchase_requisition_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "purchase_requisition_orders" ADD CONSTRAINT "purchase_requisition_orders_line_id_fkey" FOREIGN KEY ("requisition_line_id") REFERENCES "purchase_requisition_lines"("id");--> statement-breakpoint
ALTER TABLE "purchase_requisition_orders" ADD CONSTRAINT "purchase_requisition_orders_po_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id");--> statement-breakpoint
ALTER TABLE "purchase_requisitions" ADD CONSTRAINT "purchase_requisitions_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "customer_contract_customers" ADD CONSTRAINT "customer_contract_customers_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "customer_contracts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customer_contract_customers" ADD CONSTRAINT "customer_contract_customers_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customer_contract_customers" ADD CONSTRAINT "customer_contract_customers_assigned_by_fkey" FOREIGN KEY ("assigned_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_contract_customers" ADD CONSTRAINT "customer_contract_customers_removed_by_fkey" FOREIGN KEY ("removed_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_contract_lines" ADD CONSTRAINT "customer_contract_lines_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "customer_contracts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customer_contract_lines" ADD CONSTRAINT "customer_contract_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customer_contract_lines" ADD CONSTRAINT "customer_contract_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customer_contracts" ADD CONSTRAINT "customer_contracts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "customer_contracts" ADD CONSTRAINT "customer_contracts_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "b2b_carts" ADD CONSTRAINT "b2b_carts_portal_user_id_fkey" FOREIGN KEY ("portal_user_id") REFERENCES "portal_users"("id");--> statement-breakpoint
ALTER TABLE "b2b_carts" ADD CONSTRAINT "b2b_carts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "b2b_requests" ADD CONSTRAINT "b2b_requests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "b2b_requests" ADD CONSTRAINT "b2b_requests_portal_user_id_fkey" FOREIGN KEY ("portal_user_id") REFERENCES "portal_users"("id");--> statement-breakpoint
ALTER TABLE "customer_company_profiles" ADD CONSTRAINT "customer_company_profiles_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "customer_contacts" ADD CONSTRAINT "customer_contacts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "portal_users" ADD CONSTRAINT "portal_users_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "portal_users" ADD CONSTRAINT "portal_users_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "customer_contacts"("id");--> statement-breakpoint
ALTER TABLE "code_imports" ADD CONSTRAINT "code_imports_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "code_imports" ADD CONSTRAINT "code_imports_pool_id_fkey" FOREIGN KEY ("pool_id") REFERENCES "code_pools"("id");--> statement-breakpoint
ALTER TABLE "code_imports" ADD CONSTRAINT "code_imports_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "code_pools" ADD CONSTRAINT "code_pools_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "codes" ADD CONSTRAINT "codes_pool_id_fkey" FOREIGN KEY ("pool_id") REFERENCES "code_pools"("id");--> statement-breakpoint
ALTER TABLE "codes" ADD CONSTRAINT "codes_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "code_imports"("id");--> statement-breakpoint
ALTER TABLE "codes" ADD CONSTRAINT "codes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "digital_customer_blocks" ADD CONSTRAINT "digital_customer_blocks_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "digital_customer_blocks" ADD CONSTRAINT "digital_customer_blocks_blocked_by_fkey" FOREIGN KEY ("blocked_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "digital_customer_blocks" ADD CONSTRAINT "digital_customer_blocks_lifted_by_fkey" FOREIGN KEY ("lifted_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "digital_daily_tallies" ADD CONSTRAINT "digital_daily_tallies_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "digital_daily_tallies" ADD CONSTRAINT "digital_daily_tallies_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "digital_items" ADD CONSTRAINT "digital_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "digital_items" ADD CONSTRAINT "digital_items_pool_id_fkey" FOREIGN KEY ("pool_id") REFERENCES "code_pools"("id");--> statement-breakpoint
ALTER TABLE "digital_items" ADD CONSTRAINT "digital_items_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "digital_replacements" ADD CONSTRAINT "digital_replacements_fulfilment_id_fkey" FOREIGN KEY ("fulfilment_id") REFERENCES "fulfilments"("id");--> statement-breakpoint
ALTER TABLE "digital_replacements" ADD CONSTRAINT "digital_replacements_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "digital_replacements" ADD CONSTRAINT "digital_replacements_old_code_id_fkey" FOREIGN KEY ("old_code_id") REFERENCES "codes"("id");--> statement-breakpoint
ALTER TABLE "digital_replacements" ADD CONSTRAINT "digital_replacements_new_code_id_fkey" FOREIGN KEY ("new_code_id") REFERENCES "codes"("id");--> statement-breakpoint
ALTER TABLE "digital_replacements" ADD CONSTRAINT "digital_replacements_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "digital_review_rules" ADD CONSTRAINT "digital_review_rules_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "digital_supplier_claim_codes" ADD CONSTRAINT "digital_supplier_claim_codes_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "digital_supplier_claims"("id");--> statement-breakpoint
ALTER TABLE "digital_supplier_claim_codes" ADD CONSTRAINT "digital_supplier_claim_codes_code_id_fkey" FOREIGN KEY ("code_id") REFERENCES "codes"("id");--> statement-breakpoint
ALTER TABLE "digital_supplier_claim_recoveries" ADD CONSTRAINT "digital_supplier_claim_recoveries_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "digital_supplier_claims"("id");--> statement-breakpoint
ALTER TABLE "digital_supplier_claim_recoveries" ADD CONSTRAINT "digital_supplier_claim_recoveries_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "code_imports"("id");--> statement-breakpoint
ALTER TABLE "digital_supplier_claim_recoveries" ADD CONSTRAINT "digital_supplier_claim_recoveries_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "digital_supplier_claims" ADD CONSTRAINT "digital_supplier_claims_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id");--> statement-breakpoint
ALTER TABLE "digital_supplier_claims" ADD CONSTRAINT "digital_supplier_claims_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "code_imports"("id");--> statement-breakpoint
ALTER TABLE "digital_supplier_claims" ADD CONSTRAINT "digital_supplier_claims_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "digital_supplier_claims" ADD CONSTRAINT "digital_supplier_claims_closed_by_fkey" FOREIGN KEY ("closed_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "fulfilment_attempts" ADD CONSTRAINT "fulfilment_attempts_fulfilment_id_fkey" FOREIGN KEY ("fulfilment_id") REFERENCES "fulfilments"("id");--> statement-breakpoint
ALTER TABLE "fulfilments" ADD CONSTRAINT "fulfilments_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "digital_items"("id");--> statement-breakpoint
ALTER TABLE "fulfilments" ADD CONSTRAINT "fulfilments_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "fulfilments" ADD CONSTRAINT "fulfilments_sale_line_id_fkey" FOREIGN KEY ("sale_line_id") REFERENCES "sale_lines"("id");--> statement-breakpoint
ALTER TABLE "fulfilments" ADD CONSTRAINT "fulfilments_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "fulfilments" ADD CONSTRAINT "fulfilments_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "provision_endpoints" ADD CONSTRAINT "provision_endpoints_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "digital_items"("id");--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_account_type_check" CHECK ("account_type" in ('person', 'company'));--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'quotation', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'hrApproval', 'attendanceWaiver', 'variablePayType', 'variablePayEntry', 'bonusTemplate', 'taxYear', 'taxDeclaration', 'providentFund', 'gratuity', 'payChange', 'letterTemplate', 'employeeLetter', 'appraisalForm', 'appraisalCycle', 'appraisal', 'training', 'employeeTraining', 'jobOpening', 'candidate', 'openShift', 'availability', 'expenseClaim', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon', 'promotion', 'customerTask', 'customerFeedback', 'reportSchedule', 'stockSerial', 'restaurantFloor', 'kitchenStation', 'modifierGroup', 'menuWindow', 'restaurantTab', 'kitchenTicket', 'restaurantBooking', 'restaurantWaitlist', 'restaurantChannels', 'restaurantDelivery', 'appointment', 'priceList', 'salesOrder', 'salesDelivery', 'supplierItem', 'serviceJob', 'serviceJobSettings', 'warrantyClaim', 'installmentPlan', 'installmentApplication', 'installmentContract', 'installmentPayment', 'customerContract', 'digitalItem', 'codePool', 'codeImport', 'fulfilment', 'membershipPlan', 'membershipHolding', 'laundryGarment', 'laundryBatch', 'laundryPackage', 'laundryComplaint', 'laundryRoute', 'laundrySettings', 'laundryMachine', 'laundryRider', 'laundryErrand', 'laundryRiderCash', 'laundryRunOrder', 'gymGate'));--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT "products_kind_check", ADD CONSTRAINT "products_kind_check" CHECK ("kind" in ('stock', 'service', 'gift_card', 'combo', 'digital'));--> statement-breakpoint
ALTER TABLE "sale_lines" DROP CONSTRAINT "sale_lines_kind_check", ADD CONSTRAINT "sale_lines_kind_check" CHECK ("kind" in ('stock', 'service', 'gift_card', 'combo', 'digital'));--> statement-breakpoint
ALTER TABLE "sale_return_lines" DROP CONSTRAINT "sale_return_lines_kind_check", ADD CONSTRAINT "sale_return_lines_kind_check" CHECK ("kind" in ('stock', 'service', 'gift_card', 'combo', 'digital'));--> statement-breakpoint
ALTER TABLE "journal_lines" DROP CONSTRAINT "journal_lines_system_key_check", ADD CONSTRAINT "journal_lines_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'installment_receivable', 'supplier_scheme_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'installment_deposits', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'income_tax_payable', 'provident_fund_payable', 'gratuity_provision', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'installment_fee_income', 'other_income', 'supplier_scheme_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense', 'member_deposit_liability', 'member_deposits_kept', 'repairs_maintenance'));--> statement-breakpoint
ALTER TABLE "journals" DROP CONSTRAINT "journals_source_kind_check", ADD CONSTRAINT "journals_source_kind_check" CHECK ("source_kind" in ('sale', 'sale_return', 'register_session', 'loyalty', 'gift_card', 'store_credit', 'goods_receipt', 'supplier_bill', 'supplier_payment', 'purchase_return', 'stock_adjustment', 'stock_count', 'opening_stock', 'transfer', 'customer_receipt', 'expense', 'fund_transfer', 'opening_balance', 'opening_due', 'fixed_asset', 'customer_write_off', 'owner_money', 'loan', 'tax_settlement', 'pay_run', 'pay_run_payment', 'payroll_liability_payment', 'employee_advance', 'installment_payment', 'installment_charge', 'manual', 'core_deposit', 'digital_replacement', 'digital_claim_recovery', 'wholesale_note', 'supplier_scheme', 'gym_money', 'asset_maintenance', 'laundry_rider_cash'));--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_system_key_check", ADD CONSTRAINT "ledger_accounts_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'installment_receivable', 'supplier_scheme_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'employee_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'installment_deposits', 'loans_payable', 'salaries_payable', 'payroll_liabilities', 'income_tax_payable', 'provident_fund_payable', 'gratuity_provision', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'installment_fee_income', 'other_income', 'supplier_scheme_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense', 'member_deposit_liability', 'member_deposits_kept', 'repairs_maintenance'));--> statement-breakpoint
ALTER TABLE "quotation_lines" DROP CONSTRAINT "quotation_lines_kind_check", ADD CONSTRAINT "quotation_lines_kind_check" CHECK ("kind" in ('stock', 'service', 'combo', 'digital'));