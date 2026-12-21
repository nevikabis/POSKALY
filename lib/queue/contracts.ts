import * as z from "zod";
import { component } from "@/lib/port-shims/contracts";
import { defineRoute } from "@/lib/port-shims/contracts";
import { IdSchema, InstantSchema } from "@/lib/port-shims/contracts";

/**
 * CG3 W4-T8 (G10.2; OPS-D4 to OPS-D7): the queue. Services: packages/core/src/queue/*. Plan feature `queue_tickets`
 * (the join maps `queue.`); permissions `queue.manage` (set-up) and `queue.operate` (the counter console).
 *
 * - **Set-up** (`/api/v1/queue/settings…`, `/queue/services`, `/queue/counters`): a branch's settings, its services (a
 *   letter each) and counters. `queue.manage`; a branch outside the member's scope is not found.
 * - **The counter console** (`/api/v1/queue/counters/:id/…`, `/queue/tickets/:id/…`): open or close a counter, call next,
 *   recall, no-show, transfer, and issue a ticket for someone at the counter. `queue.operate`.
 * - **The public side** (`/api/v1/public/queue/…`, the business by `X-Tenant-Handle`): the services a customer can take a
 *   number for, taking one (a kiosk or the phone page), and the customer's own ticket by its secret (live status, leave).
 * - **The board** (`GET /api/v1/queue/board`): the paired queue board's own read; the branch comes from its device row.
 *   Calls reach it as `queue.called` events on its own `device:` channel (the events stream), and it reads again every
 *   15 seconds in any case.
 */

const TAGS = ["queue"] as const;
const MEMBER = ["member"] as const;
const MANAGE = { auth: MEMBER, permission: "queue.manage", rateLimit: { action: "queue:manage", preset: "moderate" as const }, tags: TAGS } as const;
const OPERATE = { auth: MEMBER, permission: "queue.operate", rateLimit: { action: "queue:operate", preset: "browse" as const }, tags: TAGS } as const;
const PUBLIC = { auth: ["anonymous"] as const, exposure: "public" as const, tags: ["queue-public"] as const };
const HANDLE = [{ name: "X-Tenant-Handle", required: true, description: "The business whose queue this is." }];
const IdParams = z.object({ id: IdSchema });

const TicketStatus = z.enum(["waiting", "called", "serving", "served", "no_show", "transferred", "left"]);
const ServiceStatus = z.enum(["active", "paused", "archived"]);
const CounterStatus = z.enum(["open", "closed", "archived"]);
const Clock = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, "A time as HH:MM");

export const QueueSettingsSchema = z.object({
  locationId: IdSchema,
  resetAt: Clock.describe("Numbers start again each day at this local time."),
  askPhone: z.boolean().describe("Ask for a phone number to text the customer."),
  printTickets: z.boolean(),
  printerId: IdSchema.nullable(),
  ticketHeader: z.string(),
  ticketFooter: z.string(),
  speakNumbers: z.boolean().describe("The board says the number out loud."),
  voiceLanguage: z.string().nullable(),
  noShowMinutes: z.number().int().describe("A called ticket nobody came for is a no-show after this many minutes."),
  maxRecalls: z.number().int().describe("Recall at most this many times."),
});

export const QueueServiceSchema = z.object({
  id: IdSchema,
  locationId: IdSchema,
  letter: z.string().length(1),
  name: z.string(),
  avgMinutes: z.number().int(),
  colour: z.string().nullable(),
  note: z.string().nullable(),
  status: ServiceStatus,
  position: z.number().int(),
});

export const QueueCounterSchema = z.object({
  id: IdSchema,
  locationId: IdSchema,
  name: z.string(),
  boardLabel: z.string(),
  serviceIds: z.array(IdSchema).describe("The services it takes; empty: all of the branch's."),
  status: CounterStatus,
  staffId: IdSchema.nullable().describe("Who is at the counter now."),
});

