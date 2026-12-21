import * as z from "zod";
import { component } from "./components";
import { CREATED_OR_REPLAYED, defineRoute } from "./route";
import { decimalIn, IdSchema, InstantSchema, listPage, listQuery, LooseRecord, Money, Rate } from "./common";

/**
 * CG3 W3-T1 (G7.1–G7.8, G17.2; Q1 = A, Q2 = A; D-523): installments (packages/core/src/installments/*), the routes the
 * back office (IN1–IN15), the till (IN16), the portal (IN17) and Android (IN19) read.
 *
 * Gates: the plan feature `sales.installments` on every route (W3-J maps the ids `installments.` in `features.ts`); the
 * permission each route names (`installments.view|sell|approve|collect|reschedule|write_off`; plans and settings use
 * `installments.approve`, IN-DG nearest rule). The regulated licence (Q1 = A, F8) refuses only new business: making,
 * changing, submitting and approving an application, plans, reschedule, the till's contract (403
 * `regulated_licence_required`). Reading, collecting, payment links, payoff, write-off and the portal keep working.
 *
 * Money is a decimal string out (`Money`) and a decimal in (`decimalIn("money")`); every computed figure the screens show
 * comes from a preview route here (`plans.preview`, `payments.allocate`, `payoff.quote`, `reschedule.preview`). Q2 = A:
 * there is no interest anywhere; a fee is fixed and disclosed, a late fee capped.
 */

const MEMBER = ["member"] as const;
const TAGS = ["installments"] as const;
const read = (permission: string | readonly [string, ...string[]]) => ({ auth: MEMBER, permission, rateLimit: { action: "installments:read", preset: "browse" }, tags: TAGS }) as const;
const write = (permission: string | readonly [string, ...string[]]) => ({ auth: MEMBER, permission, rateLimit: { action: "installments:write", preset: "moderate" }, idempotency: "optional", tags: TAGS }) as const;
const money = (permission: string | readonly [string, ...string[]]) => ({ auth: MEMBER, permission, rateLimit: { action: "installments:money", preset: "moderate" }, idempotency: "optional", tags: TAGS }) as const;

const VIEW = "installments.view";
const SELL = "installments.sell";
const APPROVE = "installments.approve";
const COLLECT = "installments.collect";
const RESCHEDULE = "installments.reschedule";
const WRITE_OFF = "installments.write_off";

const IdParams = z.object({ id: IdSchema });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const Frequency = z.enum(["daily", "weekly", "monthly"]);
const Version = z.number().int().min(0).nullable().optional().describe("The `version` read: a write since answers 409.");
const IdempotencyKey = z.string().regex(/^[A-Za-z0-9:_.-]{8,200}$/).describe("One key per dialog: a retry answers the same payment.");
const MoneyMethod = z.enum(["cash", "card", "bank", "bkash", "nagad", "manual", "paymate"]);

const REFUSALS =
  "Refusals: 403 `regulated_licence_required` (new business while the licence is missing or lapsed: `details.licence`), 403 MODULE_DISABLED (the plan feature), 409 when the record moved on or its state does not allow it, 422 per field.";

// ── Plans ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const DocumentSlot = z.object({ tag: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), label: z.string().trim().min(1).max(80), required: z.boolean() });

export const InstallmentPlanSchema = component(
  "InstallmentPlan",
  z.object({
    id: IdSchema,
    name: z.string(),
    description: z.string().nullable(),
    minTotal: Money.nullable(),
    maxTotal: Money.nullable(),
    productScope: z.enum(["all", "categories"]),
    categoryIds: z.array(IdSchema),
    downPercent: Rate,
    downMinimum: Money,
    paymentCount: z.number().int(),
    frequency: Frequency,
    graceDays: z.number().int(),
    lastPayment: z.enum(["same", "balloon"]),
    balloonPercent: Rate.nullable(),
    rounding: z.enum(["whole", "minor"]),
    feeKind: z.enum(["none", "fixed", "percent"]),
    feeAmount: Money.nullable(),
    feePercent: Rate.nullable(),
    feeWhen: z.enum(["with_down", "spread"]),
    lateFeeAmount: Money,
    lateFeeCap: Money.nullable(),
    refundUnearnedFee: z.boolean(),
    securityDeposit: Money,
    checkCreditLimit: z.boolean(),
    maxOpenContracts: z.number().int().nullable(),
    maxDaysLate: z.number().int().nullable(),
    documents: z.array(DocumentSlot),
    guarantor: z.enum(["not_asked", "optional", "required"]),
    autoApprove: z.boolean(),
    autoApproveUnder: Money.nullable(),
    release: z.enum(["on_deposit", "on_payoff"]),
    status: z.enum(["active", "archived"]),
    version: z.number().int(),
    contracts: z.number().int(),
    openContracts: z.number().int(),
    createdAt: InstantSchema,
    updatedAt: InstantSchema,
  }),
  "An installment plan: the template contracts are made from (CG3 W3-T1; Q2 = A, no interest).",
);

const PlanBody = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullable().optional(),
  minTotal: decimalIn("money", { min: 0 }).nullable().optional(),
  maxTotal: decimalIn("money", { gt: 0 }).nullable().optional(),
  productScope: z.enum(["all", "categories"]).optional(),
  categoryIds: z.array(IdSchema).max(100).optional(),
  downPercent: decimalIn("rate", { min: 0, max: 99.9999 }).optional(),
  downMinimum: decimalIn("money", { min: 0 }).optional(),
  paymentCount: z.number().int().min(1).max(36),
  frequency: Frequency,
  graceDays: z.number().int().min(0).max(30).optional(),
  lastPayment: z.enum(["same", "balloon"]).optional(),
  balloonPercent: decimalIn("rate", { gt: 0, max: 99.9999 }).nullable().optional(),
  rounding: z.enum(["whole", "minor"]).optional(),
  feeKind: z.enum(["none", "fixed", "percent"]).optional(),
  feeAmount: decimalIn("money", { gt: 0 }).nullable().optional(),
  feePercent: decimalIn("rate", { gt: 0, max: 100 }).nullable().optional(),
  feeWhen: z.enum(["with_down", "spread"]).optional(),
  lateFeeAmount: decimalIn("money", { min: 0 }).optional(),
  lateFeeCap: decimalIn("money", { min: 0 }).nullable().optional(),
  refundUnearnedFee: z.boolean().optional(),
  securityDeposit: decimalIn("money", { min: 0 }).optional(),
  checkCreditLimit: z.boolean().optional(),
  maxOpenContracts: z.number().int().min(1).max(100).nullable().optional(),
  maxDaysLate: z.number().int().min(0).max(365).nullable().optional(),
  documents: z.array(DocumentSlot).max(12).optional(),
  guarantor: z.enum(["not_asked", "optional", "required"]).optional(),
  autoApprove: z.boolean().optional(),
  autoApproveUnder: decimalIn("money", { gt: 0 }).nullable().optional(),
  release: z.enum(["on_deposit", "on_payoff"]).optional(),
  version: Version,
});

