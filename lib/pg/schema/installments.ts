import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { table, at, idPk, idRef, money, rate, timestamps } from "../columns";
import { ledgerAccounts } from "./accounting";
import { locations } from "./catalog";
import { users as staff } from "./identity";
import { customers } from "./parties";
import { sales } from "./sales";

/**
 * CG3 W3-T1 (G7.1–G7.8, G17.2; Q1 = A, Q2 = A; D-523): selling on installments.
 *
 * - **Plans** (`installment_plans`): the templates a contract is made from (IN12, IN13): the down payment, the number of
 *   payments and how often, grace days, a larger last payment, rounding, a fixed disclosed fee (no interest: Q2 = A), a capped
 *   late fee, the checks, the document slots, the guarantor rule, auto-approval and when the goods leave the shop. A change
 *   applies to new contracts only (a contract copies its terms, `installment_contracts.terms`). Archived, never deleted.
 * - **Applications** (`installment_applications`, with `installment_documents` and `installment_guarantors`): a request to
 *   buy on installments, saved step by step (IN9), checked on the server, submitted, then approved (making the contract in
 *   the same transaction) or declined (IN10). Never deleted: withdrawn.
 * - **Contracts** (`installment_contracts`) and their **schedule** (`installment_schedule_lines`): what the customer owes and
 *   when. A contract is `awaiting_deposit` from approval to the down payment, then `current`, `late` (a line past its due
 *   date), `defaulted` (late past the settings' days), and closes `paid`, `written_off` or `cancelled` (before the down
 *   payment only). The goods are sold by one sale (`sale_id`) whose tender `installment` books the installment receivable:
 *   at the till in the sale itself (F2), from the back office when the down payment is recorded (F1).
 *   A reschedule never edits a line's money: the unpaid lines are `superseded` (kept) and new lines are written with the
 *   next `schedule_version`.
 * - **Payments** (`installment_payments`): money in (a payment, the down payment, a payoff, a recovery after a write-off,
 *   a security deposit) and out (the deposit given back), each with its allocation onto the lines (oldest first; on each
 *   line the late fee, then the fee, then the principal). Append-only; one idempotency key per payment.
 * - **Events** (`installment_events`): an application's and a contract's history (K14) and the charges that move money
 *   without a payment (a fee charged, a late fee, a waiver, the unearned fee refunded, a write-off): those rows carry an
 *   `amount` and post through the accounting job (`installment_charge`). Append-only; `key` makes a claim once only
 *   (a reminder per line and step, a late fee per line).
 * - **Settings** (`installment_settings`, one row): reminders, default days, signing, the till, numbering (IN14).
 *
 * Money `numeric(19,4)`, rates `numeric(9,4)`, quantities `numeric(20,6)`; statuses are text with a CHECK; ids 24 hex;
 * every unique index starts with the tenant.
 */

export const INSTALLMENT_FREQUENCIES = ["daily", "weekly", "monthly"] as const;
export type InstallmentFrequency = (typeof INSTALLMENT_FREQUENCIES)[number];

export const INSTALLMENT_LAST_PAYMENT = ["same", "balloon"] as const;
export type InstallmentLastPayment = (typeof INSTALLMENT_LAST_PAYMENT)[number];

/** `whole`: each payment in whole currency units, the last takes the rest; `minor`: to the currency's minor unit. */
export const INSTALLMENT_ROUNDING = ["whole", "minor"] as const;
export type InstallmentRounding = (typeof INSTALLMENT_ROUNDING)[number];

/** Q2 = A: a fee is a fixed disclosed amount, or a percent of the financed amount fixed at the contract; never interest. */
export const INSTALLMENT_FEE_KINDS = ["none", "fixed", "percent"] as const;
export type InstallmentFeeKind = (typeof INSTALLMENT_FEE_KINDS)[number];

/** When the fee is paid: with the down payment, or spread over the payments. */
export const INSTALLMENT_FEE_WHEN = ["with_down", "spread"] as const;
export type InstallmentFeeWhen = (typeof INSTALLMENT_FEE_WHEN)[number];

export const INSTALLMENT_GUARANTOR_RULES = ["not_asked", "optional", "required"] as const;
export type InstallmentGuarantorRule = (typeof INSTALLMENT_GUARANTOR_RULES)[number];

/** When the goods are handed over: on the down payment, or once the contract is paid off. */
export const INSTALLMENT_RELEASE_RULES = ["on_deposit", "on_payoff"] as const;
export type InstallmentReleaseRule = (typeof INSTALLMENT_RELEASE_RULES)[number];

export const INSTALLMENT_PLAN_STATUSES = ["active", "archived"] as const;
export type InstallmentPlanStatus = (typeof INSTALLMENT_PLAN_STATUSES)[number];

export const INSTALLMENT_PRODUCT_SCOPES = ["all", "categories"] as const;
export type InstallmentProductScope = (typeof INSTALLMENT_PRODUCT_SCOPES)[number];