export const QueueSetupSchema = component(
  "QueueSetup",
  z.object({ settings: QueueSettingsSchema, services: z.array(QueueServiceSchema), counters: z.array(QueueCounterSchema) }),
  "CG3 W4-T8: a branch's queue set-up (OPS-D4).",
);

export const QueueTicketSchema = component(
  "QueueTicket",
  z.object({
    id: IdSchema,
    label: z.string().describe("What the customer holds: \"A-042\"."),
    serviceId: IdSchema,
    serviceName: z.string(),
    letter: z.string(),
    status: TicketStatus,
    source: z.enum(["kiosk", "page", "counter"]),
    phoneEnding: z.string().nullable().describe("The last digits of the phone given, never the whole number."),
    issuedAt: InstantSchema,
    calledAt: InstantSchema.nullable(),
    waitedMinutes: z.number().int(),
    recalls: z.number().int(),
    counterId: IdSchema.nullable(),
    counterLabel: z.string().nullable(),
    transferred: z.boolean(),
    customerName: z.string().nullable().describe("CLN-B (D-942): who holds it: the customer named at the desk or by the appointment, or a name typed; null for none. Staff only (the public board shows numbers)."),
    customerId: IdSchema.nullable(),
  }),
  "CG3 W4-T8: a ticket as the counter console reads it (OPS-D6).",
);

// ── Set-up ───────────────────────────────────────────────────────────────────

const SettingsBody = z.object({
  resetAt: Clock.optional(),
  askPhone: z.boolean().optional(),
  printTickets: z.boolean().optional(),
  printerId: IdSchema.nullable().optional(),
  ticketHeader: z.string().trim().max(200).optional(),
  ticketFooter: z.string().trim().max(200).optional(),
  speakNumbers: z.boolean().optional(),
  voiceLanguage: z.string().trim().max(16).nullable().optional(),
  noShowMinutes: z.number().int().min(1).max(120).optional(),
  maxRecalls: z.number().int().min(0).max(10).optional(),
});

export const queueSetupGetContract = defineRoute({
  ...MANAGE,
  id: "queue.setup.get",
  method: "GET",
  path: "/api/v1/queue/setup",
  rateLimit: { action: "queue:read", preset: "browse" },
  querystring: z.object({ locationId: IdSchema }),
  summary: "A branch's queue settings, services and counters",
  response: QueueSetupSchema,
});

export const queueSettingsUpdateContract = defineRoute({
  ...MANAGE,
  id: "queue.settings.update",
  method: "PUT",
  path: "/api/v1/queue/settings",
  body: SettingsBody.extend({ locationId: IdSchema }),
  summary: "Change a branch's queue settings",
  description: "Only the fields sent change. 400 for a time that is not HH:MM or minutes outside the range.",
  response: QueueSettingsSchema,
});

export const queueServiceCreateContract = defineRoute({
  ...MANAGE,
  id: "queue.services.create",
  method: "POST",
  path: "/api/v1/queue/services",
  status: 201,
  body: z.object({
    locationId: IdSchema,
    letter: z.string().trim().length(1),
    name: z.string().trim().min(1).max(80),
    avgMinutes: z.number().int().min(1).max(240).optional(),
    colour: z.string().trim().max(16).nullable().optional(),
    note: z.string().trim().max(160).nullable().optional(),
  }),
  summary: "Add a queue service",
  description: "One letter a branch (409 \"Letter B is used by Accounts\"); at most 26 services.",
  response: QueueServiceSchema,
});

export const queueServiceUpdateContract = defineRoute({
  ...MANAGE,
  id: "queue.services.update",
  method: "PATCH",
  path: "/api/v1/queue/services/:id",
  params: IdParams,
  body: z.object({
    letter: z.string().trim().length(1).optional(),
    name: z.string().trim().min(1).max(80).optional(),
    avgMinutes: z.number().int().min(1).max(240).optional(),
    colour: z.string().trim().max(16).nullable().optional(),
    note: z.string().trim().max(160).nullable().optional(),
    status: ServiceStatus.optional().describe("`paused`: no new tickets; `archived`: gone from the lists."),
  }),
  summary: "Change, pause or archive a queue service",
  response: QueueServiceSchema,
});