const PlannedLineSchema = z.object({ number: z.number().int(), dueOn: Day, principal: Money, fee: Money, lateFee: Money });
export const SchedulePlanSchema = z.object({
  goodsTotal: Money,
  downPayment: Money,
  financed: Money,
  feeTotal: Money,
  feeWithDown: Money,
  lines: z.array(PlannedLineSchema),
  totalToPay: Money,
  firstPayment: Money,
  lastPayment: Money,
});

export const installmentPlanListContract = defineRoute({
  id: "installments.plans.list",
  method: "GET",
  path: "/api/v1/installments/plans",
  ...read([VIEW, SELL, APPROVE]),
  querystring: listQuery({ status: z.enum(["active", "archived", "all"]).optional(), search: z.string().max(120).optional() }),
  summary: "Installment plans (IN12; the wizard's and the till's choices)",
  response: listPage(InstallmentPlanSchema),
});

export const installmentPlanRulesContract = defineRoute({
  id: "installments.plans.rules",
  method: "GET",
  path: "/api/v1/installments/plans/rules",
  ...read([VIEW, APPROVE]),
  summary: "The country's prohibited charges and fee cap (IN13 step 3: \"Not allowed in Ethiopia: interest, compounding fees\")",
  response: z.object({ country: z.string().nullable(), prohibited: z.array(z.string()), maxFeePercent: Rate.nullable() }),
});

export const installmentPlanPreviewContract = defineRoute({
  id: "installments.plans.preview",
  method: "POST",
  path: "/api/v1/installments/plans/preview",
  ...read([VIEW, SELL, APPROVE]),
  body: z.object({
    goodsTotal: decimalIn("money", { gt: 0 }),
    downPayment: decimalIn("money", { min: 0 }).nullable().optional(),
    firstDueOn: Day.nullable().optional(),
    categoryIds: z.array(IdSchema.nullable()).max(30).optional(),
    channel: z.enum(["backoffice", "till"]).optional(),
    planIds: z.array(IdSchema).max(50).optional(),
    draft: PlanBody.omit({ version: true }).nullable().optional().describe("IN13: the plan being edited, not saved yet."),
  }),
  summary: "Each plan on these goods: whether it fits (and why not) and its schedule (IN9 step 2, IN13's summary, IN16)",
  description: "At the till (`channel: till`) plans needing documents or a guarantor do not fit, and a fee paid with the down payment is shown on the first payment.",
  response: z.object({
    currency: z.string(),
    previews: z.array(
      z.object({
        planId: IdSchema.nullable(),
        name: z.string(),
        fit: z.object({ fits: z.boolean(), reason: z.string().nullable(), values: z.record(z.string(), z.number()), minimumDown: Money }),
        downPayment: Money,
        schedule: SchedulePlanSchema.nullable(),
      }),
    ),
  }),
});

export const installmentPlanGetContract = defineRoute({ id: "installments.plans.get", method: "GET", path: "/api/v1/installments/plans/:id", ...read([VIEW, SELL, APPROVE]), params: IdParams, summary: "One installment plan", response: InstallmentPlanSchema });

export const installmentPlanCreateContract = defineRoute({
  id: "installments.plans.create",
  status: CREATED_OR_REPLAYED,
  method: "POST",
  path: "/api/v1/installments/plans",
  ...write(APPROVE),
  body: PlanBody,
  summary: "Make an installment plan (IN13)",
  description: REFUSALS,
  response: InstallmentPlanSchema,
});

export const installmentPlanUpdateContract = defineRoute({
  id: "installments.plans.update",
  method: "PUT",
  path: "/api/v1/installments/plans/:id",
  ...write(APPROVE),
  params: IdParams,
  body: PlanBody,
  summary: "Change an installment plan (new contracts only)",
  description: REFUSALS,
  response: InstallmentPlanSchema,
});

export const installmentPlanStatusContract = defineRoute({
  id: "installments.plans.status",
  method: "POST",
  path: "/api/v1/installments/plans/:id/status",
  ...write(APPROVE),
  params: IdParams,
  body: z.object({ status: z.enum(["active", "archived"]) }),
  summary: "Archive an installment plan, or bring it back (never deleted)",
  response: InstallmentPlanSchema,
});

export const installmentPlanDuplicateContract = defineRoute({
  id: "installments.plans.duplicate",
  status: CREATED_OR_REPLAYED,
  method: "POST",
  path: "/api/v1/installments/plans/:id/duplicate",
  ...write(APPROVE),
  params: IdParams,
  summary: "Copy an installment plan",
  description: REFUSALS,
  response: InstallmentPlanSchema,
});

// ── Settings (IN14, IN15) ───────────────────────────────────────────────────────────────────────────────────────────

const LicenceSchema = z.object({
  outcome: z.enum(["not_regulated", "licensed", "needs_licence"]),
  on: z.boolean(),
  country: z.string().nullable(),
  licence: z.object({ number: z.string(), issuer: z.string().nullable(), status: z.string(), expiresOn: z.string().nullable(), revokedAt: z.string().nullable() }).nullable(),
  notice: z.enum(["none", "no_licence", "expiring", "lapsed"]).describe("IN15: no banner, the not-allowed panel, the warning banner, or the lapsed banner."),
  daysLeft: z.number().int().nullable(),
});

