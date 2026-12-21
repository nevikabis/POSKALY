import * as z from "zod";
import { component } from "./components";
import { defineRoute } from "./route";
import { decimalIn, IdSchema, InstantSchema, listPage, listQuery, Money, Quantity } from "./common";

/**
 * Android v1 W13.T5 (needs-server jobs-module): service jobs at the till. A job is taken in for a
 * customer, moves forward through its stages (received, in progress, ready, collected) and is handed
 * back at pickup. Its money is ordinary sales, never written here:
 *
 * - With a deposit (or the whole price paid now, or nothing paid yet and the sale owing all): the till
 *   makes the sale first (`POST /api/v1/pos/sales` with `deposit`), then the job with that sale's id
 *   (`depositSaleId`). The balance is collected on that sale (`POST /api/v1/till/sales/:id/balance`).
 * - Without a sale: the job carries its price, and the sale made at pickup is recorded on it
 *   (`balanceSaleId`, PATCH).
 *
 * Who: a signed-in member at a browser till or a cashier switched in by PIN (TILL), by permission keys
 * only (`jobs.view`, `jobs.create`, `jobs.update`); there is no business-module switch. Jobs need the
 * connection: nothing here is queued offline. Texting the customer when a job is ready is not built.
 */

const TILL = ["member", "operator"] as const;

// CG3 W3-T5: eight stages (the till's four kept in order): received, diagnosing, awaiting_approval, waiting_parts, in_progress, ready, collected, cancelled.
export const SERVICE_JOB_STAGE_VALUES = ["received", "diagnosing", "awaiting_approval", "waiting_parts", "in_progress", "ready", "collected", "cancelled"] as const;

export const ServiceJobStageSchema = z.enum(SERVICE_JOB_STAGE_VALUES).describe("A job moves forward only (a revised quote is the one way back, to awaiting_approval): received, diagnosing, awaiting_approval, waiting_parts, in_progress, ready, collected; cancelled ends it.");

const ServiceJobSaleSchema = component(
  "ServiceJobSale",
  z.object({
    id: IdSchema,
    number: z.string(),
    total: Money,
    paid: Money.describe("Paid on the sale so far: the deposit, then the balance."),
    due: Money.describe("Still owed on the sale."),
    status: z.string().describe("The sale's status (`completed`, `voided`, …)."),
  }),
  "The sale a job is paid by.",
);

export const ServiceJobSchema = component(
  "ServiceJob",
  z.object({
    id: IdSchema,
    number: z.string().describe("J-000001: unique per business."),
    locationId: IdSchema.describe("The branch that took the job in."),
    stage: ServiceJobStageSchema,
    customer: z.object({ id: IdSchema, name: z.string(), phone: z.string().nullable() }),
    label: z.string().describe("The work, as the till shows it."),
    price: Money.describe("The work's price: the job's sale's total when it has one."),
    pickupAt: InstantSchema,
    notes: z.string().nullable(),
    depositSaleId: IdSchema.nullable().describe("The sale made when the job was taken in; its balance is collected on it."),
    balanceSaleId: IdSchema.nullable().describe("A job taken in without a sale: the sale that paid for it at pickup."),
    sale: ServiceJobSaleSchema.nullable().describe("The deposit sale, else the balance sale, else null."),
    paid: Money.describe("Paid toward the job so far."),
    balance: Money.describe("Still owed: the deposit sale's due; else 0 once a balance sale is recorded; else the price. A voided sale pays nothing."),
    createdBy: z.object({ id: z.string(), name: z.string() }).describe("Who took it in (the till shows them as the job's assignee)."),
    stageChangedAt: InstantSchema,
    collectedAt: InstantSchema.nullable(),
    createdAt: InstantSchema,
    updatedAt: InstantSchema,
  }),
  "A service job: the work a shop takes in for a customer and hands back at pickup.",
);

export const jobsListContract = defineRoute({
  id: "jobs.list",
  method: "GET",
  path: "/api/v1/jobs",
  auth: TILL,
  // The jobs are till work: the handler acts as the till's person, which needs pos.access as well (Round 1: the
  // Read-only preset holds jobs.view without it, and the shell's sweep found the route refusing it).
  permission: ["jobs.view", "pos.access"],
  permissionMode: "all",
  rateLimit: { action: "jobs:read", preset: "lenient" },
  tags: ["jobs"],
  summary: "Service jobs at the caller's branches, newest first",
  description:
    "Only the branches in the caller's scope. A paired till lists its own register's branch unless `locationId` names another in scope. `stage` keeps one stage; without it every stage is listed, collected ones too (`open=1` leaves them out). Each job carries its sale's paid and due as they stand now.",
  querystring: listQuery({
    locationId: IdSchema.optional(),
    stage: ServiceJobStageSchema.optional(),
    customerId: IdSchema.optional(),
    open: z.enum(["0", "1"]).optional().describe("`1`: only the jobs not yet collected."),
  }),
  response: listPage(ServiceJobSchema),
});