export const queueCounterCreateContract = defineRoute({
  ...MANAGE,
  id: "queue.counters.create",
  method: "POST",
  path: "/api/v1/queue/counters",
  status: 201,
  body: z.object({ locationId: IdSchema, name: z.string().trim().min(1).max(80), boardLabel: z.string().trim().min(1).max(8), serviceIds: z.array(IdSchema).max(26).optional() }),
  summary: "Add a counter",
  description: "A new counter is closed. At most 40 counters a branch.",
  response: QueueCounterSchema,
});

export const queueCounterUpdateContract = defineRoute({
  ...MANAGE,
  id: "queue.counters.update",
  method: "PATCH",
  path: "/api/v1/queue/counters/:id",
  params: IdParams,
  body: z.object({ name: z.string().trim().min(1).max(80).optional(), boardLabel: z.string().trim().min(1).max(8).optional(), serviceIds: z.array(IdSchema).max(26).optional(), status: CounterStatus.optional() }),
  summary: "Change or archive a counter",
  response: QueueCounterSchema,
});

// ── The counter console ──────────────────────────────────────────────────────

export const QueueConsoleSchema = component(
  "QueueConsole",
  z.object({
    counter: QueueCounterSchema,
    current: QueueTicketSchema.nullable().describe("Now serving: the ticket called and not yet finished."),
    byService: z.array(z.object({ serviceId: IdSchema, letter: z.string(), name: z.string(), waiting: z.number().int(), longestWaitMinutes: z.number().int(), long: z.boolean().describe("Past twice the service's average."), })),
    next: z.array(QueueTicketSchema).describe("The next five waiting tickets."),
    stats: z.object({ servedToday: z.number().int(), averageWaitMinutes: z.number().int() }),
  }),
  "CG3 W4-T8: the counter console's one read (OPS-D6).",
);

export const queueConsoleContract = defineRoute({
  ...OPERATE,
  id: "queue.console.read",
  method: "GET",
  path: "/api/v1/queue/counters/:id/console",
  params: IdParams,
  summary: "The counter console: now serving, who waits, the next five",
  response: QueueConsoleSchema,
});

export const queueOptionsContract = defineRoute({
  ...OPERATE,
  id: "queue.options.get",
  method: "GET",
  path: "/api/v1/queue/options",
  querystring: z.object({ locationId: IdSchema }),
  summary: "A branch's counters and services, for the counter console's pickers",
  description: "What `queue.operate` needs without the set-up's settings: the live counters and services of one branch.",
  response: z.object({ counters: z.array(QueueCounterSchema), services: z.array(QueueServiceSchema) }),
});

export const queueCounterOpenContract = defineRoute({
  ...OPERATE,
  id: "queue.counters.open",
  method: "POST",
  path: "/api/v1/queue/counters/:id/open",
  params: IdParams,
  summary: "Open a counter (the member takes it)",
  response: QueueCounterSchema,
});

export const queueCounterCloseContract = defineRoute({
  ...OPERATE,
  id: "queue.counters.close",
  method: "POST",
  path: "/api/v1/queue/counters/:id/close",
  params: IdParams,
  summary: "Close a counter",
  response: QueueCounterSchema,
});

export const queueCallNextContract = defineRoute({
  ...OPERATE,
  id: "queue.tickets.callNext",
  method: "POST",
  path: "/api/v1/queue/counters/:id/call-next",
  params: IdParams,
  summary: "Finish the current ticket and call the next",
  description:
    "The counter's current ticket is marked served, then the oldest waiting ticket of the counter's services is called. Two counters calling together never get the same ticket. `called` is null when nobody waits. 409 QUEUE_COUNTER_CLOSED for a closed counter.",
  response: z.object({ called: QueueTicketSchema.nullable(), served: QueueTicketSchema.nullable() }),
});