export const InstallmentSettingsSchema = component(
  "InstallmentSettings",
  z.object({
    settings: z.object({
      remindBefore: z.boolean(),
      remindOnDay: z.boolean(),
      remindLate3: z.boolean(),
      remindLate7: z.boolean(),
      channels: z.array(z.enum(["sms", "email", "push"])),
      defaultAfterDays: z.number().int(),
      lateFeeHour: z.number().int(),
      signOnReschedule: z.boolean(),
      contractTerms: z.string().nullable(),
      tillPlanId: IdSchema.nullable(),
      offerAtTill: z.boolean(),
      contractPrefix: z.string(),
      applicationPrefix: z.string(),
      version: z.number().int(),
    }),
    licence: LicenceSchema,
  }),
  "Installment settings and the licence as it stands (CG3 W3-T1).",
);

export const installmentSettingsGetContract = defineRoute({ id: "installments.settings.get", method: "GET", path: "/api/v1/installments/settings", ...read([VIEW, SELL, COLLECT, APPROVE]), summary: "Installment settings and the licence (IN14, IN15's banners)", response: InstallmentSettingsSchema });

export const installmentSettingsUpdateContract = defineRoute({
  id: "installments.settings.update",
  method: "PUT",
  path: "/api/v1/installments/settings",
  ...write(APPROVE),
  body: z.object({
    remindBefore: z.boolean().optional(),
    remindOnDay: z.boolean().optional(),
    remindLate3: z.boolean().optional(),
    remindLate7: z.boolean().optional(),
    channels: z.array(z.enum(["sms", "email", "push"])).max(3).optional(),
    defaultAfterDays: z.number().int().min(1).max(3650).optional(),
    lateFeeHour: z.number().int().min(0).max(23).optional(),
    signOnReschedule: z.boolean().optional(),
    contractTerms: z.string().max(20000).nullable().optional(),
    tillPlanId: IdSchema.nullable().optional(),
    offerAtTill: z.boolean().optional(),
    contractPrefix: z.string().trim().min(1).max(10).optional(),
    applicationPrefix: z.string().trim().min(1).max(10).optional(),
    version: Version,
  }),
  summary: "Change installment settings",
  response: InstallmentSettingsSchema,
});

// ── Applications (IN8–IN10) ─────────────────────────────────────────────────────────────────────────────────────────

const GoodsLineSchema = z.object({ productId: IdSchema, variantId: IdSchema.nullable(), name: z.string(), qty: z.number(), unitPrice: Money, lineDiscount: z.object({ type: z.enum(["percent", "amount"]), value: z.number() }).nullable(), lineTotal: Money, serial: z.string().nullable() });
const CheckSchema = z.object({ key: z.enum(["credit_limit", "open_contracts", "late_history", "details"]), passed: z.boolean(), values: LooseRecord });
const GuarantorSchema = z.object({ fullName: z.string(), phone: z.string().nullable(), relation: z.enum(["family", "employer", "friend", "other"]), idNumber: z.string().nullable(), address: z.string().nullable(), idFileId: IdSchema.nullable(), signatureFileId: IdSchema.nullable() });
const DocumentSchema = z.object({ id: IdSchema, slot: z.string(), label: z.string(), fileId: IdSchema, addedAt: InstantSchema });
const HistorySchema = z.object({ id: IdSchema, kind: z.string(), at: InstantSchema, amount: Money.nullable().optional(), note: z.string().nullable(), data: LooseRecord, byName: z.string().nullable(), lineId: IdSchema.nullable().optional() });
const ApplicationStatus = z.enum(["draft", "submitted", "approved", "declined", "withdrawn"]);

export const InstallmentApplicationSchema = component(
  "InstallmentApplication",
  z.object({
    id: IdSchema,
    number: z.string(),
    status: ApplicationStatus,
    step: z.number().int(),
    customer: z.object({ id: IdSchema, name: z.string(), phone: z.string().nullable(), since: InstantSchema, creditLimit: Money, owedOnAccount: Money }).nullable(),
    locationId: IdSchema.nullable(),
    locationName: z.string().nullable(),
    plan: InstallmentPlanSchema.nullable(),
    goods: z.array(GoodsLineSchema),
    goodsTotal: Money,
    downPayment: Money,
    financed: Money,
    firstDueOn: Day.nullable(),
    idNumber: z.string().nullable(),
    address: z.string().nullable(),
    checks: z.array(CheckSchema),
    checksPassed: z.boolean(),
    checkedAt: InstantSchema.nullable(),
    schedule: SchedulePlanSchema.nullable(),
    documents: z.array(DocumentSchema),
    documentSlots: z.array(DocumentSlot.extend({ given: z.boolean() })),
    guarantor: GuarantorSchema.nullable(),
    signatureFileId: IdSchema.nullable(),
    signedOnPaper: z.boolean(),
    signedAt: InstantSchema.nullable(),
    submittedAt: InstantSchema.nullable(),
    submittedBy: z.string().nullable(),
    decidedAt: InstantSchema.nullable(),
    decidedBy: z.string().nullable(),
    decisionReason: z.string().nullable(),
    declineReasons: z.array(z.string()),
    autoApproved: z.boolean(),
    contractId: IdSchema.nullable(),
    note: z.string().nullable(),
    createdBy: z.string().nullable(),
    history: z.array(HistorySchema),
    version: z.number().int(),
    createdAt: InstantSchema,
    updatedAt: InstantSchema,
    currency: z.string(),
  }),
  "An installment application (CG3 W3-T1).",
);

