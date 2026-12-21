CREATE TABLE "tax_group_branch_overrides" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"from_group_id" varchar(24) NOT NULL,
	"to_group_id" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tax_settlements" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"day" date NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"output_tax" numeric(19,4) NOT NULL,
	"input_tax" numeric(19,4) NOT NULL,
	"withholding_tax" numeric(19,4) DEFAULT '0' NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"by_branch" jsonb DEFAULT '[]' NOT NULL,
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
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_settlements_period_check" CHECK ("period_from" <= "period_to"),
	CONSTRAINT "tax_settlements_status_check" CHECK ("status" in ('posted', 'reversed'))
);
--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "tax_registration_number" text;--> statement-breakpoint
ALTER TABLE "tax_groups" ADD COLUMN "treatment" text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE "tax_rates" ADD COLUMN "kind" text DEFAULT 'percent' NOT NULL;--> statement-breakpoint
ALTER TABLE "tax_rates" ADD COLUMN "amount" numeric(19,4);--> statement-breakpoint
ALTER TABLE "tax_rates" ADD COLUMN "scheduled_amount" numeric(19,4);--> statement-breakpoint
ALTER TABLE "tax_rates" ADD COLUMN "scheduled_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "tax_exempt_reference" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "tax_exempt_until" date;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "reverse_charge" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "withholding_rate_id" varchar(24);--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD COLUMN "reverse_charge_tax" numeric(19,4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD COLUMN "reverse_charge" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD COLUMN "withheld_amount" numeric(19,4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD COLUMN "withholding_rate_id" varchar(24);--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD COLUMN "withholding_name" varchar(80);--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD COLUMN "withholding_rate" numeric(9,4);--> statement-breakpoint
ALTER TABLE "sale_line_taxes" ADD COLUMN "fixed_amount" numeric(19,4);--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "tax_treatment" text;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "customer_tax_id" varchar(50);--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "tax_amount" numeric(19,4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "tax" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "tax_group_branch_overrides_location_from_key" ON "tax_group_branch_overrides" ("location_id","from_group_id");--> statement-breakpoint
CREATE INDEX "tax_group_branch_overrides_to_group_id_idx" ON "tax_group_branch_overrides" ("to_group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_settlements_number_key" ON "tax_settlements" ("number");--> statement-breakpoint
CREATE INDEX "tax_settlements_day_id_idx" ON "tax_settlements" ("day" DESC,"id" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "tax_settlements_request_key_key" ON "tax_settlements" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
ALTER TABLE "tax_group_branch_overrides" ADD CONSTRAINT "tax_group_branch_overrides_location_id_locations_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "tax_group_branch_overrides" ADD CONSTRAINT "tax_group_branch_overrides_from_group_id_tax_groups_id_fkey" FOREIGN KEY ("from_group_id") REFERENCES "tax_groups"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "tax_group_branch_overrides" ADD CONSTRAINT "tax_group_branch_overrides_to_group_id_tax_groups_id_fkey" FOREIGN KEY ("to_group_id") REFERENCES "tax_groups"("id");--> statement-breakpoint
ALTER TABLE "tax_settlements" ADD CONSTRAINT "tax_settlements_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "tax_settlements" ADD CONSTRAINT "tax_settlements_account_location_id_fkey" FOREIGN KEY ("account_location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "tax_settlements" ADD CONSTRAINT "tax_settlements_reversed_by_user_id_fkey" FOREIGN KEY ("reversed_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "tax_settlements" ADD CONSTRAINT "tax_settlements_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "tax_groups" ADD CONSTRAINT "tax_groups_treatment_check" CHECK ("treatment" in ('standard', 'zero_rated', 'exempt', 'out_of_scope'));--> statement-breakpoint
ALTER TABLE "tax_rates" ADD CONSTRAINT "tax_rates_kind_check" CHECK ("kind" in ('percent', 'fixed', 'withholding'));--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_withheld_check" CHECK ("withheld_amount" >= 0 and "withheld_amount" <= "amount");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_tax_amount_check" CHECK ("tax_amount" >= 0 and "tax_amount" < "amount");--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement'));--> statement-breakpoint
ALTER TABLE "journal_lines" DROP CONSTRAINT "journal_lines_system_key_check", ADD CONSTRAINT "journal_lines_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'loans_payable', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'other_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense'));--> statement-breakpoint
ALTER TABLE "journals" DROP CONSTRAINT "journals_source_kind_check", ADD CONSTRAINT "journals_source_kind_check" CHECK ("source_kind" in ('sale', 'sale_return', 'register_session', 'loyalty', 'gift_card', 'store_credit', 'goods_receipt', 'supplier_bill', 'supplier_payment', 'purchase_return', 'stock_adjustment', 'stock_count', 'opening_stock', 'transfer', 'customer_receipt', 'expense', 'fund_transfer', 'opening_balance', 'opening_due', 'fixed_asset', 'customer_write_off', 'owner_money', 'loan', 'tax_settlement', 'manual'));--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_system_key_check", ADD CONSTRAINT "ledger_accounts_system_key_check" CHECK ("system_key" is null or "system_key" in ('cash_on_hand', 'cash_in_transit', 'bank', 'accounts_receivable', 'inventory', 'input_tax_receivable', 'supplier_advances', 'inter_branch', 'fixed_assets', 'accumulated_depreciation', 'accounts_payable', 'goods_received_not_billed', 'output_tax_payable', 'withholding_tax_payable', 'store_credit_payable', 'gift_card_liability', 'loyalty_liability', 'customer_advances', 'loans_payable', 'owner_equity', 'opening_balance_equity', 'retained_earnings', 'owner_drawings', 'sales_revenue', 'sales_returns', 'discounts_given', 'other_income', 'gift_card_breakage', 'asset_disposal', 'cost_of_goods', 'inventory_adjustment', 'purchase_price_variance', 'operating_expense', 'loyalty_expense', 'goodwill_expense', 'gift_card_giveaway', 'bank_charges', 'depreciation_expense', 'bad_debts', 'register_over_short', 'rounding_difference', 'interest_expense'));