export const INSTALLMENT_APPLICATION_STATUSES = ["draft", "submitted", "approved", "declined", "withdrawn"] as const;
export type InstallmentApplicationStatus = (typeof INSTALLMENT_APPLICATION_STATUSES)[number];

export const INSTALLMENT_CONTRACT_STATUSES = ["awaiting_deposit", "current", "late", "defaulted", "paid", "written_off", "cancelled"] as const;
export type InstallmentContractStatus = (typeof INSTALLMENT_CONTRACT_STATUSES)[number];

/** The statuses whose contract still owes something (and still counts as open). */
export const OPEN_CONTRACT_STATUSES = ["awaiting_deposit", "current", "late", "defaulted"] as const satisfies readonly InstallmentContractStatus[];

export const INSTALLMENT_CONTRACT_CHANNELS = ["backoffice", "till"] as const;
export type InstallmentContractChannel = (typeof INSTALLMENT_CONTRACT_CHANNELS)[number];

/** A line's stored status; `upcoming`, `due` and `late` are read from `open` and the date (IN-DG Statuses). */
export const INSTALLMENT_LINE_STATUSES = ["open", "part_paid", "paid", "waived", "written_off", "superseded"] as const;
export type InstallmentLineStatus = (typeof INSTALLMENT_LINE_STATUSES)[number];

export const INSTALLMENT_PAYMENT_KINDS = ["payment", "down_payment", "payoff", "recovery", "deposit", "deposit_refund"] as const;
export type InstallmentPaymentKind = (typeof INSTALLMENT_PAYMENT_KINDS)[number];

export const INSTALLMENT_PAYMENT_CHANNELS = ["backoffice", "till", "portal", "android", "link"] as const;
export type InstallmentPaymentChannel = (typeof INSTALLMENT_PAYMENT_CHANNELS)[number];

export const INSTALLMENT_GUARANTOR_RELATIONS = ["family", "employer", "friend", "other"] as const;
export type InstallmentGuarantorRelation = (typeof INSTALLMENT_GUARANTOR_RELATIONS)[number];

export const INSTALLMENT_EVENT_KINDS = [
  // An application.
  "created",
  "saved",
  "checked",
  "submitted",
  "approved",
  "declined",
  "withdrawn",
  "sent_back",
  // A contract.
  "contract_created",
  "activated",
  "goods_released",
  "payment",
  // A line fell due today (the claim behind the `installment.due` event).
  "due",
  "late",
  "defaulted",
  "paid_off",
  "cancelled",
  "rescheduled",
  "refinanced",
  "written_off",
  "recovered",
  "deposit_refunded",
  // P3A (D-669): a recorded payment reversed (its row kept and marked, its allocation undone, its journal mirrored).
  "payment_reversed",
  "document_added",
  // Charges that move money (they carry an `amount` and post as `installment_charge`).
  "fee_charged",
  "late_fee",
  "fee_waived",
  "fee_refunded",
  // Collections and messages (IN11, F4).
  "reminder",
  "call",
  "promise",
  "note",
  "link_sent",
] as const;
export type InstallmentEventKind = (typeof INSTALLMENT_EVENT_KINDS)[number];

/** The event kinds that post a journal (their `amount` moves the installment receivable). */
export const INSTALLMENT_CHARGE_EVENTS = ["fee_charged", "late_fee", "fee_waived", "fee_refunded", "written_off"] as const satisfies readonly InstallmentEventKind[];

export const INSTALLMENT_CALL_OUTCOMES = ["reached", "no_answer", "wrong_number", "promised", "refused"] as const;
export type InstallmentCallOutcome = (typeof INSTALLMENT_CALL_OUTCOMES)[number];

export const INSTALLMENT_REMINDER_CHANNELS = ["sms", "email", "push"] as const;
export type InstallmentReminderChannel = (typeof INSTALLMENT_REMINDER_CHANNELS)[number];

export const INSTALLMENT_NAME_MAX = 120;
export const INSTALLMENT_DESCRIPTION_MAX = 500;
export const INSTALLMENT_MAX_PAYMENTS = 36;
export const INSTALLMENT_MAX_GRACE_DAYS = 30;
export const INSTALLMENT_MAX_DOCUMENT_SLOTS = 12;
export const INSTALLMENT_MAX_GOODS_LINES = 30;

/** A document slot a plan asks for (IN13 step 4). */
export interface InstallmentDocumentSlotJson {
  tag: string;
  label: string;
  required: boolean;
}

/** One line of goods, priced by the server when it was saved (the sale is made from these prices). */
export interface InstallmentGoodsLineJson {
  productId: string;
  variantId: string | null;
  name: string;
  qty: number;
  /** The unit price before the line discount, as the sale prices it. */
  unitPrice: number;
  lineDiscount: { type: "percent" | "amount"; value: number } | null;
  /** The line's total with its tax, as the sale charges it. */
  lineTotal: number;
  serial: string | null;
}