const ApplicationRowSchema = z.object({
  id: IdSchema,
  number: z.string(),
  status: ApplicationStatus,
  step: z.number().int(),
  createdAt: InstantSchema,
  customerId: IdSchema.nullable(),
  customerName: z.string().nullable(),
  customerPhone: z.string().nullable(),
  goodsLabel: z.string().nullable(),
  goodsCount: z.number(),
  goodsTotal: Money,
  plan: z.object({ name: z.string(), count: z.number().int(), frequency: Frequency }).nullable(),
  checksPassed: z.boolean(),
  flagged: z.number().int(),
  madeBy: z.string().nullable(),
  contractId: IdSchema.nullable(),
  contractNumber: z.string().nullable(),
});

const ApplicationBody = z.object({
  customerId: IdSchema.nullable().optional(),
  locationId: IdSchema.nullable().optional(),
  planId: IdSchema.nullable().optional(),
  lines: z.array(z.object({ productId: IdSchema, variantId: IdSchema.nullable().optional(), qty: z.number().positive().max(10000), serial: z.string().trim().max(80).nullable().optional() })).max(30).optional(),
  downPayment: decimalIn("money", { min: 0 }).nullable().optional(),
  firstDueOn: Day.nullable().optional(),
  idNumber: z.string().trim().max(60).nullable().optional(),
  address: z.string().trim().max(300).nullable().optional(),
  step: z.number().int().min(1).max(6).optional(),
  signatureFileId: IdSchema.nullable().optional(),
  signedOnPaper: z.boolean().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  guarantor: z
    .object({ fullName: z.string().trim().min(1).max(120), phone: z.string().trim().max(40).nullable().optional(), relation: z.enum(["family", "employer", "friend", "other"]).optional(), idNumber: z.string().trim().max(60).nullable().optional(), address: z.string().trim().max(300).nullable().optional(), idFileId: IdSchema.nullable().optional(), signatureFileId: IdSchema.nullable().optional() })
    .nullable()
    .optional(),
  version: Version,
});

export const installmentApplicationListContract = defineRoute({
  id: "installments.applications.list",
  method: "GET",
  path: "/api/v1/installments/applications",
  ...read(VIEW),
  querystring: listQuery({ tab: z.enum(["waiting", "drafts", "approved", "declined", "all"]).optional(), search: z.string().max(120).optional(), locationId: IdSchema.optional() }),
  summary: "Installment applications (IN8), with the tabs' counts",
  response: listPage(ApplicationRowSchema, { counts: z.record(z.string(), z.number().int()) }),
});

export const installmentApplicationGetContract = defineRoute({ id: "installments.applications.get", method: "GET", path: "/api/v1/installments/applications/:id", ...read(VIEW), params: IdParams, summary: "One installment application (IN9 at its step, IN10)", response: InstallmentApplicationSchema });

export const installmentApplicationCreateContract = defineRoute({ id: "installments.applications.create", status: CREATED_OR_REPLAYED, method: "POST", path: "/api/v1/installments/applications", ...write(SELL), body: ApplicationBody, summary: "Start an installment application (a draft)", description: REFUSALS, response: InstallmentApplicationSchema });

export const installmentApplicationUpdateContract = defineRoute({
  id: "installments.applications.update",
  method: "PATCH",
  path: "/api/v1/installments/applications/:id",
  ...write(SELL),
  params: IdParams,
  body: ApplicationBody,
  summary: "Save a step of a draft (the goods priced and the checks run again on the server)",
  description: REFUSALS,
  response: InstallmentApplicationSchema,
});

export const installmentApplicationCheckContract = defineRoute({ id: "installments.applications.check", method: "POST", path: "/api/v1/installments/applications/:id/check", ...write(SELL), params: IdParams, summary: "Run the checks again (IN9 \"Check again\")", response: InstallmentApplicationSchema });

export const installmentApplicationDocumentContract = defineRoute({
  id: "installments.applications.documents.add",
  method: "POST",
  path: "/api/v1/installments/applications/:id/documents",
  ...write(SELL),
  params: IdParams,
  body: z.object({ slot: z.string().trim().min(1).max(40), label: z.string().trim().min(1).max(80), fileId: IdSchema }),
  summary: "Add a document to a slot (an uploaded file; a new one replaces the slot's old one, kept)",
  response: InstallmentApplicationSchema,
});

export const installmentApplicationDocumentRemoveContract = defineRoute({
  id: "installments.applications.documents.remove",
  method: "POST",
  path: "/api/v1/installments/applications/:id/documents/:documentId/remove",
  ...write(SELL),
  params: z.object({ id: IdSchema, documentId: IdSchema }),
  summary: "Take a document off a draft (kept, never deleted)",
  response: InstallmentApplicationSchema,
});

export const installmentApplicationSubmitContract = defineRoute({
  id: "installments.applications.submit",
  method: "POST",
  path: "/api/v1/installments/applications/:id/submit",
  ...write(SELL),
  params: IdParams,
  body: z.object({ approveNow: z.boolean().optional().describe("IN9 \"Approve and create contract\": with `installments.approve` and every check passed."), version: Version }),
  summary: "Submit for approval (or approve at once by the plan's rule or the approver's own hand)",
  description: `Needs every required document, the guarantor when the plan requires one and the signature (or signedOnPaper). ${REFUSALS}`,
  response: InstallmentApplicationSchema,
});

export const installmentApplicationApproveContract = defineRoute({
  id: "installments.applications.approve",
  method: "POST",
  path: "/api/v1/installments/applications/:id/approve",
  ...write(APPROVE),
  params: IdParams,
  body: z.object({ reason: z.string().trim().max(500).nullable().optional().describe("Required when a check is flagged."), version: Version }),
  summary: "Approve: the contract is made (waiting for the down payment, the goods held)",
  description: REFUSALS,
  response: InstallmentApplicationSchema,
});

export const installmentApplicationDeclineContract = defineRoute({
  id: "installments.applications.decline",
  method: "POST",
  path: "/api/v1/installments/applications/:id/decline",
  ...write(APPROVE),
  params: IdParams,
  body: z.object({ reasons: z.array(z.enum(["credit_limit", "missing_documents", "late_history", "other"])).min(1).max(4), note: z.string().trim().max(500).nullable().optional(), sendSms: z.boolean().optional() }),
  summary: "Decline an application (optionally texting the customer)",
  response: InstallmentApplicationSchema,
});