export const queueRecallContract = defineRoute({
  ...OPERATE,
  id: "queue.tickets.recall",
  method: "POST",
  path: "/api/v1/queue/tickets/:id/recall",
  params: IdParams,
  summary: "Call a ticket again",
  description: "At most the branch's recall limit (409 QUEUE_RECALL_LIMIT).",
  response: QueueTicketSchema,
});

export const queueNoShowContract = defineRoute({
  ...OPERATE,
  id: "queue.tickets.noShow",
  method: "POST",
  path: "/api/v1/queue/tickets/:id/no-show",
  params: IdParams,
  summary: "Mark a called ticket as a no-show",
  response: QueueTicketSchema,
});

export const queueTransferContract = defineRoute({
  ...OPERATE,
  id: "queue.tickets.transfer",
  method: "POST",
  path: "/api/v1/queue/tickets/:id/transfer",
  params: IdParams,
  body: z.object({ serviceId: IdSchema }),
  summary: "Move a ticket to another service",
  description: "The ticket keeps its number and takes the head of the other service's waiting list.",
  response: QueueTicketSchema,
});

const IssuedSchema = z.object({
  token: z.string().describe("The ticket's secret, for the customer's phone page."),
  ticket: z.object({
    token: z.string(),
    label: z.string(),
    serviceName: z.string(),
    status: TicketStatus,
    ahead: z.number().int(),
    estimateMinutes: z.number().int(),
    counterLabel: z.string().nullable(),
    branchName: z.string(),
  }),
  print: z.object({ header: z.string(), footer: z.string(), label: z.string(), serviceName: z.string(), branchName: z.string(), issuedAt: InstantSchema, print: z.boolean() }),
  customerName: z.string().nullable().optional().describe("CLN-B (D-942): the patient the desk named (staff issue only)."),
});

export const queueIssueStaffContract = defineRoute({
  ...OPERATE,
  id: "queue.tickets.issue",
  method: "POST",
  path: "/api/v1/queue/tickets",
  status: 201,
  body: z.object({
    locationId: IdSchema,
    serviceId: IdSchema,
    phone: z.string().trim().max(32).nullable().optional().describe("None typed: a picked customer's own phone."),
    customerId: IdSchema.nullable().optional().describe("CLN-B (D-942): the customer the number is for (optional); the console names them and a serial texts their phone."),
    name: z.string().trim().max(120).nullable().optional().describe("CLN-B (D-942): a name typed for someone who is not a customer (ignored with `customerId`)."),
  }),
  summary: "Give a ticket to someone at the counter",
  response: IssuedSchema,
});

// ── The public side ──────────────────────────────────────────────────────────

export const queueChoicesContract = defineRoute({
  ...PUBLIC,
  id: "queue.public.choices",
  method: "GET",
  path: "/api/v1/public/queue/choices",
  headers: HANDLE,
  rateLimit: { action: "queue-public:read", preset: "lenient" },
  querystring: z.object({ locationId: IdSchema }),
  summary: "What a customer can take a number for",
  description: "Each live service with how many wait and about how long; a paused one is marked so the tile can be disabled. Answered `no-store`.",
  response: z.object({
    branchName: z.string(),
    askPhone: z.boolean(),
    services: z.array(z.object({ id: IdSchema, letter: z.string(), name: z.string(), note: z.string().nullable(), colour: z.string().nullable(), status: z.enum(["active", "paused"]), waiting: z.number().int(), estimateMinutes: z.number().int() })),
  }),
});