/** One check's result, stored with the application (IN9 step 3, IN10). */
export interface InstallmentCheckJson {
  key: "credit_limit" | "open_contracts" | "late_history" | "details";
  passed: boolean;
  /** The figures the sentence is made of (`free`, `limit`, `open`, `max`, `days`, `missing`). */
  values: Record<string, string | number | string[]>;
}

/** The terms a contract keeps, copied from its plan when it was made (a plan's change never reaches it). */
export interface InstallmentTermsJson {
  planName: string;
  paymentCount: number;
  frequency: InstallmentFrequency;
  graceDays: number;
  lastPayment: InstallmentLastPayment;
  balloonPercent: number | null;
  rounding: InstallmentRounding;
  feeKind: InstallmentFeeKind;
  feeAmount: number | null;
  feePercent: number | null;
  feeWhen: InstallmentFeeWhen;
  lateFeeAmount: number;
  lateFeeCap: number | null;
  refundUnearnedFee: boolean;
  securityDeposit: number;
  release: InstallmentReleaseRule;
}

/** Where one payment went, line by line (IN2's "Applied to"). */
export interface InstallmentAllocationJson {
  lineId: string;
  number: number;
  lateFee: number;
  fee: number;
  principal: number;
  /** The line is paid in full after this payment. */
  closes: boolean;
}

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const installmentPlans = table(
  "installment_plans",
  {
    _id: idPk(),
    name: varchar({ length: INSTALLMENT_NAME_MAX }).notNull(),
    description: varchar({ length: INSTALLMENT_DESCRIPTION_MAX }),
    /** The goods totals the plan is for; null: no bound. */
    minTotal: money(),
    maxTotal: money(),
    productScope: text().$type<InstallmentProductScope>().notNull().default("all"),
    categoryIds: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    downPercent: rate().notNull().default(0),
    downMinimum: money().notNull().default(0),
    paymentCount: integer().notNull(),
    frequency: text().$type<InstallmentFrequency>().notNull().default("monthly"),
    graceDays: integer().notNull().default(0),
    lastPayment: text().$type<InstallmentLastPayment>().notNull().default("same"),
    /** A larger last payment: its share of the financed amount, percent. */
    balloonPercent: rate(),
    rounding: text().$type<InstallmentRounding>().notNull().default("whole"),
    feeKind: text().$type<InstallmentFeeKind>().notNull().default("none"),
    feeAmount: money(),
    feePercent: rate(),
    feeWhen: text().$type<InstallmentFeeWhen>().notNull().default("with_down"),
    /** One late fee per late payment; 0: none. */
    lateFeeAmount: money().notNull().default(0),
    /** The most late fees one contract is charged in all; null: no cap. */
    lateFeeCap: money(),
    refundUnearnedFee: boolean().notNull().default(false),
    /** Held from the down payment and given back at payoff; 0: none. */
    securityDeposit: money().notNull().default(0),
    checkCreditLimit: boolean().notNull().default(true),
    /** At most this many open contracts per customer, this one included; null: not checked. */
    maxOpenContracts: integer(),
    /** No payment more than this many days late in the last 12 months; null: not checked. */
    maxDaysLate: integer(),
    documents: jsonb().$type<InstallmentDocumentSlotJson[]>().notNull().default(sql`'[]'::jsonb`),
    guarantor: text().$type<InstallmentGuarantorRule>().notNull().default("not_asked"),
    autoApprove: boolean().notNull().default(false),
    /** Auto-approval only for goods totals under this; null: any total. */
    autoApproveUnder: money(),
    release: text().$type<InstallmentReleaseRule>().notNull().default("on_deposit"),
    status: text().$type<InstallmentPlanStatus>().notNull().default("active"),
    version: integer().notNull().default(1),
    createdBy: idRef(),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("installment_plans_name_key").on(sql`lower(${t.name})`),
    index("installment_plans_status_idx").on(t.status, t.updatedAt),
    check("installment_plans_name_check", sql`btrim(${t.name}) <> ''`),
    check("installment_plans_scope_check", oneOf(t.productScope, INSTALLMENT_PRODUCT_SCOPES)),
    check("installment_plans_frequency_check", oneOf(t.frequency, INSTALLMENT_FREQUENCIES)),
    check("installment_plans_last_payment_check", oneOf(t.lastPayment, INSTALLMENT_LAST_PAYMENT)),
    check("installment_plans_rounding_check", oneOf(t.rounding, INSTALLMENT_ROUNDING)),
    check("installment_plans_fee_kind_check", oneOf(t.feeKind, INSTALLMENT_FEE_KINDS)),
    check("installment_plans_fee_when_check", oneOf(t.feeWhen, INSTALLMENT_FEE_WHEN)),
    check("installment_plans_guarantor_check", oneOf(t.guarantor, INSTALLMENT_GUARANTOR_RULES)),
    check("installment_plans_release_check", oneOf(t.release, INSTALLMENT_RELEASE_RULES)),
    check("installment_plans_status_check", oneOf(t.status, INSTALLMENT_PLAN_STATUSES)),
    check("installment_plans_count_check", sql`${t.paymentCount} between 1 and ${sql.raw(String(INSTALLMENT_MAX_PAYMENTS))}`),
    check("installment_plans_grace_check", sql`${t.graceDays} between 0 and ${sql.raw(String(INSTALLMENT_MAX_GRACE_DAYS))}`),
    check("installment_plans_down_check", sql`${t.downPercent} >= 0 and ${t.downPercent} < 100 and ${t.downMinimum} >= 0`),
    check("installment_plans_totals_check", sql`(${t.minTotal} is null or ${t.minTotal} >= 0) and (${t.maxTotal} is null or ${t.maxTotal} > 0) and (${t.minTotal} is null or ${t.maxTotal} is null or ${t.minTotal} <= ${t.maxTotal})`),
    check("installment_plans_balloon_check", sql`(${t.lastPayment} = 'same' and ${t.balloonPercent} is null) or (${t.lastPayment} = 'balloon' and ${t.balloonPercent} > 0 and ${t.balloonPercent} < 100)`),
    check(
      "installment_plans_fee_check",
      sql`(${t.feeKind} = 'none' and ${t.feeAmount} is null and ${t.feePercent} is null) or (${t.feeKind} = 'fixed' and ${t.feeAmount} > 0 and ${t.feePercent} is null) or (${t.feeKind} = 'percent' and ${t.feePercent} > 0 and ${t.feePercent} <= 100 and ${t.feeAmount} is null)`,
    ),
    check("installment_plans_late_fee_check", sql`${t.lateFeeAmount} >= 0 and (${t.lateFeeCap} is null or ${t.lateFeeCap} >= ${t.lateFeeAmount})`),
    check("installment_plans_deposit_check", sql`${t.securityDeposit} >= 0`),
    check("installment_plans_open_check", sql`${t.maxOpenContracts} is null or ${t.maxOpenContracts} between 1 and 100`),
    check("installment_plans_days_late_check", sql`${t.maxDaysLate} is null or ${t.maxDaysLate} between 0 and 365`),
    check("installment_plans_auto_check", sql`${t.autoApproveUnder} is null or ${t.autoApproveUnder} > 0`),
    check("installment_plans_documents_check", sql`jsonb_typeof(${t.documents}) = 'array' and jsonb_array_length(${t.documents}) <= ${sql.raw(String(INSTALLMENT_MAX_DOCUMENT_SLOTS))}`),
    check("installment_plans_categories_check", sql`jsonb_typeof(${t.categoryIds}) = 'array'`),
    check("installment_plans_version_check", sql`${t.version} > 0`),
    foreignKey({ name: "installment_plans_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "installment_plans_updated_by_fkey", columns: [t.updatedBy], foreignColumns: [staff.id] }),
  ],
);

export const installmentApplications = table(
  "installment_applications",
  {
    _id: idPk(),
    /** "IA-0017": taken when the draft is made. */
    number: varchar({ length: 40 }).notNull(),
    status: text().$type<InstallmentApplicationStatus>().notNull().default("draft"),
    /** The wizard step the draft was left at (1–6). */
    step: smallint().notNull().default(1),
    customerId: idRef(),
    locationId: idRef(),
    planId: idRef(),
    goods: jsonb().$type<InstallmentGoodsLineJson[]>().notNull().default(sql`'[]'::jsonb`),
    goodsTotal: money().notNull().default(0),
    downPayment: money().notNull().default(0),
    /** The first payment's day; null: one period after the approval. */
    firstDueOn: date({ mode: "string" }),
    /** The KYC facts the customer record does not hold (IN9 step 1). */
    idNumber: varchar({ length: 60 }),
    address: varchar({ length: 300 }),
    checks: jsonb().$type<InstallmentCheckJson[]>().notNull().default(sql`'[]'::jsonb`),
    checksPassed: boolean().notNull().default(false),
    checkedAt: at(),
    signatureFileId: idRef(),
    signedOnPaper: boolean().notNull().default(false),
    signedAt: at(),
    submittedAt: at(),
    submittedBy: idRef(),
    decidedAt: at(),
    decidedBy: idRef(),
    /** Approving with a flagged check, declining, withdrawing or sending back: why. */
    decisionReason: varchar({ length: 500 }),
    declineReasons: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    autoApproved: boolean().notNull().default(false),
    contractId: idRef(),
    note: varchar({ length: 500 }),
    version: integer().notNull().default(1),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("installment_applications_number_key").on(t.number),
    uniqueIndex("installment_applications_contract_key").on(t.contractId).where(sql`${t.contractId} is not null`),
    index("installment_applications_status_idx").on(t.status, t.updatedAt),
    index("installment_applications_customer_idx").on(t.customerId),
    check("installment_applications_status_check", oneOf(t.status, INSTALLMENT_APPLICATION_STATUSES)),
    check("installment_applications_step_check", sql`${t.step} between 1 and 6`),
    check("installment_applications_money_check", sql`${t.goodsTotal} >= 0 and ${t.downPayment} >= 0 and ${t.downPayment} <= ${t.goodsTotal}`),
    check("installment_applications_submitted_check", sql`${t.status} in ('draft', 'withdrawn') or (${t.customerId} is not null and ${t.locationId} is not null and ${t.planId} is not null and ${t.goodsTotal} > 0)`),
    check("installment_applications_approved_check", sql`${t.status} <> 'approved' or ${t.contractId} is not null`),
    check("installment_applications_goods_check", sql`jsonb_typeof(${t.goods}) = 'array' and jsonb_array_length(${t.goods}) <= ${sql.raw(String(INSTALLMENT_MAX_GOODS_LINES))}`),
    check("installment_applications_version_check", sql`${t.version} > 0`),
    foreignKey({ name: "installment_applications_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "installment_applications_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "installment_applications_plan_id_fkey", columns: [t.planId], foreignColumns: [installmentPlans._id] }),
    foreignKey({ name: "installment_applications_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "installment_applications_submitted_by_fkey", columns: [t.submittedBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "installment_applications_decided_by_fkey", columns: [t.decidedBy], foreignColumns: [staff.id] }),
  ],
);

export const installmentContracts = table(
  "installment_contracts",
  {
    _id: idPk(),
    /** "IC-0042". */
    number: varchar({ length: 40 }).notNull(),
    status: text().$type<InstallmentContractStatus>().notNull().default("awaiting_deposit"),
    channel: text().$type<InstallmentContractChannel>().notNull().default("backoffice"),
    customerId: idRef().notNull(),
    locationId: idRef().notNull(),
    planId: idRef().notNull(),
    applicationId: idRef(),
    /** The sale that sold the goods (tender `installment`); null until the down payment (F1). */
    saleId: idRef(),
    goods: jsonb().$type<InstallmentGoodsLineJson[]>().notNull().default(sql`'[]'::jsonb`),
    /** What the goods cost with their tax: the sale's total. */
    goodsTotal: money().notNull(),
    downPayment: money().notNull(),
    /** goodsTotal − downPayment: what the schedule's principal adds up to. */
    financed: money().notNull(),
    /** The plan's fee for this contract, disclosed up front (Q2 = A). */
    feeTotal: money().notNull().default(0),
    securityDeposit: money().notNull().default(0),
    terms: jsonb().$type<InstallmentTermsJson>().notNull(),
    firstDueOn: date({ mode: "string" }).notNull(),
    scheduleVersion: integer().notNull().default(1),
    /** What is still owed on the live lines (principal, fees and charged late fees, less paid and waived). */
    balance: money().notNull().default(0),
    /** Paid towards the lines and the down payment in all (recoveries apart). */
    paidTotal: money().notNull().default(0),
    /** Late fees charged in all (the cap reads it). */
    lateFeesCharged: money().notNull().default(0),
    nextDueOn: date({ mode: "string" }),
    /** Days the oldest unpaid line is late; 0 when none is. */
    daysLate: integer().notNull().default(0),
    /** The security deposit held now. */
    depositHeld: money().notNull().default(0),
    signatureFileId: idRef(),
    signedOnPaper: boolean().notNull().default(false),
    approvedBy: idRef(),
    approvedAt: at(),
    activatedAt: at(),
    goodsReleasedAt: at(),
    paidAt: at(),
    defaultedAt: at(),
    writtenOffAt: at(),
    cancelledAt: at(),
    /** A write-off's or a cancellation's reason. */
    closeReason: varchar({ length: 500 }),
    version: integer().notNull().default(1),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("installment_contracts_number_key").on(t.number),
    uniqueIndex("installment_contracts_sale_key").on(t.saleId).where(sql`${t.saleId} is not null`),
    uniqueIndex("installment_contracts_application_key").on(t.applicationId).where(sql`${t.applicationId} is not null`),
    index("installment_contracts_status_idx").on(t.status, t.nextDueOn),
    index("installment_contracts_customer_idx").on(t.customerId, t.status),
    index("installment_contracts_location_idx").on(t.locationId, t.status),
    check("installment_contracts_status_check", oneOf(t.status, INSTALLMENT_CONTRACT_STATUSES)),
    check("installment_contracts_channel_check", oneOf(t.channel, INSTALLMENT_CONTRACT_CHANNELS)),
    check("installment_contracts_money_check", sql`${t.goodsTotal} > 0 and ${t.downPayment} >= 0 and ${t.financed} > 0 and ${t.financed} = ${t.goodsTotal} - ${t.downPayment}`),
    check("installment_contracts_amounts_check", sql`${t.feeTotal} >= 0 and ${t.securityDeposit} >= 0 and ${t.balance} >= 0 and ${t.paidTotal} >= 0 and ${t.lateFeesCharged} >= 0 and ${t.depositHeld} >= 0 and ${t.daysLate} >= 0`),
    check("installment_contracts_sold_check", sql`${t.status} in ('awaiting_deposit', 'cancelled') or ${t.saleId} is not null`),
    check("installment_contracts_version_check", sql`${t.version} > 0 and ${t.scheduleVersion} > 0`),
    foreignKey({ name: "installment_contracts_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "installment_contracts_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "installment_contracts_plan_id_fkey", columns: [t.planId], foreignColumns: [installmentPlans._id] }),
    foreignKey({ name: "installment_contracts_application_id_fkey", columns: [t.applicationId], foreignColumns: [installmentApplications._id] }),
    foreignKey({ name: "installment_contracts_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "installment_contracts_approved_by_fkey", columns: [t.approvedBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "installment_contracts_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
  ],
);

export const installmentScheduleLines = table(
  "installment_schedule_lines",
  {
    _id: idPk(),
    contractId: idRef().notNull(),
    /** The contract's `schedule_version` that wrote it; a reschedule supersedes the open lines and writes the next. */
    scheduleVersion: integer().notNull().default(1),
    number: integer().notNull(),
    dueOn: date({ mode: "string" }).notNull(),
    principal: money().notNull(),
    /** The line's part of a spread fee (or the fee a reschedule carried). */
    fee: money().notNull().default(0),
    /** The late fee charged on it, once (after the grace days), or carried by a reschedule. */
    lateFee: money().notNull().default(0),
    paidPrincipal: money().notNull().default(0),
    paidFee: money().notNull().default(0),
    paidLateFee: money().notNull().default(0),
    /** Taken off without a payment: the unearned fee refunded at payoff. */
    waivedFee: money().notNull().default(0),
    /** Taken off without a payment: a late fee waived. */
    waivedLateFee: money().notNull().default(0),
    status: text().$type<InstallmentLineStatus>().notNull().default("open"),
    lateFeeChargedAt: at(),
    paidAt: at(),
    supersededAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("installment_schedule_lines_number_key").on(t.contractId, t.scheduleVersion, t.number),
    index("installment_schedule_lines_due_idx").on(t.status, t.dueOn),
    index("installment_schedule_lines_contract_idx").on(t.contractId, t.dueOn),
    check("installment_schedule_lines_status_check", oneOf(t.status, INSTALLMENT_LINE_STATUSES)),
    check("installment_schedule_lines_number_check", sql`${t.number} >= 1 and ${t.scheduleVersion} >= 1`),
    check(
      "installment_schedule_lines_money_check",
      sql`${t.principal} >= 0 and ${t.fee} >= 0 and ${t.lateFee} >= 0 and ${t.paidPrincipal} >= 0 and ${t.paidPrincipal} <= ${t.principal} and ${t.paidFee} >= 0 and ${t.paidLateFee} >= 0`,
    ),
    check("installment_schedule_lines_fee_check", sql`${t.waivedFee} >= 0 and ${t.paidFee} + ${t.waivedFee} <= ${t.fee}`),
    check("installment_schedule_lines_late_fee_check", sql`${t.waivedLateFee} >= 0 and ${t.paidLateFee} + ${t.waivedLateFee} <= ${t.lateFee}`),
    foreignKey({ name: "installment_schedule_lines_contract_id_fkey", columns: [t.contractId], foreignColumns: [installmentContracts._id] }),
  ],
);

export const installmentPayments = table(
  "installment_payments",
  {
    _id: idPk(),
    /** "IP-000123": the receipt's number. */
    number: varchar({ length: 40 }).notNull(),
    contractId: idRef().notNull(),
    kind: text().$type<InstallmentPaymentKind>().notNull().default("payment"),
    amount: money().notNull(),
    /** A money method (`MONEY_METHODS`: cash, card, bank, wallets, manual, paymate). */
    method: varchar({ length: 20 }).notNull(),
    /** The cash or bank account it went into (or came out of); null when the contract's sale took it at the till. */
    accountId: idRef(),
    reference: varchar({ length: 120 }),
    /** The business day it counts on (a back-dated slip: never inside a closed period, the journal says). */
    paidOn: date({ mode: "string" }).notNull(),
    paidAt: at().notNull(),
    channel: text().$type<InstallmentPaymentChannel>().notNull().default("backoffice"),
    allocation: jsonb().$type<InstallmentAllocationJson[]>().notNull().default(sql`'[]'::jsonb`),
    /** Of the amount: the late fees, fees and principal it paid (the rest of a down payment is the down payment itself). */
    lateFeePart: money().notNull().default(0),
    feePart: money().notNull().default(0),
    principalPart: money().notNull().default(0),
    /** The online payment it applies (one request, one payment). */
    paymentRequestId: idRef(),
    /** A down payment taken as the sale's own tender at the till: posted by the sale's journal, not by its own. */
    saleId: idRef(),
    postedBySale: boolean().notNull().default(false),
    idempotencyKey: varchar({ length: 200 }).notNull(),
    locationId: idRef().notNull(),
    createdBy: idRef(),
    createdByName: varchar({ length: 120 }),
    createdAt: at().notNull().defaultNow(),
    /**
     * P3A (D-669): a payment, payoff or recovery reversed (a bounced cheque, a mistake): the row is kept and marked, its
     * allocation undone on the lines and its journal mirrored, dated `reversed_at`. Never the down payment (it made the sale).
     */
    reversedAt: at(),
    reversedBy: idRef(),
    reversedByName: varchar({ length: 120 }),
    reversalReason: varchar({ length: 500 }),
  },
  (t) => [
    uniqueIndex("installment_payments_number_key").on(t.number),
    uniqueIndex("installment_payments_key").on(t.idempotencyKey),
    uniqueIndex("installment_payments_request_key").on(t.paymentRequestId).where(sql`${t.paymentRequestId} is not null`),
    index("installment_payments_contract_idx").on(t.contractId, t.paidAt),
    index("installment_payments_day_idx").on(t.paidOn),
    check("installment_payments_kind_check", oneOf(t.kind, INSTALLMENT_PAYMENT_KINDS)),
    check("installment_payments_channel_check", oneOf(t.channel, INSTALLMENT_PAYMENT_CHANNELS)),
    check("installment_payments_amount_check", sql`${t.amount} > 0 and ${t.lateFeePart} >= 0 and ${t.feePart} >= 0 and ${t.principalPart} >= 0 and ${t.lateFeePart} + ${t.feePart} + ${t.principalPart} <= ${t.amount}`),
    check("installment_payments_account_check", sql`${t.postedBySale} or ${t.accountId} is not null`),
    check("installment_payments_allocation_check", sql`jsonb_typeof(${t.allocation}) = 'array'`),
    check("installment_payments_reversal_check", sql`${t.reversedAt} is null or (${t.reversalReason} is not null and ${t.kind} in ('payment', 'payoff', 'recovery'))`),
    foreignKey({ name: "installment_payments_contract_id_fkey", columns: [t.contractId], foreignColumns: [installmentContracts._id] }),
    foreignKey({ name: "installment_payments_account_id_fkey", columns: [t.accountId], foreignColumns: [ledgerAccounts._id] }),
    foreignKey({ name: "installment_payments_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "installment_payments_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "installment_payments_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "installment_payments_reversed_by_fkey", columns: [t.reversedBy], foreignColumns: [staff.id] }),
  ],
);

export const installmentDocuments = table(
  "installment_documents",
  {
    _id: idPk(),
    applicationId: idRef(),
    contractId: idRef(),
    /** The plan's slot tag ("id_front"); free documents use "other". */
    slot: varchar({ length: 40 }).notNull(),
    label: varchar({ length: 80 }).notNull(),
    fileId: idRef().notNull(),
    /** A document taken off is kept (void, never deleted). */
    removedAt: at(),
    addedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("installment_documents_application_idx").on(t.applicationId),
    index("installment_documents_contract_idx").on(t.contractId),
    check("installment_documents_owner_check", sql`${t.applicationId} is not null or ${t.contractId} is not null`),
    foreignKey({ name: "installment_documents_application_id_fkey", columns: [t.applicationId], foreignColumns: [installmentApplications._id] }),
    foreignKey({ name: "installment_documents_contract_id_fkey", columns: [t.contractId], foreignColumns: [installmentContracts._id] }),
    foreignKey({ name: "installment_documents_added_by_fkey", columns: [t.addedBy], foreignColumns: [staff.id] }),
  ],
);

export const installmentGuarantors = table(
  "installment_guarantors",
  {
    _id: idPk(),
    applicationId: idRef(),
    /** Set when the application becomes a contract. */
    contractId: idRef(),
    fullName: varchar({ length: 120 }).notNull(),
    phone: varchar({ length: 40 }),
    relation: text().$type<InstallmentGuarantorRelation>().notNull().default("other"),
    idNumber: varchar({ length: 60 }),
    address: varchar({ length: 300 }),
    idFileId: idRef(),
    signatureFileId: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("installment_guarantors_application_key").on(t.applicationId).where(sql`${t.applicationId} is not null`),
    index("installment_guarantors_contract_idx").on(t.contractId),
    check("installment_guarantors_relation_check", oneOf(t.relation, INSTALLMENT_GUARANTOR_RELATIONS)),
    check("installment_guarantors_name_check", sql`btrim(${t.fullName}) <> ''`),
    check("installment_guarantors_owner_check", sql`${t.applicationId} is not null or ${t.contractId} is not null`),
    foreignKey({ name: "installment_guarantors_application_id_fkey", columns: [t.applicationId], foreignColumns: [installmentApplications._id] }),
    foreignKey({ name: "installment_guarantors_contract_id_fkey", columns: [t.contractId], foreignColumns: [installmentContracts._id] }),
  ],
);

export const installmentEvents = table(
  "installment_events",
  {
    _id: idPk(),
    contractId: idRef(),
    applicationId: idRef(),
    lineId: idRef(),
    kind: text().$type<InstallmentEventKind>().notNull(),
    /** A charge's amount (fee charged, late fee, waived, refunded, written off): what its journal moves. */
    amount: money(),
    /** A claim made once (`reminder:<line>:<step>`, `late_fee:<line>`, `fee:<contract>`). */
    key: varchar({ length: 200 }),
    note: varchar({ length: 1000 }),
    data: jsonb().$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    byUserId: idRef(),
    byName: varchar({ length: 120 }),
    at: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("installment_events_key").on(t.key).where(sql`${t.key} is not null`),
    index("installment_events_contract_idx").on(t.contractId, t.at),
    index("installment_events_application_idx").on(t.applicationId, t.at),
    index("installment_events_kind_idx").on(t.kind, t.at),
    check("installment_events_kind_check", oneOf(t.kind, INSTALLMENT_EVENT_KINDS)),
    check("installment_events_owner_check", sql`${t.contractId} is not null or ${t.applicationId} is not null`),
    check("installment_events_amount_check", sql`${t.amount} is null or ${t.amount} >= 0`),
    check("installment_events_charge_check", sql`${t.kind} not in ('fee_charged', 'late_fee', 'fee_waived', 'fee_refunded', 'written_off') or (${t.amount} is not null and ${t.contractId} is not null)`),
    foreignKey({ name: "installment_events_contract_id_fkey", columns: [t.contractId], foreignColumns: [installmentContracts._id] }),
    foreignKey({ name: "installment_events_application_id_fkey", columns: [t.applicationId], foreignColumns: [installmentApplications._id] }),
  ],
);

export const installmentSettings = table(
  "installment_settings",
  {
    _id: idPk(),
    remindBefore: boolean().notNull().default(true),
    remindOnDay: boolean().notNull().default(true),
    remindLate3: boolean().notNull().default(true),
    remindLate7: boolean().notNull().default(true),
    channels: jsonb().$type<InstallmentReminderChannel[]>().notNull().default(sql`'["sms"]'::jsonb`),
    /** A contract is defaulted after this many days late. */
    defaultAfterDays: integer().notNull().default(90),
    /** The shop's hour (0–23) from which the day's late fees are charged and reminders go. */
    lateFeeHour: smallint().notNull().default(6),
    signOnReschedule: boolean().notNull().default(true),
    contractTerms: text(),
    tillPlanId: idRef(),
    offerAtTill: boolean().notNull().default(true),
    contractPrefix: varchar({ length: 10 }).notNull().default("IC-"),
    applicationPrefix: varchar({ length: 10 }).notNull().default("IA-"),
    version: integer().notNull().default(1),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("installment_settings_singleton_key").on(sql`(true)`),
    check("installment_settings_default_check", sql`${t.defaultAfterDays} between 1 and 3650`),
    check("installment_settings_hour_check", sql`${t.lateFeeHour} between 0 and 23`),
    check("installment_settings_channels_check", sql`jsonb_typeof(${t.channels}) = 'array'`),
    check("installment_settings_prefix_check", sql`btrim(${t.contractPrefix}) <> '' and btrim(${t.applicationPrefix}) <> ''`),
    foreignKey({ name: "installment_settings_till_plan_fkey", columns: [t.tillPlanId], foreignColumns: [installmentPlans._id] }),
    foreignKey({ name: "installment_settings_updated_by_fkey", columns: [t.updatedBy], foreignColumns: [staff.id] }),
  ],
);

export type InstallmentPlanRow = typeof installmentPlans.$inferSelect;
export type InstallmentApplicationRow = typeof installmentApplications.$inferSelect;
export type InstallmentContractRow = typeof installmentContracts.$inferSelect;
export type InstallmentLineRow = typeof installmentScheduleLines.$inferSelect;
export type InstallmentPaymentRow = typeof installmentPayments.$inferSelect;
export type InstallmentEventRow = typeof installmentEvents.$inferSelect;
export type InstallmentSettingsRow = typeof installmentSettings.$inferSelect;
export type InstallmentGuarantorRow = typeof installmentGuarantors.$inferSelect;
export type InstallmentDocumentRow = typeof installmentDocuments.$inferSelect;