export const installmentApplicationWithdrawContract = defineRoute({ id: "installments.applications.withdraw", method: "POST", path: "/api/v1/installments/applications/:id/withdraw", ...write(SELL), params: IdParams, body: z.object({ reason: z.string().trim().max(500).nullable().optional() }), summary: "Withdraw a draft or a waiting application", response: InstallmentApplicationSchema });

export const installmentApplicationSendBackContract = defineRoute({ id: "installments.applications.sendBack", method: "POST", path: "/api/v1/installments/applications/:id/send-back", ...write(APPROVE), params: IdParams, body: z.object({ note: z.string().trim().min(1).max(1000) }), summary: "Send an application back to draft with a note", response: InstallmentApplicationSchema });

// ── Contracts (IN1, IN2, IN11) ──────────────────────────────────────────────────────────────────────────────────────

const ContractStatus = z.enum(["awaiting_deposit", "current", "late", "defaulted", "paid", "written_off", "cancelled"]);
const LineState = z.enum(["upcoming", "due", "part_paid", "paid", "late", "waived", "written_off", "superseded"]);

const ContractRowSchema = z.object({
  id: IdSchema,
  number: z.string(),
  status: ContractStatus,
  customerId: IdSchema,
  customerName: z.string(),
  customerPhone: z.string().nullable(),
  goodsLabel: z.string(),
  goodsCount: z.number(),
  planId: IdSchema,
  planLabel: z.object({ count: z.number().int(), frequency: z.string(), name: z.string() }),
  locationId: IdSchema,
  locationName: z.string(),
  goodsTotal: Money,
  balance: Money,
  nextDueOn: Day.nullable(),
  nextDueAmount: Money,
  daysLate: z.number().int(),
  paidCount: z.number().int(),
  paymentCount: z.number().int(),
  lateAmount: Money,
  createdAt: InstantSchema,
});

export const ScheduleLineSchema = z.object({
  id: IdSchema,
  number: z.number().int(),
  scheduleVersion: z.number().int(),
  dueOn: Day,
  principal: Money,
  fee: Money,
  lateFee: Money,
  amount: Money,
  paid: Money,
  waived: Money,
  balance: Money,
  state: LineState.describe("K2 `SCHEDULE_LINE_STATES`; `superseded` lines go behind \"Show earlier schedule\"."),
  daysLate: z.number().int(),
  paidAt: InstantSchema.nullable(),
  superseded: z.boolean(),
  next: z.boolean(),
});

const AllocationSchema = z.object({ lineId: IdSchema, number: z.number().int(), lateFee: Money, fee: Money, principal: Money, closes: z.boolean() });

export const InstallmentContractSchema = component(
  "InstallmentContract",
  z.object({
    contract: z.object({
      id: IdSchema,
      number: z.string(),
      status: ContractStatus,
      channel: z.enum(["backoffice", "till"]),
      customer: z.object({ id: IdSchema, name: z.string(), phone: z.string().nullable(), email: z.string().nullable(), since: InstantSchema }).nullable(),
      locationId: IdSchema,
      locationName: z.string(),
      planId: IdSchema,
      planName: z.string(),
      applicationId: IdSchema.nullable(),
      saleId: IdSchema.nullable(),
      goods: z.array(GoodsLineSchema),
      goodsTotal: Money,
      downPayment: Money,
      financed: Money,
      feeTotal: Money,
      securityDeposit: Money,
      depositHeld: Money,
      terms: LooseRecord.describe("The plan's terms as signed (InstallmentTermsJson)."),
      firstDueOn: Day,
      balance: Money,
      paidTotal: Money,
      lateAmount: Money,
      daysLate: z.number().int(),
      nextDueOn: Day.nullable(),
      nextDueAmount: Money,
      paidCount: z.number().int(),
      paymentCount: z.number().int(),
      lateCount: z.number().int(),
      goodsReleased: z.boolean(),
      goodsReleasedAt: InstantSchema.nullable(),
      signatureFileId: IdSchema.nullable(),
      signedOnPaper: z.boolean(),
      approvedBy: z.string().nullable(),
      approvedAt: InstantSchema.nullable(),
      activatedAt: InstantSchema.nullable(),
      paidAt: InstantSchema.nullable(),
      defaultedAt: InstantSchema.nullable(),
      writtenOffAt: InstantSchema.nullable(),
      cancelledAt: InstantSchema.nullable(),
      closeReason: z.string().nullable(),
      version: z.number().int(),
      createdAt: InstantSchema,
    }),
    lines: z.array(ScheduleLineSchema),
    payments: z.array(
      z.object({
        id: IdSchema,
        number: z.string(),
        kind: z.enum(["payment", "down_payment", "payoff", "recovery", "deposit", "deposit_refund"]),
        amount: Money,
        method: z.string(),
        reference: z.string().nullable(),
        paidOn: Day,
        paidAt: InstantSchema,
        channel: z.enum(["backoffice", "till", "portal", "android", "link"]),
        allocation: z.array(AllocationSchema),
        lateFeePart: Money,
        feePart: Money,
        principalPart: Money,
        byName: z.string().nullable(),
        saleId: IdSchema.nullable(),
        reversed: z.boolean().describe("P3A (D-669): reversed (kept on the list, marked); its allocation was undone and its journal mirrored."),
        reversedAt: InstantSchema.nullable(),
        reversedByName: z.string().nullable(),
        reversalReason: z.string().nullable(),
        reversible: z.boolean().describe("It can be reversed now: a payment, payoff or recovery, the latest one standing, its lines not rescheduled since and the contract not written off since (a recovery: always)."),
      }),
    ),
    documents: z.array(DocumentSchema),
    guarantor: GuarantorSchema.nullable(),
    history: z.array(HistorySchema),
    planned: z.array(z.object({ kind: z.enum(["reminder", "payment"]), on: Day, number: z.number().int(), amount: Money })),
    can: z.object({ collect: z.boolean(), reschedule: z.boolean(), writeOff: z.boolean(), cancel: z.boolean(), addDocument: z.boolean(), reversePayment: z.boolean() }),
    currency: z.string(),
  }),
  "One installment contract with its schedule, payments, documents and history (CG3 W3-T1).",
);