export const jobsCreateContract = defineRoute({
  id: "jobs.create",
  method: "POST",
  path: "/api/v1/jobs",
  auth: TILL,
  permission: "jobs.create",
  idempotency: "required",
  rateLimit: { action: "jobs:create", preset: "lenient" },
  tags: ["jobs"],
  summary: "Take in a service job (online only)",
  description:
    "Received, numbered J-000001 inside its transaction. A deposit is a sale made first (`POST /api/v1/pos/sales` with `deposit`, any amount paid, the whole price, or nothing): name it in `depositSaleId`; the job's price is that sale's total (a different `price` is 400), its customer the sale's (a different one is 400), its branch the job's. The sale must be completed, not on credit, and no other job's (409 otherwise). Without a sale, `price` is required and the balance is paid at pickup. " +
    "A paired till takes the job in at its register's branch (`locationId`, when sent, must be it); a browser till names `locationId`, a branch in scope. " +
    "The Idempotency-Key is required and kept on the job: the same key answers the same job with 200; a new job is 201. A retry with another key after a lost answer finds the job by its deposit sale and answers it with 200 too, so a paid deposit never makes two jobs.",
  status: [201, 200],
  body: z.object({
    locationId: IdSchema.optional(),
    customerId: IdSchema.optional().describe("Required without `depositSaleId`; with one, the sale's customer when the sale has one."),
    label: z.string().trim().min(1).max(200),
    price: decimalIn("money", { min: 0 }).optional(),
    pickupAt: InstantSchema,
    notes: z.string().max(1000).nullable().optional(),
    depositSaleId: IdSchema.nullable().optional(),
  }),
  response: z.object({ job: ServiceJobSchema }),
});

export const jobsUpdateContract = defineRoute({
  id: "jobs.update",
  method: "PATCH",
  path: "/api/v1/jobs/:id",
  auth: TILL,
  permission: "jobs.update",
  idempotency: "optional",
  rateLimit: { action: "jobs:update", preset: "lenient" },
  tags: ["jobs"],
  summary: "Move a job to a later stage, or change its work, price, pickup or notes (online only)",
  description:
    "`stage` moves forward only (409 JOB_STAGE_BACKWARD); the same stage again changes nothing. `collected` needs nothing owed (409 JOB_BALANCE_DUE): a job with a deposit sale is collected once that sale's balance is paid (`POST /api/v1/till/sales/:id/balance`); a job without one names, in the same call or before, the completed sale that paid for it at pickup (`balanceSaleId`: not voided, nothing due, the job's branch and customer, no other job's). A collected job changes no more (409 JOB_CLOSED). `price` changes only on a job without a sale (400 otherwise). Only a job at a branch in the caller's scope (404 otherwise).",
  params: z.object({ id: IdSchema }),
  body: z.object({
    stage: ServiceJobStageSchema.optional(),
    label: z.string().trim().min(1).max(200).optional(),
    price: decimalIn("money", { min: 0 }).optional(),
    pickupAt: InstantSchema.optional(),
    notes: z.string().max(1000).nullable().optional(),
    balanceSaleId: IdSchema.optional(),
  }),
  response: z.object({ job: ServiceJobSchema }),
});

// ── CG3 W3-T5 (G8.5 to G8.7, G2.8; design/SV.md SV14 to SV23): job cards and field service ──────────────────────────────
//
// The job card routes (`jobCards.*`) sit beside the till's three above, which keep working for the Android till. A person at a
// browser till, a back-office member or a technician on a paired device reads and writes them by the keys below; the plan
// feature `service_jobs` gates them (the join maps the ids `jobCards.` in `features.ts`). The customer's quote link and tracker
// (`jobCards.publicQuote`, `jobCards.publicAnswer`) are public: the token in the path is the whole credential.
//
//   jobs.view      the board, the table and a job   jobs.create  intake            jobs.update  stage, notes, photos, timers
//   jobs.manage    assign, lines, visits, cancel, settings, the report              jobs.quote   send a quote, record an answer
//   jobs.complete  hand over

export const JOB_PRIORITY_VALUES = ["normal", "high", "urgent"] as const;
const Priority = z.enum(JOB_PRIORITY_VALUES);
const Stage = ServiceJobStageSchema;
const QuoteState = z.enum(["draft", "sent", "viewed", "approved", "declined", "expired", "replaced"]);
const VisitState = z.enum(["planned", "on_site", "done", "missed", "cancelled"]);
const AttachmentTag = z.enum(["before", "fault", "after", "proof"]);
const Channel = z.enum(["sms", "email", "whatsapp"]);
const Token = z.string().regex(/^[A-Za-z0-9_-]{16,48}$/);
const JobParams = z.object({ id: IdSchema });

const SlaChipSchema = z.object({ kind: z.enum(["none", "left", "warning", "breached"]), hours: z.number().int().optional() });
const Ref = z.object({ id: IdSchema, name: z.string() });

const JobCardListItemSchema = component(
  "JobCardListItem",
  z.object({
    id: IdSchema,
    number: z.string(),
    title: z.string(),
    stage: Stage,
    priority: Priority,
    customer: z.object({ id: IdSchema, name: z.string(), phone: z.string().nullable() }),
    technician: Ref.nullable(),
    dueAt: InstantSchema.nullable(),
    sla: SlaChipSchema,
    overdue: z.boolean(),
    quoteTotal: Money,
    paid: Money,
    balance: Money,
    isField: z.boolean(),
    partsReady: z.number().int(),
    partsTotal: z.number().int(),
    outcome: z.enum(["repaired", "not_repaired"]).nullable(),
    quoteStatus: QuoteState.nullable(),
    locationId: IdSchema,
    updatedAt: InstantSchema,
  }),
  "A job on the board or in the table (CG3 W3-T5, SV14).",
);

