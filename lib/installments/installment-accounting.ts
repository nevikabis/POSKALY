import { registerAccountingEvent } from "@/lib/accounting/post-events";
import { installmentChargePlan, installmentPaymentPlan } from "./installment-postings";

/**
 * BT port wave 4: posmic's wiring lines in accounting/post-events.ts (W3-J): an installment payment and an installment
 * charge post through Posify's accounting events. Imported for its side effect by lib/sales/tender-modules.ts and
 * installment-support.ts, so the planners are known wherever a contract's money is written.
 */
registerAccountingEvent("installment_payment", (id, ctx) => installmentPaymentPlan(id, ctx));
registerAccountingEvent("installment_charge", (id, ctx) => installmentChargePlan(id, ctx));
