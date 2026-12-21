CREATE TABLE "rst_kitchen_screens" (
	"id" varchar(24) PRIMARY KEY,
	"location_id" varchar(24) NOT NULL,
	"name" varchar(60) NOT NULL,
	"token_hash" varchar(64),
	"pairing_code_hash" varchar(64),
	"pairing_expires_at" timestamp with time zone,
	"paired_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rst_kitchen_screens_paired_check" CHECK (("token_hash" is null) or ("paired_at" is not null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "rst_kitchen_screens_token_hash_key" ON "rst_kitchen_screens" ("token_hash") WHERE "token_hash" is not null;--> statement-breakpoint
CREATE INDEX "rst_kitchen_screens_pairing_code_hash_idx" ON "rst_kitchen_screens" ("pairing_code_hash") WHERE "pairing_code_hash" is not null;--> statement-breakpoint
CREATE INDEX "rst_kitchen_screens_location_idx" ON "rst_kitchen_screens" ("location_id","name");--> statement-breakpoint
ALTER TABLE "rst_kitchen_screens" ADD CONSTRAINT "rst_kitchen_screens_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id");--> statement-breakpoint
ALTER TABLE "rst_kitchen_screens" ADD CONSTRAINT "rst_kitchen_screens_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT IF EXISTS "audit_logs_resource_check";--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_resource_check" CHECK ("resource" in ('user', 'role', 'settings', 'session', 'location', 'register', 'unit', 'media', 'notification', 'product', 'category', 'sale', 'purchase', 'customer', 'supplier', 'inventory', 'transfer', 'payment', 'refund', 'expense', 'journal', 'account', 'fiscalPeriod', 'report', 'brand', 'taxRate', 'taxGroup', 'customerGroup', 'storeCredit', 'saleReturn', 'registerSession', 'loyalty', 'giftCard', 'customerReceipt', 'fundTransfer', 'openingBalance', 'openingDue', 'invoiceTemplate', 'fixedAsset', 'ownerMoney', 'loan', 'taxSettlement', 'quotation', 'employee', 'hrDepartment', 'employeeDocument', 'employeeNote', 'timeEntry', 'timesheet', 'hrShift', 'shiftTemplate', 'shiftSwap', 'leaveType', 'leaveRequest', 'leaveBalance', 'holiday', 'employeePay', 'payTemplate', 'commissionRule', 'payRun', 'payRunPayment', 'payrollLiabilityPayment', 'employeeAdvance', 'hrApproval', 'attendanceWaiver', 'variablePayType', 'variablePayEntry', 'bonusTemplate', 'taxYear', 'taxDeclaration', 'providentFund', 'gratuity', 'payChange', 'letterTemplate', 'employeeLetter', 'appraisalForm', 'appraisalCycle', 'appraisal', 'training', 'employeeTraining', 'jobOpening', 'candidate', 'openShift', 'availability', 'expenseClaim', 'campaign', 'messageTemplate', 'segment', 'automation', 'coupon', 'promotion', 'customerTask', 'customerFeedback', 'reportSchedule', 'stockSerial', 'restaurantTab', 'restaurantFloor', 'kitchenStation', 'modifierGroup', 'kitchenTicket')) NOT VALID;--> statement-breakpoint
ALTER TABLE "audit_logs" VALIDATE CONSTRAINT "audit_logs_resource_check";