const LineSchema = z.object({
  id: IdSchema,
  kind: z.enum(["part", "labour"]),
  productId: IdSchema.nullable(),
  variantId: IdSchema.nullable(),
  label: z.string(),
  qty: Quantity,
  unitPrice: Money,
  total: Money,
  afterApproval: z.boolean(),
  stock: z.enum(["reserved", "short", "none"]).describe("Parts: held for this job, short of stock, or a part that holds no stock."),
  short: Quantity,
});
const TimerSchema = z.object({ id: IdSchema, staffId: IdSchema, staffName: z.string(), startedAt: InstantSchema, endedAt: InstantSchema.nullable(), minutes: z.number().int().nullable(), note: z.string().nullable(), billed: z.boolean() });
const AttachmentSchema = z.object({ id: IdSchema, visitId: IdSchema.nullable(), tag: AttachmentTag, kind: z.enum(["image", "file"]), storageKey: z.string(), name: z.string(), size: z.number().int(), contentType: z.string().nullable(), addedAt: InstantSchema });
const VisitSchema = z.object({
  id: IdSchema,
  startsAt: InstantSchema,
  endsAt: InstantSchema,
  technician: Ref.nullable(),
  address: z.string().nullable(),
  note: z.string().nullable(),
  status: VisitState,
  checkedInAt: InstantSchema.nullable(),
  checkedOutAt: InstantSchema.nullable(),
  hasSignature: z.boolean(),
  notifiedAt: InstantSchema.nullable(),
});
const QuoteLine = z.object({ kind: z.enum(["part", "labour"]), label: z.string(), qty: Quantity, unitPrice: Money, total: Money });
const QuoteSchema = z.object({
  id: IdSchema,
  version: z.number().int(),
  status: QuoteState,
  token: z.string(),
  lines: z.array(QuoteLine),
  total: Money,
  validUntil: InstantSchema.nullable(),
  depositRequired: Money,
  note: z.string().nullable(),
  sentVia: z.array(z.string()),
  sentAt: InstantSchema.nullable(),
  viewedAt: InstantSchema.nullable(),
  answeredAt: InstantSchema.nullable(),
  answeredVia: z.string().nullable(),
  declineReason: z.string().nullable(),
  answerNote: z.string().nullable(),
  signerName: z.string().nullable(),
  hasSignature: z.boolean(),
});
const HistorySchema = z.object({ id: IdSchema, kind: z.string(), stage: Stage.nullable(), text: z.string(), actorName: z.string().nullable(), channel: z.string().nullable(), at: InstantSchema });

export const JobCardSchema = component(
  "JobCard",
  JobCardListItemSchema.extend({
    item: z.object({ name: z.string().nullable(), serial: z.string().nullable(), accessories: z.array(z.string()), condition: z.string().nullable(), productId: IdSchema.nullable(), originSaleId: IdSchema.nullable() }),
    complaint: z.string().nullable(),
    fault: z.string().nullable(),
    diagnosis: z.string().nullable(),
    notes: z.string().nullable(),
    address: z.string().nullable(),
    warrantyClaimId: IdSchema.nullable(),
    warrantyCovered: z.boolean().optional(),
    handoverTenders: z.array(z.enum(["cash", "card", "bkash", "nagad"])).optional(),
    lines: z.array(LineSchema),
    totals: z.object({ parts: Money, labour: Money, total: Money }),
    deposit: z.object({ amount: Money, receiptId: IdSchema.nullable() }),
    approvedTotal: Money.nullable(),
    needsRevisedQuote: z.boolean().describe("The lines now cost more than the customer approved: hand over needs a revised quote."),
    timers: z.array(TimerSchema),
    runningTimer: TimerSchema.nullable(),
    minutesLogged: z.number().int(),
    visits: z.array(VisitSchema),
    attachments: z.array(AttachmentSchema),
    quotes: z.array(QuoteSchema),
    history: z.array(HistorySchema),
    trackToken: z.string().nullable(),
    takenInAt: InstantSchema,
    takenInBy: Ref,
    handedOverAt: InstantSchema.nullable(),
    handoverSale: z.object({ id: IdSchema, number: z.string(), total: Money, due: Money }).nullable(),
    cancelReason: z.string().nullable(),
    cancelledAt: InstantSchema.nullable(),
    version: z.number().int(),
  }),
  "A job card: the item, the work, the money, the quotes and the history (CG3 W3-T5, SV16).",
);
const JobOut = z.object({ job: JobCardSchema });

const TILL_OR_MEMBER = ["member", "operator"] as const;
const CARD = (permission: string, action: string, preset: "browse" | "moderate" | "lenient" = "moderate") => ({ auth: TILL_OR_MEMBER, permission, rateLimit: { action, preset }, tags: ["jobs"] }) as const;