export const installmentContractListContract = defineRoute({
  id: "installments.contracts.list",
  method: "GET",
  path: "/api/v1/installments/contracts",
  ...read(VIEW),
  querystring: listQuery({
    tab: z.enum(["all", "awaiting_deposit", "current", "late", "defaulted", "closed"]).optional(),
    search: z.string().max(120).optional(),
    planId: IdSchema.optional(),
    locationId: IdSchema.optional(),
    customerId: IdSchema.optional(),
    dueFrom: Day.optional(),
    dueTo: Day.optional(),
  }),
  summary: "Installment contracts (IN1) with the tabs' counts",
  response: listPage(ContractRowSchema, { counts: z.record(z.string(), z.number().int()) }),
});

export const installmentBadgesContract = defineRoute({ id: "installments.badges", method: "GET", path: "/api/v1/installments/badges", ...read(VIEW), summary: "The sidebar's counts: applications waiting (approvers), late contracts", response: z.object({ applicationsWaiting: z.number().int(), lateContracts: z.number().int() }) });

export const installmentContractGetContract = defineRoute({ id: "installments.contracts.get", method: "GET", path: "/api/v1/installments/contracts/:id", ...read(VIEW), params: IdParams, summary: "One installment contract (IN2)", response: InstallmentContractSchema });

const PaymentBody = z.object({
  amount: decimalIn("money", { gt: 0 }),
  method: MoneyMethod,
  accountId: IdSchema.nullable().optional().describe("Paid into; none: the method's account at the contract's branch."),
  reference: z.string().trim().max(120).nullable().optional(),
  paidOn: Day.nullable().optional().describe("Today when absent; never in the future."),
  idempotencyKey: IdempotencyKey,
});

const PaymentResultSchema = z.object({ paymentId: IdSchema, number: z.string(), amount: Money, replayed: z.boolean(), status: ContractStatus, balance: Money, paidOff: z.boolean(), allocation: z.array(AllocationSchema) });

export const installmentAllocateContract = defineRoute({
  id: "installments.payments.allocate",
  method: "POST",
  path: "/api/v1/installments/contracts/:id/payments/allocate",
  ...read(COLLECT),
  params: IdParams,
  body: z.object({ amount: decimalIn("money", { min: 0 }) }),
  summary: "How a payment would be applied (IN3's dry run) and the three amount choices",
  response: z.object({ allocation: z.array(AllocationSchema), lateFee: Money, fee: Money, principal: Money, balance: Money, over: z.boolean(), choices: z.object({ nextDue: Money, allLate: Money, payoff: Money }) }),
});

export const installmentPaymentContract = defineRoute({
  id: "installments.payments.record",
  status: CREATED_OR_REPLAYED,
  method: "POST",
  path: "/api/v1/installments/contracts/:id/payments",
  ...money(COLLECT),
  params: IdParams,
  body: PaymentBody.extend({ channel: z.enum(["backoffice", "android"]).optional() }),
  summary: "Record a payment (IN3, IN19): oldest line first, the late fee before the payment",
  description: "More than the balance answers 422 (`amount`). Allowed after a licence lapse.",
  response: PaymentResultSchema,
});

export const installmentDownPaymentContract = defineRoute({
  id: "installments.contracts.downPayment",
  status: CREATED_OR_REPLAYED,
  method: "POST",
  path: "/api/v1/installments/contracts/:id/down-payment",
  ...money(COLLECT),
  params: IdParams,
  body: PaymentBody,
  summary: "Record the down payment (the contract's sale is made, the contract becomes current)",
  description: "The amount is the down payment, the fee paid with it and the security deposit, exactly.",
  response: PaymentResultSchema.extend({ saleId: IdSchema, saleNumber: z.string() }),
});

const PayoffSchema = z.object({ unpaid: Money, lateFees: Money, unearnedFee: Money, total: Money, rebates: z.array(z.object({ lineId: IdSchema, amount: Money })), currency: z.string() });

export const installmentPayoffQuoteContract = defineRoute({ id: "installments.payoff.quote", method: "GET", path: "/api/v1/installments/contracts/:id/payoff", ...read(COLLECT), params: IdParams, summary: "The amount that pays the contract off today (IN6)", response: PayoffSchema });

export const installmentPayoffContract = defineRoute({
  id: "installments.payoff.record",
  status: CREATED_OR_REPLAYED,
  method: "POST",
  path: "/api/v1/installments/contracts/:id/payoff",
  ...money(COLLECT),
  params: IdParams,
  body: PaymentBody,
  summary: "Record an early payoff of exactly the quote (IN6)",
  response: PaymentResultSchema,
});

const RescheduleBody = z.object({
  mode: z.enum(["same", "refinance"]),
  paymentCount: z.number().int().min(1).max(36).optional(),
  frequency: Frequency.optional(),
  firstDueOn: Day,
  planId: IdSchema.nullable().optional(),
  waiveLateFees: z.boolean().optional(),
  reason: z.string().trim().max(1000).optional(),
  signatureFileId: IdSchema.nullable().optional(),
  signedOnPaper: z.boolean().optional(),
});

export const installmentReschedulePreviewContract = defineRoute({
  id: "installments.reschedule.preview",
  method: "POST",
  path: "/api/v1/installments/contracts/:id/reschedule/preview",
  ...read(RESCHEDULE),
  params: IdParams,
  body: RescheduleBody,
  summary: "The new schedule a reschedule or refinance makes (IN5)",
  response: z.object({
    plan: z.object({ unpaidPrincipal: Money, unpaidFee: Money, lateFees: Money, waived: Money, refinanceFee: Money, lines: z.array(PlannedLineSchema), supersedes: z.array(IdSchema), newBalance: Money }),
    was: z.object({ count: z.number().int(), amount: Money, frequency: z.string() }),
    now: z.object({ count: z.number().int(), amount: Money, frequency: z.string() }),
    currency: z.string(),
  }),
});

