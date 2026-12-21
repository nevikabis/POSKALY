CREATE TABLE "quotation_lines" (
	"id" varchar(24) PRIMARY KEY,
	"quotation_id" varchar(24) NOT NULL,
	"position" integer NOT NULL,
	"product_id" varchar(24) NOT NULL,
	"variant_id" varchar(24),
	"kind" text DEFAULT 'stock' NOT NULL,
	"name" varchar(500) NOT NULL,
	"sku" varchar(200),
	"unit_symbol" text NOT NULL,
	"unit_decimals" smallint NOT NULL,
	"qty" numeric(20,6) NOT NULL,
	"unit_price" numeric(21,6) NOT NULL,
	"price_source" text DEFAULT 'catalogue' NOT NULL,
	"line_discount" jsonb,
	"tax_group" jsonb,
	"tax_amount" numeric(19,4) DEFAULT '0' NOT NULL,
	"amount" numeric(19,4) NOT NULL,
	"combo" jsonb,
	"note" varchar(1000),
	CONSTRAINT "quotation_lines_kind_check" CHECK ("kind" in ('stock', 'service', 'combo')),
	CONSTRAINT "quotation_lines_price_source_check" CHECK ("price_source" in ('catalogue', 'group', 'typed')),
	CONSTRAINT "quotation_lines_unit_decimals_check" CHECK ("unit_decimals" between 0 and 6),
	CONSTRAINT "quotation_lines_qty_check" CHECK ("qty" > 0),
	CONSTRAINT "quotation_lines_combo_check" CHECK (("kind" = 'combo') = ("combo" is not null)),
	CONSTRAINT "quotation_lines_amounts_check" CHECK ("unit_price" >= 0 and "tax_amount" >= 0 and "amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "quotations" (
	"id" varchar(24) PRIMARY KEY,
	"number" varchar(40) NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"location_id" varchar(24) NOT NULL,
	"customer_id" varchar(24),
	"customer_name" varchar(200) NOT NULL,
	"customer_phone" varchar(40),
	"customer_email" varchar(320),
	"customer_address" varchar(1000),
	"customer_tax_id" varchar(50),
	"salesperson_id" varchar(24),
	"created_by" varchar(24) NOT NULL,
	"approved_by" varchar(24),
	"issued_on" date NOT NULL,
	"valid_until" date NOT NULL,
	"currency" varchar(3) NOT NULL,
	"prices_include_tax" boolean DEFAULT false NOT NULL,
	"subtotal" numeric(19,4) DEFAULT '0' NOT NULL,
	"discount_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"tax_total" numeric(19,4) DEFAULT '0' NOT NULL,
	"rounding" numeric(19,4) DEFAULT '0' NOT NULL,
	"total" numeric(19,4) DEFAULT '0' NOT NULL,
	"discount" jsonb,
	"tax_exemption" jsonb,
	"note" varchar(2000),
	"internal_note" varchar(2000),
	"terms" varchar(4000),
	"events" jsonb DEFAULT '[]' NOT NULL,
	"sent_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"declined_at" timestamp with time zone,
	"converted_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"converted_sale_id" varchar(24),
	"request_key" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotations_status_check" CHECK ("status" in ('draft', 'sent', 'accepted', 'declined', 'converted', 'cancelled')),
	CONSTRAINT "quotations_revision_check" CHECK ("revision" >= 1),
	CONSTRAINT "quotations_amounts_check" CHECK ("subtotal" >= 0 and "discount_total" >= 0 and "tax_total" >= 0 and "total" >= 0),
	CONSTRAINT "quotations_converted_check" CHECK (("status" = 'converted') = ("converted_sale_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "quotations" jsonb DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "quotation_id" varchar(24);--> statement-breakpoint
CREATE UNIQUE INDEX "quotation_lines_quotation_position_key" ON "quotation_lines" ("quotation_id","position");--> statement-breakpoint
CREATE INDEX "quotation_lines_product_idx" ON "quotation_lines" ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quotations_number_key" ON "quotations" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "quotations_converted_sale_id_key" ON "quotations" ("converted_sale_id") WHERE "converted_sale_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "quotations_request_key_key" ON "quotations" ("request_key") WHERE "request_key" is not null;--> statement-breakpoint
CREATE INDEX "quotations_status_issued_on_idx" ON "quotations" ("status","issued_on" DESC);--> statement-breakpoint
CREATE INDEX "quotations_location_issued_on_idx" ON "quotations" ("location_id","issued_on" DESC);--> statement-breakpoint
CREATE INDEX "quotations_customer_idx" ON "quotations" ("customer_id") WHERE "customer_id" is not null;--> statement-breakpoint
CREATE INDEX "quotations_valid_until_idx" ON "quotations" ("valid_until");--> statement-breakpoint
CREATE INDEX "sales_quotation_idx" ON "sales" ("quotation_id") WHERE "quotation_id" is not null;--> statement-breakpoint
ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_quotation_id_quotations_id_fkey" FOREIGN KEY ("quotation_id") REFERENCES "quotations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id");--> statement-breakpoint
ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id");--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id");--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_salesperson_id_fkey" FOREIGN KEY ("salesperson_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_converted_sale_id_fkey" FOREIGN KEY ("converted_sale_id") REFERENCES "sales"("id");--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_quotation_id_fkey" FOREIGN KEY ("quotation_id") REFERENCES "quotations"("id");--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_resource_check", ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'quotation', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'hrApproval', 'attendanceWaiver', 'variablePayType', 'variablePayEntry', 'bonusTemplate', 'taxYear', 'taxDeclaration', 'providentFund', 'gratuity', 'payChange', 'letterTemplate', 'employeeLetter', 'appraisalForm', 'appraisalCycle', 'appraisal', 'training', 'employeeTraining', 'jobOpening', 'candidate', 'openShift', 'availability', 'expenseClaim', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon'));--> statement-breakpoint
ALTER TABLE "invoice_templates" DROP CONSTRAINT "invoice_templates_category_check", ADD CONSTRAINT "invoice_templates_category_check" CHECK ("category" in ('receipt', 'invoice', 'quotation'));