export const jobCardListContract = defineRoute({
  id: "jobCards.list",
  method: "GET",
  path: "/api/v1/job-cards",
  ...CARD("jobs.view", "jobcards:read", "browse"),
  querystring: listQuery({
    tab: z.enum(["open", "ready", "field", "closed"]).default("open"),
    search: z.string().trim().max(200).optional(),
    technicianId: IdSchema.optional(),
    priority: Priority.optional(),
    due: z.enum(["overdue", "today", "week"]).optional(),
    locationId: IdSchema.optional(),
    customerId: IdSchema.optional(),
    mine: z.enum(["0", "1"]).optional().describe("`1`: only the caller's own jobs (a technician's list)."),
  }),
  summary: "The board and the table: jobs of one tab with the counts for the header line",
  description: "Only the branches in the caller's scope. `open` is every job not collected or cancelled, `ready` the ones waiting to be collected, `field` the open jobs worked at the customer's place, `closed` collected and cancelled. Cursor `p<page>`.",
  response: listPage(JobCardListItemSchema, { total: z.number().int(), counts: z.object({ all: z.number().int(), open: z.number().int(), overdue: z.number().int(), ready: z.number().int(), field: z.number().int(), closed: z.number().int() }) }),
});

export const jobCardGetContract = defineRoute({
  id: "jobCards.get",
  method: "GET",
  path: "/api/v1/job-cards/:id",
  ...CARD("jobs.view", "jobcards:read", "browse"),
  params: JobParams,
  summary: "One job card with its lines, timers, visits, photos, quotes and history",
  response: JobOut,
});

const SoldRef = z.object({ saleId: IdSchema, saleLineId: IdSchema, productId: IdSchema, variantId: IdSchema.nullable().optional(), serial: z.string().max(120).nullable().optional() });

export const jobCardCreateContract = defineRoute({
  id: "jobCards.create",
  method: "POST",
  path: "/api/v1/job-cards",
  ...CARD("jobs.create", "jobcards:create", "lenient"),
  idempotency: "required",
  status: [201, 200],
  summary: "Take a job in (Received), due at intake plus the priority's service level",
  description: "The Idempotency-Key is kept on the job: the same key answers the same job with 200. `sold` names a unit sold here (its product, sale and serial fill the card); `openWarrantyClaim` opens today's warranty claim with the job. A deposit is a separate call (`jobCards.deposit`). 400 when neither a make and model nor a sold item is given.",
  body: z.object({
    locationId: IdSchema,
    customerId: IdSchema,
    itemName: z.string().trim().max(200).nullable().optional(),
    sold: SoldRef.nullable().optional(),
    serial: z.string().trim().max(120).nullable().optional(),
    accessories: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    condition: z.string().trim().max(2000).nullable().optional(),
    complaint: z.string().trim().min(1).max(2000),
    priority: Priority.optional(),
    dueAt: InstantSchema.nullable().optional(),
    technicianId: IdSchema.nullable().optional(),
    isField: z.boolean().optional(),
    address: z.string().trim().max(1000).nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
    openWarrantyClaim: z.boolean().optional(),
  }),
  response: JobOut,
});

export const jobCardEditContract = defineRoute({
  id: "jobCards.edit",
  method: "PATCH",
  path: "/api/v1/job-cards/:id",
  ...CARD("jobs.update", "jobcards:write"),
  idempotency: "optional",
  params: JobParams,
  summary: "Edit the card's text: item, serial, problem, fault, diagnosis, notes, priority, due time",
  description: "Changing the due time or priority needs `jobs.manage` too (403 otherwise). A collected or cancelled job changes no more (409).",
  body: z.object({
    itemName: z.string().trim().max(200).nullable().optional(),
    serial: z.string().trim().max(120).nullable().optional(),
    accessories: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    condition: z.string().trim().max(2000).nullable().optional(),
    complaint: z.string().trim().min(1).max(2000).optional(),
    fault: z.string().trim().max(2000).nullable().optional(),
    diagnosis: z.string().trim().max(2000).nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
    priority: Priority.optional(),
    dueAt: InstantSchema.optional(),
    address: z.string().trim().max(1000).nullable().optional(),
    isField: z.boolean().optional(),
  }),
  response: JobOut,
});

export const jobCardAssignContract = defineRoute({
  id: "jobCards.assign",
  method: "POST",
  path: "/api/v1/job-cards/:id/assign",
  ...CARD("jobs.manage", "jobcards:write"),
  idempotency: "optional",
  params: JobParams,
  summary: "Assign (or clear) the technician",
  body: z.object({ technicianId: IdSchema.nullable() }),
  response: JobOut,
});

export const jobCardMoveContract = defineRoute({
  id: "jobCards.move",
  method: "POST",
  path: "/api/v1/job-cards/:id/move",
  ...CARD("jobs.update", "jobcards:write"),
  idempotency: "optional",
  params: JobParams,
  summary: "Move a job to the next stage of the work (the board's drop, the stage buttons)",
  description: "Plain moves only: received to diagnosing or in progress, diagnosing to waiting for parts, in progress or ready, waiting for parts to in progress or ready, in progress to waiting for parts or ready. 409 with the reason otherwise (\"Needs the customer's answer\", \"Hand the job over to collect it\"). Received or diagnosing to in progress needs `skipQuote` (the price was agreed): the lines' total becomes the approved one. Into ready tells the customer unless `tellCustomer` is false.",
  body: z.object({ to: Stage, skipQuote: z.boolean().optional(), tellCustomer: z.boolean().optional() }),
  response: JobOut,
});