export const installmentRescheduleContract = defineRoute({
  id: "installments.reschedule.commit",
  method: "POST",
  path: "/api/v1/installments/contracts/:id/reschedule",
  ...money(RESCHEDULE),
  params: IdParams,
  body: RescheduleBody.extend({ reason: z.string().trim().min(1).max(1000) }),
  summary: "Reschedule or refinance: the unpaid lines superseded (kept), new lines written",
  description: REFUSALS,
  response: InstallmentContractSchema,
});

export const installmentWaiveContract = defineRoute({
  id: "installments.contracts.waiveLateFee",
  method: "POST",
  path: "/api/v1/installments/contracts/:id/lines/:lineId/waive",
  ...write(RESCHEDULE),
  params: z.object({ id: IdSchema, lineId: IdSchema }),
  body: z.object({ reason: z.string().trim().max(500).nullable().optional() }),
  summary: "Waive one payment's late fee",
  response: InstallmentContractSchema,
});

export const installmentWriteOffContract = defineRoute({
  id: "installments.contracts.writeOff",
  method: "POST",
  path: "/api/v1/installments/contracts/:id/write-off",
  ...write(WRITE_OFF),
  params: IdParams,
  body: z.object({ reason: z.string().trim().min(1).max(500) }),
  summary: "Write a contract off: the balance to bad debts; a later payment is a recovery (IN7). Above the write-off approval amount (Settings > Accounting) it waits for a second person instead: the answer is { waitingForApproval: true, requestId, approvers }.",
  response: z.union([InstallmentContractSchema, z.object({ waitingForApproval: z.literal(true), requestId: IdSchema, approvers: z.number().int().min(0) })]),
});

export const installmentPaymentReverseContract = defineRoute({
  id: "installments.payments.reverse",
  method: "POST",
  path: "/api/v1/installments/contracts/:id/payments/:paymentId/reverse",
  ...write(WRITE_OFF),
  params: z.object({ id: IdSchema, paymentId: IdSchema }),
  body: z.object({ reason: z.string().trim().min(1).max(500) }),
  summary: "Reverse a recorded payment (P3A, D-669): its allocation undone, its journal mirrored, the row kept and marked",
  description:
    "Lines reopen, the late fees it paid are owed again and the contract's status is worked out again (a paid-off contract reopens; goods handed over and a deposit given back stay). A payoff that refunded the unearned fee charges it again. 409 for the down payment (it made the contract's sale), a deposit's movement, a payment that is not the latest one standing (reverse the later ones first), one whose lines were rescheduled since, or a contract written off since (a recovery is reversed on its own). Reversing one already reversed answers the contract.",
  response: InstallmentContractSchema,
});

export const installmentCancelContract = defineRoute({
  id: "installments.contracts.cancel",
  method: "POST",
  path: "/api/v1/installments/contracts/:id/cancel",
  ...write(APPROVE),
  params: IdParams,
  body: z.object({ reason: z.string().trim().min(1).max(500) }),
  summary: "Cancel a contract still waiting for its down payment (its goods' hold released)",
  response: InstallmentContractSchema,
});

export const installmentContractDocumentContract = defineRoute({
  id: "installments.contracts.documents.add",
  method: "POST",
  path: "/api/v1/installments/contracts/:id/documents",
  ...write(SELL),
  params: IdParams,
  body: z.object({ slot: z.string().trim().min(1).max(40), label: z.string().trim().min(1).max(80), fileId: IdSchema }),
  summary: "Add a document to a contract (a document can come later)",
  response: InstallmentContractSchema,
});

export const installmentCallContract = defineRoute({
  id: "installments.contracts.call",
  method: "POST",
  path: "/api/v1/installments/contracts/:id/calls",
  ...write(COLLECT),
  params: IdParams,
  body: z.object({ outcome: z.enum(["reached", "no_answer", "wrong_number", "promised", "refused"]), note: z.string().trim().max(1000).nullable().optional(), promisedOn: Day.nullable().optional(), promisedAmount: decimalIn("money", { gt: 0 }).nullable().optional() }),
  summary: "Log a call (IN11), a promise to pay with its day and amount",
  response: z.object({ ok: z.literal(true) }),
});

export const installmentNoteContract = defineRoute({ id: "installments.contracts.note", method: "POST", path: "/api/v1/installments/contracts/:id/notes", ...write(VIEW), params: IdParams, body: z.object({ note: z.string().trim().min(1).max(1000) }), summary: "A note on the contract's history", response: z.object({ ok: z.literal(true) }) });

export const installmentPaymentLinkContract = defineRoute({
  id: "installments.paymentLink.create",
  status: CREATED_OR_REPLAYED,
  method: "POST",
  path: "/api/v1/installments/contracts/:id/payment-link",
  ...write(COLLECT),
  params: IdParams,
  body: z.object({ choice: z.enum(["next_due", "all_late", "payoff", "other"]), amount: decimalIn("money", { gt: 0 }).nullable().optional(), sendBy: z.array(z.enum(["sms", "email"])).max(2).optional(), idempotencyKey: IdempotencyKey, expiresInMinutes: z.number().int().min(5).max(43200).nullable().optional() }),
  summary: "A payment link and QR for the contract (IN4); paid only when the provider confirms",
  description: "409 ONLINE_PAYMENTS_OFF when online payments are not available (\"Record the payment by hand instead\").",
  response: z.object({ request: LooseRecord.describe("The payment request (PaymentRequest): `payUrl` is the link and the QR's payload, `expiresAt` its end."), sent: z.array(z.object({ channel: z.enum(["sms", "email"]), ok: z.boolean() })) }),
});