export const queuePublicIssueContract = defineRoute({
  ...PUBLIC,
  id: "queue.public.issue",
  method: "POST",
  path: "/api/v1/public/queue/tickets",
  headers: HANDLE,
  rateLimit: { action: "queue-public:issue", preset: "moderate" },
  status: 201,
  body: z.object({ locationId: IdSchema, serviceId: IdSchema, phone: z.string().trim().max(32).nullable().optional(), source: z.enum(["kiosk", "page"]).default("page") }),
  summary: "Take a queue number",
  description: "Rate limited per network address. 409 QUEUE_SERVICE_PAUSED for a paused service; 400 for a phone that is no number.",
  response: IssuedSchema,
});

const PublicTicket = z.object({
  token: z.string(),
  label: z.string(),
  serviceName: z.string(),
  status: TicketStatus,
  ahead: z.number().int(),
  estimateMinutes: z.number().int(),
  counterLabel: z.string().nullable().describe("Set while the ticket is called: \"Go to counter 3\"."),
  branchName: z.string(),
});

export const queuePublicTicketContract = defineRoute({
  ...PUBLIC,
  id: "queue.public.ticket",
  method: "GET",
  path: "/api/v1/public/queue/tickets/:token",
  headers: HANDLE,
  rateLimit: { action: "queue-public:read", preset: "lenient" },
  params: z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{16,40}$/) }),
  summary: "A customer's own ticket, live",
  description: "The secret in the link is the credential; 404 for anything else. Read again every few seconds by the phone page.",
  response: PublicTicket,
});

export const queuePublicLeaveContract = defineRoute({
  ...PUBLIC,
  id: "queue.public.leave",
  method: "POST",
  path: "/api/v1/public/queue/tickets/:token/leave",
  headers: HANDLE,
  rateLimit: { action: "queue-public:write", preset: "moderate" },
  params: z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{16,40}$/) }),
  summary: "Leave the queue",
  description: "A waiting ticket is closed as left; a ticket already called answers 409.",
  response: PublicTicket,
});

// ── The board ────────────────────────────────────────────────────────────────

export const QueueBoardSchema = component(
  "QueueBoard",
  z.object({
    branchName: z.string(),
    nowServing: z.array(z.object({ label: z.string(), counter: z.string(), calledAt: InstantSchema, again: z.boolean() })).describe("Newest first, at most six."),
    next: z.array(z.string()).describe("The next eight waiting tickets' numbers."),
    speakNumbers: z.boolean(),
    voiceLanguage: z.string().nullable(),
    closed: z.boolean(),
    theme: z.enum(["light", "dark"]),
    slides: z.array(z.object({ id: IdSchema, title: z.string(), imageUrl: z.string() })),
    slideSeconds: z.number().int(),
    shop: z.object({ name: z.string(), logoUrl: z.string().nullable() }),
  }),
  "CG3 W4-T8: what the paired queue board shows (OPS-D7): numbers and counters only.",
);

export const queueBoardContract = defineRoute({
  id: "queue.board.read",
  method: "GET",
  path: "/api/v1/queue/board",
  // BT port: a signed-in browser for one branch (posmic: a paired display device).
  auth: MEMBER,
  permission: "queue.operate",
  querystring: z.object({ locationId: IdSchema }),
  rateLimit: { action: "queue:board", preset: "browse" },
  tags: TAGS,
  summary: "The paired queue board's view now",
  description: "A paired `display` device whose Shows setting is the queue board; its branch comes from its device row. Any other device is refused (403).",
  response: QueueBoardSchema,
});

export const QUEUE_CONTRACTS = [
  queueSetupGetContract,
  queueSettingsUpdateContract,
  queueServiceCreateContract,
  queueServiceUpdateContract,
  queueCounterCreateContract,
  queueCounterUpdateContract,
  queueConsoleContract,
  queueOptionsContract,
  queueCounterOpenContract,
  queueCounterCloseContract,
  queueCallNextContract,
  queueRecallContract,
  queueNoShowContract,
  queueTransferContract,
  queueIssueStaffContract,
  queueChoicesContract,
  queuePublicIssueContract,
  queuePublicTicketContract,
  queuePublicLeaveContract,
  queueBoardContract,
] as const;