export const jobCardCancelContract = defineRoute({
  id: "jobCards.cancel",
  method: "POST",
  path: "/api/v1/job-cards/:id/cancel",
  ...CARD("jobs.manage", "jobcards:write"),
  idempotency: "optional",
  params: JobParams,
  summary: "Cancel a job with its reason",
  description: "Its holds on stock are released and a live quote closes. 409 once collected or handed over.",
  body: z.object({ reason: z.string().trim().min(1).max(500) }),
  response: JobOut,
});

export const jobCardDepositContract = defineRoute({
  id: "jobCards.deposit",
  method: "POST",
  path: "/api/v1/job-cards/:id/deposit",
  ...CARD("jobs.create", "jobcards:write"),
  idempotency: "required",
  params: JobParams,
  summary: "Take a deposit for the job (left as the customer's advance, applied at hand over)",
  description: "A customer receipt (needs `sales.receipt`). One deposit per job (409 for another).",
  body: z.object({
    amount: decimalIn("money", { gt: 0 }),
    method: z.string().trim().min(1).max(40),
    reference: z.string().trim().max(120).nullable().optional(),
    registerId: IdSchema.nullable().optional(),
    registerSessionId: IdSchema.nullable().optional(),
    registerSessionKey: z.string().max(80).nullable().optional(),
  }),
  response: JobOut,
});

const LineBody = z.object({
  kind: z.enum(["part", "labour"]),
  productId: IdSchema.nullable().optional(),
  variantId: IdSchema.nullable().optional(),
  label: z.string().trim().max(200).nullable().optional(),
  qty: decimalIn("quantity", { gt: 0 }).describe("Parts: units. Labour: hours."),
  unitPrice: decimalIn("money", { min: 0 }).nullable().optional().describe("Default: the product's price."),
});

export const jobCardLineAddContract = defineRoute({
  id: "jobCards.lineAdd",
  method: "POST",
  path: "/api/v1/job-cards/:id/lines",
  ...CARD("jobs.manage", "jobcards:write"),
  idempotency: "optional",
  params: JobParams,
  summary: "Add a part or a labour line",
  description: "A part is held on stock for the job (what the branch can promise); labour is hours at a rate or a service product. After the customer approved a quote, a line that raises the total makes `needsRevisedQuote` true.",
  body: LineBody,
  response: JobOut,
});

export const jobCardLineUpdateContract = defineRoute({
  id: "jobCards.lineUpdate",
  method: "PATCH",
  path: "/api/v1/job-cards/:id/lines/:lineId",
  ...CARD("jobs.manage", "jobcards:write"),
  idempotency: "optional",
  params: z.object({ id: IdSchema, lineId: IdSchema }),
  summary: "Change a line's quantity, price or label",
  body: z.object({ qty: decimalIn("quantity", { gt: 0 }).optional(), unitPrice: decimalIn("money", { min: 0 }).optional(), label: z.string().trim().min(1).max(200).optional() }),
  response: JobOut,
});

export const jobCardLineRemoveContract = defineRoute({
  id: "jobCards.lineRemove",
  method: "DELETE",
  path: "/api/v1/job-cards/:id/lines/:lineId",
  ...CARD("jobs.manage", "jobcards:write"),
  idempotency: "optional",
  params: z.object({ id: IdSchema, lineId: IdSchema }),
  summary: "Take a line off an open job (a sent quote keeps its own copy)",
  response: JobOut,
});

export const jobCardTimerStartContract = defineRoute({
  id: "jobCards.timerStart",
  method: "POST",
  path: "/api/v1/job-cards/:id/timers",
  ...CARD("jobs.update", "jobcards:write"),
  idempotency: "optional",
  params: JobParams,
  summary: "Start the caller's timer on the job (one running timer per person)",
  body: z.object({ note: z.string().trim().max(300).nullable().optional() }),
  response: JobOut,
});

export const jobCardTimerStopContract = defineRoute({
  id: "jobCards.timerStop",
  method: "POST",
  path: "/api/v1/job-cards/:id/timers/:timerId/stop",
  ...CARD("jobs.update", "jobcards:write"),
  idempotency: "optional",
  params: z.object({ id: IdSchema, timerId: IdSchema }),
  summary: "Stop a timer",
  response: JobOut,
});

export const jobCardTimerBillContract = defineRoute({
  id: "jobCards.timerBill",
  method: "POST",
  path: "/api/v1/job-cards/:id/timers/bill",
  ...CARD("jobs.manage", "jobcards:write"),
  idempotency: "optional",
  params: JobParams,
  summary: "Add the finished, unbilled time as one labour line (\"Add as labour\")",
  body: z.object({ rate: decimalIn("money", { min: 0 }), label: z.string().trim().max(200).nullable().optional() }),
  response: JobOut,
});