export const installmentCollectionsContract = defineRoute({
  id: "installments.collections",
  method: "GET",
  path: "/api/v1/installments/collections",
  ...read(COLLECT),
  querystring: z.object({ search: z.string().max(120).optional(), locationId: IdSchema.optional(), planId: IdSchema.optional(), hasPromise: z.enum(["true", "false"]).optional().transform((value) => value === "true") }),
  summary: "The late contracts by lane (IN11): due this week, 1–7, 8–30, 31–90 days late, defaulted",
  response: z.object({
    items: z.array(
      z.object({
        id: IdSchema,
        number: z.string(),
        status: ContractStatus,
        lane: z.enum(["due_this_week", "late_1_7", "late_8_30", "late_31_90", "defaulted"]),
        customerId: IdSchema,
        customerName: z.string(),
        customerPhone: z.string().nullable(),
        daysLate: z.number().int(),
        lateAmount: Money,
        balance: Money,
        nextDueOn: Day.nullable(),
        paidCount: z.number().int(),
        paymentCount: z.number().int(),
        lastContact: z.object({ outcome: z.string(), at: InstantSchema }).nullable(),
        promise: z.object({ on: Day, amount: Money.nullable() }).nullable(),
        noAnswers: z.number().int(),
      }),
    ),
    lanes: z.record(z.string(), z.object({ count: z.number().int(), lateTotal: Money })),
    currency: z.string(),
  }),
});

export const installmentReceiptBlockContract = defineRoute({
  id: "installments.receiptBlock",
  method: "GET",
  path: "/api/v1/installments/sales/:saleId/receipt-block",
  ...read([VIEW, SELL]),
  params: z.object({ saleId: IdSchema }),
  summary: "The receipt's schedule block of a sale that started a contract (Messages I5); null for any other sale",
  response: z.object({ block: z.object({ text: z.string(), contractId: IdSchema, lines: z.array(z.object({ number: z.number().int(), dueOn: Day, amount: Money })) }).nullable() }),
});

// ── The portal (IN17) ───────────────────────────────────────────────────────────────────────────────────────────────

const PUBLIC = { auth: ["customer", "anonymous"] as const, exposure: "public" as const, tags: TAGS };
const Token = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/).describe("A staff-made link's token, or `session` for the signed-in customer.") });
const PortalRow = z.object({ id: IdSchema, number: z.string(), status: ContractStatus, goodsName: z.string(), productId: IdSchema.nullable(), balance: Money, nextDueOn: Day.nullable(), nextAmount: Money, daysLate: z.number().int() });

export const installmentPortalListContract = defineRoute({
  id: "installments.portal.list",
  method: "GET",
  path: "/api/v1/public/customers/:token/installments",
  ...PUBLIC,
  rateLimit: { action: "installments-portal:read", preset: "browse" },
  params: Token,
  summary: "The customer's own installment contracts (IN17)",
  response: z.union([z.object({ valid: z.literal(false) }), z.object({ valid: z.literal(true), currency: z.string(), open: z.array(PortalRow), closed: z.array(PortalRow) })]),
});

export const installmentPortalGetContract = defineRoute({
  id: "installments.portal.get",
  method: "GET",
  path: "/api/v1/public/customers/:token/installments/:id",
  ...PUBLIC,
  rateLimit: { action: "installments-portal:read", preset: "browse" },
  params: Token.extend({ id: IdSchema }),
  summary: "One of the customer's contracts, with the state of their last online payment (\"We are confirming your payment\")",
  response: z.union([
    z.object({ valid: z.literal(false) }),
    z.object({
      valid: z.literal(true),
      currency: z.string(),
      contract: z.object({ id: IdSchema, number: z.string(), status: ContractStatus, goodsName: z.string(), since: InstantSchema, balance: Money, paidCount: z.number().int(), paymentCount: z.number().int(), next: z.object({ dueOn: Day, amount: Money }).nullable(), payNow: Money, lines: z.array(ScheduleLineSchema) }),
      lastPayment: z.object({ id: IdSchema, state: z.enum(["waiting", "confirming", "done", "failed"]) }).nullable(),
    }),
  ]),
});

export const installmentPortalPayContract = defineRoute({
  id: "installments.portal.pay",
  method: "POST",
  path: "/api/v1/public/customers/:token/installments/:id/pay",
  ...PUBLIC,
  rateLimit: { action: "installments-portal:pay", preset: "strict" },
  params: Token.extend({ id: IdSchema }),
  body: z.object({ amount: decimalIn("money", { gt: 0 }).nullable().optional().describe("Up to the balance; none: the next payment.") }),
  summary: "Pay a contract online: a payment link for the customer (applied when the provider confirms)",
  response: z.union([z.object({ valid: z.literal(false) }), z.object({ valid: z.literal(true), payUrl: z.string(), requestId: IdSchema, amount: Money, currency: z.string(), expiresAt: InstantSchema })]),
});

export const INSTALLMENTS_CONTRACTS = [
  installmentPlanListContract,
  installmentPlanRulesContract,
  installmentPlanPreviewContract,
  installmentPlanGetContract,
  installmentPlanCreateContract,
  installmentPlanUpdateContract,
  installmentPlanStatusContract,
  installmentPlanDuplicateContract,
  installmentSettingsGetContract,
  installmentSettingsUpdateContract,
  installmentApplicationListContract,
  installmentApplicationGetContract,
  installmentApplicationCreateContract,
  installmentApplicationUpdateContract,
  installmentApplicationCheckContract,
  installmentApplicationDocumentContract,
  installmentApplicationDocumentRemoveContract,
  installmentApplicationSubmitContract,
  installmentApplicationApproveContract,
  installmentApplicationDeclineContract,
  installmentApplicationWithdrawContract,
  installmentApplicationSendBackContract,
  installmentContractListContract,
  installmentBadgesContract,
  installmentContractGetContract,
  installmentAllocateContract,
  installmentPaymentContract,
  installmentDownPaymentContract,
  installmentPayoffQuoteContract,
  installmentPayoffContract,
  installmentReschedulePreviewContract,
  installmentRescheduleContract,
  installmentWaiveContract,
  installmentWriteOffContract,
  installmentPaymentReverseContract,
  installmentCancelContract,
  installmentContractDocumentContract,
  installmentCallContract,
  installmentNoteContract,
  installmentPaymentLinkContract,
  installmentCollectionsContract,
  installmentReceiptBlockContract,
  installmentPortalListContract,
  installmentPortalGetContract,
  installmentPortalPayContract,
] as const;