export const jobCardAttachmentAddContract = defineRoute({
  id: "jobCards.attachmentAdd",
  method: "POST",
  path: "/api/v1/job-cards/:id/attachments",
  ...CARD("jobs.update", "jobcards:write"),
  idempotency: "optional",
  params: JobParams,
  summary: "Record a photo or file the page already uploaded",
  body: z.object({ tag: AttachmentTag, storageKey: z.string().trim().min(1).max(500), name: z.string().trim().min(1).max(200), size: z.number().int().min(0).max(100_000_000), contentType: z.string().max(120).nullable().optional(), visitId: IdSchema.nullable().optional() }),
  response: JobOut,
});

export const jobCardVisitPlanContract = defineRoute({
  id: "jobCards.visitPlan",
  method: "POST",
  path: "/api/v1/job-cards/:id/visits",
  ...CARD("jobs.manage", "jobcards:write"),
  idempotency: "optional",
  params: JobParams,
  summary: "Plan a field visit",
  description: "`clash` is true when the technician has another visit in that window (allowed; the screen warns). `tellCustomer` tells the customer the window after the write: by text and email with the notice catalogue's words, and on WhatsApp and Telegram through the \"Field visit planned\" notice; cancelling a visit the customer was told of sends \"Field visit cancelled\" (P3D, D-672).",
  body: z.object({ startsAt: InstantSchema, endsAt: InstantSchema, technicianId: IdSchema.nullable().optional(), address: z.string().trim().max(1000).nullable().optional(), note: z.string().trim().max(1000).nullable().optional(), tellCustomer: z.boolean().optional() }),
  response: z.object({ job: JobCardSchema, clash: z.boolean() }),
});

export const jobCardVisitBusyContract = defineRoute({
  id: "jobCards.visitBusy",
  method: "GET",
  path: "/api/v1/job-cards/technician-busy",
  ...CARD("jobs.manage", "jobcards:read", "browse"),
  querystring: z.object({ technicianId: IdSchema, from: InstantSchema, to: InstantSchema }),
  summary: "A technician's planned visits in a window (\"Free\" or \"Busy 10:00-12:00\")",
  response: z.object({ items: z.array(z.object({ startsAt: InstantSchema, endsAt: InstantSchema, jobId: IdSchema })) }),
});

export const jobCardVisitCheckInContract = defineRoute({
  id: "jobCards.visitCheckIn",
  method: "POST",
  path: "/api/v1/job-cards/:id/visits/:visitId/check-in",
  ...CARD("jobs.update", "jobcards:write"),
  idempotency: "optional",
  params: z.object({ id: IdSchema, visitId: IdSchema }),
  summary: "Check in on site (location only when the technician sends it)",
  body: z.object({ lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional() }),
  response: JobOut,
});

export const jobCardVisitCheckOutContract = defineRoute({
  id: "jobCards.visitCheckOut",
  method: "POST",
  path: "/api/v1/job-cards/:id/visits/:visitId/check-out",
  ...CARD("jobs.update", "jobcards:write"),
  idempotency: "optional",
  params: z.object({ id: IdSchema, visitId: IdSchema }),
  summary: "Check out of a visit, with the customer's signature when taken",
  body: z.object({ signaturePng: z.string().max(400_000).nullable().optional(), signerName: z.string().trim().max(160).nullable().optional() }),
  response: JobOut,
});

export const jobCardVisitCancelContract = defineRoute({
  id: "jobCards.visitCancel",
  method: "POST",
  path: "/api/v1/job-cards/:id/visits/:visitId/cancel",
  ...CARD("jobs.manage", "jobcards:write"),
  idempotency: "optional",
  params: z.object({ id: IdSchema, visitId: IdSchema }),
  summary: "Cancel a planned or missed visit",
  response: JobOut,
});

export const jobCardQuoteSendContract = defineRoute({
  id: "jobCards.quoteSend",
  method: "POST",
  path: "/api/v1/job-cards/:id/quote",
  ...CARD("jobs.quote", "jobcards:write"),
  idempotency: "optional",
  params: JobParams,
  summary: "Send a quote: a new version of the lines with a link; the job waits for the answer",
  description: "The live quote (if any) becomes Replaced. 409 \"Add parts or labour first\" without lines. `validUntil` defaults to the shop's validity (Job settings). `channels` are the ones the customer is told by; the link is always returned, so staff can copy it.",
  body: z.object({ validUntil: InstantSchema.nullable().optional(), depositRequired: decimalIn("money", { min: 0 }).nullable().optional(), note: z.string().trim().max(1000).nullable().optional(), channels: z.array(Channel).max(3).optional() }),
  response: z.object({ job: JobCardSchema, quoteId: IdSchema, token: z.string(), link: z.string(), delivered: z.array(Channel) }),
});

export const jobCardQuoteAnswerContract = defineRoute({
  id: "jobCards.quoteAnswer",
  method: "POST",
  path: "/api/v1/job-cards/:id/quote/answer",
  ...CARD("jobs.quote", "jobcards:write"),
  idempotency: "optional",
  params: JobParams,
  summary: "Record the customer's answer given in person or by phone",
  description: "Approved in person needs the signature; by phone needs `note` (who and when). Approved: waiting for parts when a part is short, else in progress. Declined: the job goes to Ready marked not repaired; `chargeCheckFee` leaves the shop's check fee as its only line.",
  body: z.object({
    answer: z.enum(["approved", "declined"]),
    via: z.enum(["in_person", "phone"]),
    signaturePng: z.string().max(400_000).nullable().optional(),
    signerName: z.string().trim().max(160).nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
    reason: z.enum(["too_expensive", "will_not_repair", "other"]).nullable().optional(),
    chargeCheckFee: z.boolean().optional(),
  }),
  response: JobOut,
});

export const jobCardHandoverContract = defineRoute({
  id: "jobCards.handover",
  method: "POST",
  path: "/api/v1/job-cards/:id/handover",
  ...CARD("jobs.complete", "jobcards:write"),
  idempotency: "required",
  params: JobParams,
  summary: "Hand over: one sale from the lines, the deposit applied, the parts leave stock once",
  description: "The job must be Ready (409 otherwise) and, after an approved quote, not above its total (409: send a revised quote). The sale's key is the job's, so a retry finds it. Nothing left to pay: the job is Collected and `job.completed` goes out. Otherwise the sale is on the customer's account, `collected` is false and the job stays Ready until it is paid (`jobCards.settle`). A part short of stock refuses unless the caller holds `inventory.sell_negative`.",
  body: z.object({
    coveredByWarranty: z.boolean().optional(),
    payment: z.object({ kind: z.enum(["cash", "card", "bkash", "nagad"]), amount: decimalIn("money", { gt: 0 }), reference: z.string().trim().max(120).optional() }).optional(),
    warrantyDays: z.number().int().min(0).max(3650).nullable().optional(), signaturePng: z.string().max(400_000).nullable().optional(), signerName: z.string().trim().max(160).nullable().optional(), note: z.string().trim().max(1000).nullable().optional() }),
  response: z.object({ job: JobCardSchema, sale: z.object({ id: IdSchema, number: z.string(), total: Money, due: Money }).nullable(), collected: z.boolean(), replayed: z.boolean() }),
});

export const jobCardSettleContract = defineRoute({
  id: "jobCards.settle",
  method: "POST",
  path: "/api/v1/job-cards/:id/settle",
  ...CARD("jobs.complete", "jobcards:write"),
  idempotency: "optional",
  params: JobParams,
  summary: "Collect a handed-over job whose sale has been paid",
  response: JobOut,
});

export const jobCardLookupContract = defineRoute({
  id: "jobCards.lookupItem",
  method: "GET",
  path: "/api/v1/job-cards/lookup-item",
  ...CARD("jobs.create", "jobcards:read", "browse"),
  querystring: z.object({ q: z.string().trim().min(3).max(120) }),
  summary: "Find a sold item by serial, IMEI or sale number, with its warranty",
  response: z.object({
    items: z.array(z.object({ saleId: IdSchema, saleNumber: z.string(), saleLineId: IdSchema, soldAt: z.string(), customer: z.object({ id: IdSchema.nullable(), name: z.string().nullable() }), productId: IdSchema, variantId: IdSchema.nullable(), name: z.string(), serial: z.string().nullable(), warrantyUntil: z.string().nullable(), inWarranty: z.boolean(), daysLeft: z.number().int().nullable(), openClaim: z.object({ id: IdSchema, number: z.string() }).nullable() })),
  }),
});

const SettingsShape = z.object({
  normalHours: z.number().int().min(1).max(2160),
  highHours: z.number().int().min(1).max(2160),
  urgentHours: z.number().int().min(1).max(2160),
  quoteValidDays: z.number().int().min(1).max(365),
  checkFee: Money,
  onlineApproval: z.boolean(),
  askSignature: z.boolean(),
  defaultWarrantyDays: z.number().int().min(0).max(3650),
  terms: z.string().nullable(),
  printQr: z.boolean(),
});

export const jobSettingsGetContract = defineRoute({
  id: "jobCards.settingsGet",
  method: "GET",
  path: "/api/v1/job-cards/settings",
  ...CARD("jobs.view", "jobcards:read", "browse"),
  summary: "The shop's job defaults (service levels, quotes, hand over, intake slip)",
  response: SettingsShape,
});

export const jobSettingsUpdateContract = defineRoute({
  id: "jobCards.settingsUpdate",
  method: "PUT",
  path: "/api/v1/job-cards/settings",
  ...CARD("jobs.manage", "jobcards:write"),
  idempotency: "optional",
  summary: "Change the job defaults",
  body: z.object({
    normalHours: z.number().int().min(1).max(2160).optional(),
    highHours: z.number().int().min(1).max(2160).optional(),
    urgentHours: z.number().int().min(1).max(2160).optional(),
    quoteValidDays: z.number().int().min(1).max(365).optional(),
    checkFee: decimalIn("money", { min: 0 }).optional(),
    onlineApproval: z.boolean().optional(),
    askSignature: z.boolean().optional(),
    defaultWarrantyDays: z.number().int().min(0).max(3650).optional(),
    terms: z.string().trim().max(4000).nullable().optional(),
    printQr: z.boolean().optional(),
  }),
  response: SettingsShape,
});

export const jobReportContract = defineRoute({
  id: "jobCards.report",
  method: "GET",
  path: "/api/v1/job-cards/report",
  ...CARD("jobs.manage", "jobcards:read", "browse"),
  querystring: z.object({ from: InstantSchema, to: InstantSchema, locationId: IdSchema.optional(), technicianId: IdSchema.optional(), priority: Priority.optional() }),
  summary: "Service levels met, turnaround and each technician's work for jobs collected in a period",
  response: z.object({
    closed: z.number().int(),
    onTime: z.number().int(),
    onTimePercent: z.number().nullable(),
    breached: z.number().int(),
    averageTurnaroundDays: z.number().nullable(),
    serviceLevelDays: z.number().describe("The normal priority's service level in days: the target line."),
    weeks: z.array(z.object({ weekStart: z.string(), closed: z.number().int(), averageDays: z.number() })),
    technicians: z.array(z.object({ technicianId: IdSchema.nullable(), name: z.string(), jobs: z.number().int(), onTimePercent: z.number().nullable(), averageTurnaroundDays: z.number().nullable(), hoursLogged: z.number(), labour: Money, parts: Money, commission: Money.nullable() })),
  }),
});

const PublicQuoteSchema = z.object({
  state: z.enum(["ok", "expired", "replaced", "not_found"]),
  shop: z.object({ name: z.string(), phone: z.string().nullable(), email: z.string().nullable() }),
  job: z.object({ number: z.string(), item: z.string().nullable(), serial: z.string().nullable(), stage: Stage, outcome: z.string().nullable(), collectedAt: InstantSchema.nullable() }),
  quote: z
    .object({
      version: z.number().int(),
      status: z.string(),
      total: Money,
      lines: z.array(QuoteLine),
      depositRequired: Money,
      validUntil: InstantSchema.nullable(),
      note: z.string().nullable(),
      answeredAt: InstantSchema.nullable(),
      answeredVia: z.string().nullable(),
      canAnswer: z.boolean(),
      photos: z.number().int(),
    })
    .nullable(),
  deposit: z.object({ payUrl: z.string().nullable(), paid: z.boolean() }).describe("An approved quote's deposit: the PayMate link while it is to pay, and whether it is paid."),
  steps: z.array(z.object({ id: z.string(), label: z.string(), state: z.enum(["done", "current", "later"]) })),
  found: z.string().nullable(),
  newerToken: z.string().nullable(),
});

const PUBLIC = {
  auth: ["anonymous"] as const,
  exposure: "public" as const,
  headers: [{ name: "X-Tenant-Handle", required: true, description: "The business whose job it is (the page's handle)." }] as const,
  tags: ["jobs", "customer-portal"] as const,
};

export const jobQuotePublicContract = defineRoute({
  id: "jobCards.publicQuote",
  method: "GET",
  path: "/api/v1/public/job-quotes/:token",
  ...PUBLIC,
  rateLimit: { action: "jobcards:public-read", preset: "lenient" },
  params: z.object({ token: Token }),
  summary: "The customer's quote and tracker (SV21)",
  description: "The token is a quote's or the job's tracker link. The first read of a sent quote marks it Viewed; one past its valid-until date reads Expired. The tracker ends 30 days after collection (`state: expired`). No other customer data leaves; a token that opens nothing answers `state: not_found`.",
  response: PublicQuoteSchema,
});

export const jobQuoteAnswerPublicContract = defineRoute({
  id: "jobCards.publicAnswer",
  method: "POST",
  path: "/api/v1/public/job-quotes/:token/answer",
  ...PUBLIC,
  rateLimit: { action: "jobcards:public-answer", preset: "moderate" },
  params: z.object({ token: Token }),
  summary: "The customer approves (with a signature and full name) or declines the quote",
  description: "409 when the shop takes answers in person or by phone only, the quote expired or was replaced, or it was answered already. Approving needs `signaturePng` and `signerName`.",
  body: z.object({ answer: z.enum(["approved", "declined"]), signaturePng: z.string().max(400_000).nullable().optional(), signerName: z.string().trim().max(160).nullable().optional(), reason: z.enum(["too_expensive", "will_not_repair", "other"]).nullable().optional() }),
  response: PublicQuoteSchema,
});

export const JOB_CARD_CONTRACTS = [
  jobCardListContract,
  jobCardGetContract,
  jobCardCreateContract,
  jobCardEditContract,
  jobCardAssignContract,
  jobCardMoveContract,
  jobCardCancelContract,
  jobCardDepositContract,
  jobCardLineAddContract,
  jobCardLineUpdateContract,
  jobCardLineRemoveContract,
  jobCardTimerStartContract,
  jobCardTimerStopContract,
  jobCardTimerBillContract,
  jobCardAttachmentAddContract,
  jobCardVisitPlanContract,
  jobCardVisitBusyContract,
  jobCardVisitCheckInContract,
  jobCardVisitCheckOutContract,
  jobCardVisitCancelContract,
  jobCardQuoteSendContract,
  jobCardQuoteAnswerContract,
  jobCardHandoverContract,
  jobCardSettleContract,
  jobCardLookupContract,
  jobSettingsGetContract,
  jobSettingsUpdateContract,
  jobReportContract,
  jobQuotePublicContract,
  jobQuoteAnswerPublicContract,
] as const;
