import * as z from "zod";
import { component } from "@/lib/port-shims/contracts";
import { CREATED_OR_REPLAYED, defineRoute } from "@/lib/port-shims/contracts";
import { IdSchema, InstantSchema, listPage, listQuery, Money, MoneyIn, Rate, RateIn } from "@/lib/port-shims/contracts";

/**
 * CG3 W3-T3 (G8.1 to G8.3, G8.5, G17.2; D-524; design/SV.md SV1 to SV13): appointments, the `appointments` API module.
 *
 * Plan feature `appointments.booking` (module `appointments`); permissions `appointments.view|book|manage|settings`
 * (REGISTRY.md). "Appointment" is the one noun: `/api/v1/restaurant/bookings` is the restaurant's table booking.
 *
 * Three groups:
 * - staff routes (the calendar, the list, the drawer, requests, the waiting list, set-up, reports), `member` principals;
 * - public routes under `/api/v1/public/appointments` (the booking page, the manage link), `anonymous` or a signed-in
 *   portal `customer`, the business named by the `X-Tenant-Handle` header as every public tenant route;
 * - `GET /api/v1/public/appointments/manage/:token/calendar.ics` (a calendar file) is not a JSON route: the module registers it
 *   by hand, like the pay link.
 *
 * Money travels as decimal strings, instants in UTC, days as `YYYY-MM-DD` on the branch's clock.
 */

const MODULE = "appointments";
const FEATURE = "appointments.booking";
const MEMBER = ["member"] as const;
const IdParams = z.object({ id: IdSchema });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Not a day (YYYY-MM-DD)");
const Token = z.string().regex(/^a[A-Za-z0-9_-]{24}$/, "Not an appointment link");
const RequestKey = z.string().regex(/^[A-Za-z0-9:_.-]{8,64}$/, "A request key of 8 to 64 letters, digits or : _ . -");

const STATUSES = ["requested", "confirmed", "checked_in", "in_progress", "completed", "no_show", "cancelled"] as const;
const VISIT_KINDS = ["new", "follow_up", "report"] as const;
const DEPOSIT_STATES = ["due", "paid", "kept", "refunded"] as const;
const SOURCES = ["staff", "booking_page", "portal"] as const;
const TIMES_OF_DAY = ["any", "morning", "afternoon", "evening"] as const;

const read = (action: string) => ({ module: MODULE, feature: FEATURE, auth: MEMBER, permission: "appointments.view", rateLimit: { action: `appointments:${action}`, preset: "browse" }, tags: ["appointments"] }) as const;
const book = (action: string) => ({ module: MODULE, feature: FEATURE, auth: MEMBER, permission: "appointments.book", rateLimit: { action: `appointments:${action}`, preset: "moderate" }, tags: ["appointments"] }) as const;
const manage = (action: string, preset: "browse" | "moderate" = "moderate") => ({ module: MODULE, feature: FEATURE, auth: MEMBER, permission: "appointments.manage", rateLimit: { action: `appointments:${action}`, preset }, tags: ["appointments"] }) as const;
const settings = (action: string, preset: "browse" | "moderate" = "moderate") => ({ module: MODULE, feature: FEATURE, auth: MEMBER, permission: "appointments.settings", rateLimit: { action: `appointments:${action}`, preset }, tags: ["appointments"] }) as const;
const PUBLIC = {
  module: MODULE,
  feature: FEATURE,
  auth: ["customer", "anonymous"] as const,
  exposure: "public" as const,
  tags: ["appointments", "booking-page"] as const,
  headers: [{ name: "x-tenant-handle", required: true, description: "The business's handle (the booking page's address)." }],
};

// ── Shapes ────────────────────────────────────────────────────────────────────────────────────

export const AppointmentItemSchema = component(
  "AppointmentItem",
  z.object({
    id: IdSchema,
    productId: IdSchema,
    name: z.string(),
    employeeId: IdSchema.nullable(),
    employeeName: z.string().nullable(),
    resourceId: IdSchema.nullable(),
    resourceName: z.string().nullable(),
    levelId: IdSchema.nullable(),
    startsAt: InstantSchema,
    endsAt: InstantSchema,
    durationMinutes: z.number().int(),
    price: Money,
    holdingId: IdSchema.nullable().describe("The package or membership use that pays the line (W3-T6)."),
    visitKind: z.enum(VISIT_KINDS).nullable().describe("BT T2 Clinic (D-755): how a doctor's consultation was priced at booking (new, follow-up, report-only); null for any other line."),
    followUpOf: IdSchema.nullable().describe("BT T2 Clinic (D-755): the full-fee visit (an appointment) a follow-up or report counts from."),
  }),
  "One service of an appointment with its person and resource. A service that needs more resources has extra items without a person.",
);

export const AppointmentSchema = component(
  "Appointment",
  z.object({
    id: IdSchema,
    number: z.string().describe('"A-1042".'),
    locationId: IdSchema,
    customerId: IdSchema,
    customerName: z.string(),
    customerPhone: z.string().nullable(),
    customerEmail: z.string().nullable(),
    status: z.enum(STATUSES),
    source: z.enum(SOURCES),
    startsAt: InstantSchema,
    endsAt: InstantSchema,
    total: Money,
    note: z.string().nullable().describe("The customer's note."),
    staffNote: z.string().nullable(),
    recurrenceId: IdSchema.nullable(),
    recurrenceIndex: z.number().int().nullable().describe("1-based place in its series."),
    deposit: z
      .object({
        status: z.enum(DEPOSIT_STATES).describe("due: asked, not paid. paid: held as the customer's advance. kept: income (a late cancellation or a no-show). refunded: paid back."),
        amount: Money,
        requestId: IdSchema.nullable().describe("The PayMate payment request behind the pay link."),
        receiptId: IdSchema.nullable().describe("The customer receipt that holds it once paid."),
        settledAt: InstantSchema.nullable(),
      })
      .nullable(),
    holdExpiresAt: InstantSchema.nullable().describe("Until when an unpaid online deposit holds the time."),
    checkedInAt: InstantSchema.nullable(),
    startedAt: InstantSchema.nullable(),
    completedAt: InstantSchema.nullable(),
    noShowAt: InstantSchema.nullable(),
    cancelledAt: InstantSchema.nullable(),
    cancelledByCustomer: z.boolean(),
    cancelReason: z.string().nullable(),
    policyOutcome: z.enum(["free", "late", "no_show"]).nullable(),
    feeAmount: Money.nullable(),
    feeKept: Money.nullable(),
    feeCharge: z
      .object({
        saleId: IdSchema,
        number: z.string(),
        amount: Money.describe("What the sale charged (the custom line, with its tax)."),
        due: Money.describe("What is still owed of it (0 once paid or voided)."),
        voided: z.boolean(),
      })
      .nullable()
      .describe("P3B (D-670): what the fee asked beyond the deposit kept, put on the customer's account as a credit sale; null when nothing more was owed (or the charge is still to be made)."),
    saleId: IdSchema.nullable(),
    items: z.array(AppointmentItemSchema),
    serial: z
      .object({
        ticketId: IdSchema,
        label: z.string().describe('"R-007".'),
        serviceId: IdSchema,
        serviceName: z.string().describe("The doctor's serial (named after them)."),
        status: z.string(),
        nowServing: z.string().nullable().describe("The number being seen at that serial now; null: none called yet today."),
        ahead: z.number().int().describe("How many wait before it."),
      })
      .nullable()
      .describe("BT T2 Clinic (D-755): the doctor's serial its check-in issued (one token per appointment); null: none."),
    version: z.number().int(),
    createdAt: InstantSchema,
    updatedAt: InstantSchema,
  }),
  "An appointment: one customer visit with one or more services back to back.",
);

export const AppointmentSlotSchema = component(
  "AppointmentSlot",
  z.object({
    startsAt: InstantSchema,
    endsAt: InstantSchema,
    employeeId: IdSchema,
    employeeIds: z.array(IdSchema).describe("Everyone who could take it; the first is `employeeId`."),
    resourceIds: z.array(IdSchema),
    durationMinutes: z.number().int().describe("The service's length for this person."),
    price: Money.nullable().describe("The service's price for this person's level; null where the page hides prices."),
    timeOfDay: z.enum(["morning", "afternoon", "evening"]),
  }),
  "A free time of a service.",
);

const SlotDays = z.object({
  zone: z.string().describe("The branch's time zone."),
  days: z.array(
    z.object({
      day: Day,
      slots: z.array(AppointmentSlotSchema),
      offDuty: z.array(z.string()).optional().describe("Staff only: the people asked for who have no working time that day (no shift)."),
    }),
  ),
});

/** Every service of the appointment as `productId` or `productId:employeeId`, comma-separated, in order. */
const SlotItems = z
  .string()
  .regex(/^[0-9a-f]{24}(:[0-9a-f]{24})?(,[0-9a-f]{24}(:[0-9a-f]{24})?){0,7}$/i)
  .describe("Every service of the appointment in order, `productId[:employeeId]`, comma-separated (at most 8). A time is offered only when they all fit back to back.");

const ItemInput = z.object({
  productId: IdSchema,
  employeeId: IdSchema.nullable().optional().describe("None: anyone available (the first who is free)."),
  resourceId: IdSchema.nullable().optional().describe("None: automatic when the service needs one."),
  visitKind: z.enum(["report"]).nullable().optional().describe("BT T2 Clinic (D-755): a report-only visit of a doctor's consultation (the report fee, within its days); 400 outside them."),
});

const Repeat = z.object({
  frequency: z.enum(["weekly", "biweekly", "monthly"]),
  count: z.number().int().min(2).max(52).nullable().optional(),
  until: Day.nullable().optional(),
  bookRest: z.boolean().optional().describe("Some dates are not free: book the rest. Without it the whole series is refused (409, `details.skipped`)."),
});

const DepositLinkSchema = z.object({ requestId: IdSchema, payUrl: z.string().nullable(), amount: Money, expiresAt: InstantSchema, replayed: z.boolean() });

// ── The calendar and the list (SV6, SV8) ─────────────────────────────────────────────────────────

export const appointmentsListContract = defineRoute({
  id: "appointments.list",
  method: "GET",
  path: "/api/v1/appointments",
  ...read("read"),
  querystring: listQuery({
    locationId: IdSchema.optional(),
    from: InstantSchema.optional().describe("Appointments that start at or after this instant."),
    to: InstantSchema.optional().describe("…and before this one."),
    status: z.string().optional().describe("Comma-separated statuses; `live` for requested, confirmed, checked in and in progress."),
    employeeId: IdSchema.optional(),
    customerId: IdSchema.optional(),
    q: z.string().max(80).optional().describe("A name, a phone or an A-number."),
    source: z.enum(SOURCES).optional(),
    deposit: z.enum(DEPOSIT_STATES).optional(),
    order: z.enum(["asc", "desc"]).optional(),
  }),
  summary: "List appointments",
  description: "Newest or oldest first by start. A person without `appointments.manage` sees only appointments with one of their own services, unless they hold `clinic.view_records`, `clinic.record_vitals` or `clinic.lab_results` (CLN-A, D-941: every appointment of their branches, read only).",
  response: listPage(AppointmentSchema, { total: z.number().int() }),
});

export const appointmentsCalendarContract = defineRoute({
  id: "appointments.calendar",
  method: "GET",
  path: "/api/v1/appointments/calendar",
  ...read("read"),
  querystring: z.object({ locationId: IdSchema, from: InstantSchema, to: InstantSchema, employeeId: IdSchema.optional() }),
  summary: "A branch's appointments for the calendar",
  description: "At most 8 days. `count` and `expected` are the key figure of the calendar page (cancelled and no-shows left out).",
  response: z.object({ appointments: z.array(AppointmentSchema), count: z.number().int(), expected: Money }),
});

export const appointmentsSlotsContract = defineRoute({
  id: "appointments.slots",
  method: "GET",
  path: "/api/v1/appointments/slots",
  ...read("read"),
  querystring: z.object({ locationId: IdSchema, productId: IdSchema, fromDay: Day, toDay: Day, employeeId: IdSchema.optional(), resourceId: IdSchema.optional(), exceptAppointmentId: IdSchema.optional().describe("An appointment being moved: its own time counts as free."), items: SlotItems.optional() }),
  summary: "Free times of a service",
  description: "Shifts and availability, less booked items with their buffers, resources by capacity and their blocked times. At most 62 days.",
  response: SlotDays,
});

export const appointmentsGetContract = defineRoute({ id: "appointments.get", method: "GET", path: "/api/v1/appointments/:id", ...read("read"), params: IdParams, summary: "One appointment", description: "`mayAct` (Clinic port fixes): the person may change it (a booking key; their own column unless they manage appointments).", response: AppointmentSchema.extend({ mayAct: z.boolean() }) });

export const appointmentsCreateContract = defineRoute({
  id: "appointments.create",
  method: "POST",
  path: "/api/v1/appointments",
  ...book("write"),
  status: CREATED_OR_REPLAYED,
  body: z.object({
    locationId: IdSchema,
    customerId: IdSchema.nullable().optional(),
    newCustomer: z.object({ name: z.string().trim().min(1).max(120), phone: z.string().trim().max(30).nullable().optional(), email: z.string().trim().max(200).nullable().optional() }).nullable().optional(),
    items: z.array(ItemInput).min(1).max(8),
    startsAt: InstantSchema,
    note: z.string().max(1000).nullable().optional(),
    staffNote: z.string().max(1000).nullable().optional(),
    repeat: Repeat.nullable().optional(),
    sendDepositLink: z.boolean().optional(),
    depositAmount: MoneyIn.nullable().optional(),
    idempotencyKey: RequestKey,
  }),
  summary: "Book an appointment",
  description:
    "Confirmed at once. The services run back to back from `startsAt`; a person or resource that is busy answers 409 CONFLICT with `details.problem.code` (NOT_WORKING, PERSON_BUSY, RESOURCE_FULL, RESOURCE_BLOCKED) and the reason in words. A series (`repeat`) names dates that are not free in `details.skipped` unless `bookRest`. `sendDepositLink` makes a PayMate pay link for the deposit (answered as `depositLink`; `depositError` says why not).",
  response: z.object({ appointments: z.array(AppointmentSchema), skipped: z.array(z.object({ startsAt: InstantSchema, reason: z.string() })), depositLink: DepositLinkSchema.nullable(), depositError: z.string().nullable(), replayed: z.boolean() }),
});

export const appointmentsNotesContract = defineRoute({
  id: "appointments.notes",
  method: "PATCH",
  path: "/api/v1/appointments/:id/notes",
  ...book("write"),
  params: IdParams,
  body: z.object({ note: z.string().max(1000).nullable().optional(), staffNote: z.string().max(1000).nullable().optional() }),
  summary: "Change an appointment's notes",
  response: AppointmentSchema,
});

export const appointmentsRescheduleContract = defineRoute({
  id: "appointments.reschedule",
  method: "POST",
  path: "/api/v1/appointments/:id/reschedule",
  ...book("write"),
  params: IdParams,
  body: z.object({
    startsAt: InstantSchema,
    employeeId: IdSchema.nullable().optional().describe("Another person for every service."),
    scope: z.enum(["this", "following"]).optional().describe("`following`: this and the later ones of the series move by the same time."),
    notify: z.boolean().optional().describe("Tell the customer (on by default; the settings decide the channels)."),
    expectedVersion: z.number().int().nullable().optional(),
  }),
  summary: "Move an appointment",
  description: "Checked like a booking. A refusal answers 409 with the reason (\"Hana is not working at 18:00\") and changes nothing.",
  response: z.object({ appointments: z.array(AppointmentSchema) }),
});

export const appointmentsConfirmContract = defineRoute({ id: "appointments.confirm", method: "POST", path: "/api/v1/appointments/:id/confirm", ...book("write"), params: IdParams, summary: "Confirm a requested appointment", response: AppointmentSchema });
export const appointmentsCheckInContract = defineRoute({ id: "appointments.checkIn", method: "POST", path: "/api/v1/appointments/:id/check-in", ...book("write"), params: IdParams, summary: "Check a customer in", response: AppointmentSchema });
export const appointmentsStartContract = defineRoute({ id: "appointments.start", method: "POST", path: "/api/v1/appointments/:id/start", ...book("write"), params: IdParams, summary: "Start an appointment", response: AppointmentSchema });

export const appointmentsCompleteContract = defineRoute({
  id: "appointments.complete",
  method: "POST",
  path: "/api/v1/appointments/:id/complete",
  ...book("write"),
  params: IdParams,
  body: z.object({ mode: z.enum(["till", "draft", "none"]).default("till").describe("`till`: answer the cart the web till opens; `draft`: also make a draft sale; `none`: only mark it done.") }),
  summary: "Complete an appointment",
  description: "Marks it Completed and answers the cart for the sale (services with the person who did each, the deposit paid against it).",
  response: z.object({
    appointment: AppointmentSchema,
    draftId: IdSchema.nullable(),
    cart: z
      .object({
        appointmentId: IdSchema,
        number: z.string(),
        customerId: IdSchema,
        locationId: IdSchema,
        lines: z.array(z.object({ appointmentItemId: IdSchema, productId: IdSchema, name: z.string(), qty: z.literal(1), unitPrice: Money, employeeId: IdSchema.nullable(), holdingId: IdSchema.nullable() })),
        deposit: z.object({ amount: Money, receiptId: IdSchema }).nullable(),
      })
      .nullable(),
  }),
});

export const appointmentsCancelPreviewContract = defineRoute({
  id: "appointments.cancelPreview",
  method: "GET",
  path: "/api/v1/appointments/:id/cancel-preview",
  ...read("read"),
  params: IdParams,
  querystring: z.object({ byShop: z.enum(["true", "false"]).optional().describe("true: the shop cancels (the deposit is always paid back).") }),
  summary: "What cancelling now would do to the deposit",
  response: z.object({
    outcome: z.enum(["free", "late", "no_show"]),
    keep: Money,
    refund: Money,
    fee: Money,
    deposit: Money,
    charge: Money.describe("P3B (D-670): what the fee asks beyond the deposit kept, put on the customer's account as a credit sale (before the tax a custom line takes where prices exclude it)."),
  }),
});

export const appointmentsCancelContract = defineRoute({
  id: "appointments.cancel",
  method: "POST",
  path: "/api/v1/appointments/:id/cancel",
  ...book("write"),
  params: IdParams,
  body: z.object({ reason: z.string().max(200).nullable().optional(), byShop: z.boolean().optional().describe("The shop cancelled (closed, ill): the deposit is always paid back."), tellCustomer: z.boolean().optional(), scope: z.enum(["this", "following"]).optional() }),
  summary: "Cancel an appointment",
  description: "The cancellation policy decides at that moment (free: the deposit is paid back; late: it is kept, or the fee taken from it, and what the fee asks beyond the deposit goes on the customer's account as a credit sale). A cancelled appointment frees its time and the waiting list is offered it.",
  response: z.object({ appointments: z.array(AppointmentSchema) }),
});

export const appointmentsNoShowContract = defineRoute({ id: "appointments.noShow", method: "POST", path: "/api/v1/appointments/:id/no-show", ...manage("write"), params: IdParams, summary: "Mark a no-show", description: "After the appointment's start. The policy's no-show rule applies to the deposit; a fee beyond the deposit goes on the customer's account as a credit sale.", response: AppointmentSchema });

export const appointmentsDepositLinkContract = defineRoute({
  id: "appointments.depositLink",
  method: "POST",
  path: "/api/v1/appointments/:id/deposit-link",
  ...book("write"),
  params: IdParams,
  body: z.object({ expiresInMinutes: z.number().int().min(5).max(43200).nullable().optional() }),
  summary: "Make the deposit's pay link",
  description: "For an appointment whose deposit is due: a PayMate pay link (the same link on a second call). 409 ONLINE_PAYMENTS_OFF when the shop does not take payments online.",
  response: DepositLinkSchema,
});

// ── Requests and the waiting list (SV9) ───────────────────────────────────────────────────────────

export const ChangeRequestSchema = component(
  "AppointmentChangeRequest",
  z.object({
    id: IdSchema,
    appointmentId: IdSchema,
    appointmentNumber: z.string(),
    locationId: IdSchema,
    customerId: IdSchema,
    customerName: z.string(),
    currentStartsAt: InstantSchema,
    requestedStartsAt: InstantSchema,
    requestedEmployeeId: IdSchema.nullable(),
    requestedEmployeeName: z.string().nullable(),
    employeeNames: z.array(z.string()),
    note: z.string().nullable(),
    status: z.enum(["open", "accepted", "declined", "expired"]),
    expiresAt: InstantSchema,
    declineMessage: z.string().nullable(),
    decidedAt: InstantSchema.nullable(),
    createdAt: InstantSchema,
  }),
  "A customer's request for another time.",
);

export const appointmentRequestsListContract = defineRoute({
  id: "appointments.requests.list",
  method: "GET",
  path: "/api/v1/appointments/requests",
  ...manage("read", "browse"),
  querystring: z.object({ locationId: IdSchema.optional(), status: z.enum(["open", "accepted", "declined", "expired", "all"]).optional() }),
  summary: "Reschedule requests",
  response: z.object({ items: z.array(ChangeRequestSchema) }),
});

export const appointmentRequestsAcceptContract = defineRoute({
  id: "appointments.requests.accept",
  method: "POST",
  path: "/api/v1/appointments/requests/:id/accept",
  ...manage("write"),
  params: IdParams,
  summary: "Accept a reschedule request",
  description: "The appointment moves like a drag; a refusal answers 409 with the reason and the request stays open. The customer is told.",
  response: ChangeRequestSchema,
});

export const appointmentRequestsDeclineContract = defineRoute({
  id: "appointments.requests.decline",
  method: "POST",
  path: "/api/v1/appointments/requests/:id/decline",
  ...manage("write"),
  params: IdParams,
  body: z.object({ message: z.string().max(500).nullable().optional() }),
  summary: "Decline a reschedule request",
  response: ChangeRequestSchema,
});

export const AppointmentWaitlistEntrySchema = component(
  "AppointmentWaitlistEntry",
  z.object({
    id: IdSchema,
    locationId: IdSchema,
    customerId: IdSchema,
    customerName: z.string(),
    productId: IdSchema,
    productName: z.string(),
    employeeId: IdSchema.nullable(),
    employeeName: z.string().nullable(),
    weekdays: z.array(z.number().int()).describe("0 = Sunday; empty: any day."),
    fromDay: Day.nullable(),
    toDay: Day.nullable(),
    timeOfDay: z.enum(TIMES_OF_DAY),
    note: z.string().nullable(),
    status: z.enum(["waiting", "offered", "booked", "expired"]),
    offeredStartsAt: InstantSchema.nullable(),
    offeredEmployeeId: IdSchema.nullable(),
    offeredUntil: InstantSchema.nullable(),
    appointmentId: IdSchema.nullable(),
    createdAt: InstantSchema,
  }),
  "Someone waiting for a free time.",
);

const WaitlistWish = {
  productId: IdSchema,
  employeeId: IdSchema.nullable().optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  fromDay: Day.nullable().optional(),
  toDay: Day.nullable().optional(),
  timeOfDay: z.enum(TIMES_OF_DAY).optional(),
  note: z.string().max(500).nullable().optional(),
};

export const appointmentWaitlistListContract = defineRoute({
  id: "appointments.waitlist.list",
  method: "GET",
  path: "/api/v1/appointments/waitlist",
  ...manage("read", "browse"),
  querystring: z.object({ locationId: IdSchema.optional(), status: z.enum(["waiting", "offered", "booked", "expired", "open"]).optional() }),
  summary: "The waiting list",
  response: z.object({ items: z.array(AppointmentWaitlistEntrySchema) }),
});

export const appointmentWaitlistAddContract = defineRoute({
  id: "appointments.waitlist.add",
  method: "POST",
  path: "/api/v1/appointments/waitlist",
  ...book("write"),
  status: 201,
  body: z.object({ locationId: IdSchema, customerId: IdSchema.nullable().optional(), newCustomer: z.object({ name: z.string().trim().min(1).max(120), phone: z.string().trim().max(30).nullable().optional(), email: z.string().trim().max(200).nullable().optional() }).nullable().optional(), ...WaitlistWish }),
  summary: "Add someone to the waiting list",
  response: AppointmentWaitlistEntrySchema,
});

export const appointmentWaitlistOfferContract = defineRoute({
  id: "appointments.waitlist.offer",
  method: "POST",
  path: "/api/v1/appointments/waitlist/:id/offer",
  ...manage("write"),
  params: IdParams,
  body: z.object({ startsAt: InstantSchema, employeeId: IdSchema.nullable().optional() }),
  summary: "Offer a free time to someone waiting",
  description: "The time must be free now. It is held for them for the settings' minutes and they get a message with a link.",
  response: AppointmentWaitlistEntrySchema,
});

export const appointmentWaitlistRemoveContract = defineRoute({ id: "appointments.waitlist.remove", method: "POST", path: "/api/v1/appointments/waitlist/:id/remove", ...manage("write"), params: IdParams, summary: "Take someone off the waiting list", response: z.object({ removed: z.literal(true) }) });

// ── Set-up (SV1 to SV3) ───────────────────────────────────────────────────────────────────────────

export const ServiceBookingSchema = component(
  "ServiceBooking",
  z.object({
    productId: IdSchema,
    productName: z.string(),
    price: Money,
    isBookable: z.boolean(),
    durationMinutes: z.number().int(),
    bufferBeforeMinutes: z.number().int(),
    bufferAfterMinutes: z.number().int(),
    capacity: z.number().int().describe("Customers at once."),
    colour: z.string().nullable(),
    skillsNeeded: z.array(z.string()),
    levelPricing: z.boolean(),
    levelPrices: z.array(z.object({ levelId: IdSchema, price: Money, durationMinutes: z.number().int().nullable() })),
    bookableOnline: z.boolean(),
    deposit: z.object({ kind: z.enum(["none", "fixed", "percent"]), value: Money.nullable() }),
    resources: z.array(z.object({ resourceId: IdSchema.nullable(), resourceType: z.string().nullable(), quantity: z.number().int() })),
  }),
  "A service product's booking fields.",
);

export const appointmentServiceGetContract = defineRoute({ id: "appointments.services.get", method: "GET", path: "/api/v1/appointments/services/:productId", ...read("read"), params: z.object({ productId: IdSchema }), summary: "A service's booking fields", response: ServiceBookingSchema });

export const appointmentServiceSaveContract = defineRoute({
  id: "appointments.services.save",
  method: "PUT",
  path: "/api/v1/appointments/services/:productId",
  ...settings("write"),
  params: z.object({ productId: IdSchema }),
  body: z.object({
    isBookable: z.boolean(),
    durationMinutes: z.number().int().min(5).max(480),
    bufferBeforeMinutes: z.number().int().min(0).max(240),
    bufferAfterMinutes: z.number().int().min(0).max(240),
    capacity: z.number().int().min(1).max(200),
    colour: z.string().max(16).nullable().optional(),
    skillsNeeded: z.array(z.string().trim().min(1).max(60)).max(20),
    levelPricing: z.boolean(),
    levelPrices: z.array(z.object({ levelId: IdSchema, price: MoneyIn, durationMinutes: z.number().int().min(5).max(480).nullable() })).max(12),
    bookableOnline: z.boolean(),
    deposit: z.object({ kind: z.enum(["none", "fixed", "percent"]), value: MoneyIn.nullable() }),
    resources: z.array(z.object({ resourceId: IdSchema.nullable().optional(), resourceType: z.string().trim().max(40).nullable().optional(), quantity: z.number().int().min(1).max(20) })).max(20),
  }),
  summary: "Save a service's booking fields",
  description: "Only a product of kind `service`. The whole card is saved at once: its level prices and what it needs replace the old ones.",
  response: ServiceBookingSchema,
});

// ── BT T2 Clinic (D-755): doctors' profiles and consultation fees ─────────────────────────────────────

const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Not a time (HH:MM)");
const ChamberSchema = z.object({ locationId: IdSchema, weekday: z.number().int().min(0).max(6).describe("0 Sunday … 6 Saturday."), from: Time, to: Time });
const FeesSchema = z.object({ newFee: Money.nullable(), followUpFee: Money.nullable(), followUpDays: z.number().int().nullable(), reportFee: Money.nullable(), reportDays: z.number().int().nullable() });

export const DoctorProfileSchema = component(
  "DoctorProfile",
  z.object({
    employeeId: IdSchema,
    employeeName: z.string(),
    displayName: z.string().describe("The name patients see; the employee's name when none was given."),
    specialty: z.string().nullable(),
    degrees: z.string().nullable(),
    registrationNo: z.string().nullable().describe("The medical council's registration (BMDC)."),
    chambers: z.array(ChamberSchema).describe("Weekly sittings by branch, on the branch's clock: bookable time beside published shifts."),
    consultationProductId: IdSchema.nullable(),
    consultationName: z.string().nullable(),
    fees: FeesSchema,
    ownSerial: z.boolean(),
    serials: z.array(z.object({ locationId: IdSchema, serviceId: IdSchema, letter: z.string() })).describe("The doctor's own queue service at each branch."),
    consultationSharePct: Rate.nullable().describe("BT T3 (D-756): the doctor's share, in percent, of their consultations; null: none."),
    labSharePct: Rate.nullable().describe("BT T3 (D-756): the doctor's share, in percent, of the tests they order; null: none."),
    isActive: z.boolean(),
  }),
  "BT T2 Clinic (D-755): a doctor's profile: who they are, when they sit, what a consultation costs and their own serial.",
);

export const appointmentDoctorsListContract = defineRoute({
  id: "appointments.doctors.list",
  method: "GET",
  path: "/api/v1/appointments/doctors",
  ...read("read"),
  summary: "Doctors' profiles",
  description: "Every doctor profile of the business (active or not), by name. `enabled` (CLN-A, D-941): Settings → Appointments has doctors' profiles on, so the staff screen offers \"Make a doctor\" without reading the settings document.",
  response: z.object({ items: z.array(DoctorProfileSchema), enabled: z.boolean() }),
});

export const appointmentDoctorSaveContract = defineRoute({
  id: "appointments.doctors.save",
  method: "PUT",
  path: "/api/v1/appointments/doctors/:employeeId",
  ...settings("write"),
  params: z.object({ employeeId: IdSchema }),
  body: z.object({
    displayName: z.string().trim().max(80).nullable().optional(),
    specialty: z.string().trim().max(80).nullable().optional(),
    degrees: z.string().trim().max(200).nullable().optional(),
    registrationNo: z.string().trim().max(40).nullable().optional(),
    chambers: z.array(ChamberSchema).max(42).optional(),
    consultationProductId: IdSchema.nullable().optional(),
    newFee: MoneyIn.nullable().optional(),
    followUpFee: MoneyIn.nullable().optional(),
    followUpDays: z.number().int().min(1).max(90).nullable().optional(),
    reportFee: MoneyIn.nullable().optional(),
    reportDays: z.number().int().min(1).max(90).nullable().optional(),
    ownSerial: z.boolean().optional(),
    consultationSharePct: RateIn.nullable().optional().describe("BT T3 (D-756): the doctor's share, in percent, of what their consultations bill."),
    labSharePct: RateIn.nullable().optional().describe("BT T3 (D-756): the doctor's share, in percent, of the tests they order."),
    isActive: z.boolean().optional(),
  }),
  summary: "Save a doctor's profile",
  description:
    "The whole profile at once. Fees need the consultation service; a follow-up or report fee needs its days (1 to 90) and the new-patient fee. Sittings of one day may not overlap. With `ownSerial` (and queue tickets on the plan) each chamber branch gets the doctor's own queue service and counter, made once.",
  response: DoctorProfileSchema,
});

export const appointmentConsultationFeeContract = defineRoute({
  id: "appointments.consultationFee",
  method: "GET",
  path: "/api/v1/appointments/consultation-fee",
  ...read("read"),
  querystring: z.object({ locationId: IdSchema, customerId: IdSchema, employeeId: IdSchema, productId: IdSchema, startsAt: InstantSchema, visitKind: z.enum(["report"]).optional() }),
  summary: "What a doctor's consultation would cost this patient",
  description: "The rule the booking runs: the follow-up fee within the doctor's days of the patient's last full-fee visit with them, else the new-patient fee; `visitKind=report` asks for the report fee (400 outside its days). `quote` is null when the doctor prices none (the service's own price stands).",
  response: z.object({
    quote: z.object({ kind: z.enum(VISIT_KINDS), fee: Money, followUpOf: IdSchema.nullable(), daysSince: z.number().int().nullable(), employeeId: IdSchema, productId: IdSchema }).nullable(),
  }),
});

// ── BT T2 (D-753): the type's starter services ─────────────────────────────────────────────────────────

export const StarterServiceSchema = component(
  "StarterService",
  z.object({
    key: z.string().describe("Stable within the type (`haircut`)."),
    name: z.string(),
    category: z.string().describe("The type's category it goes in, when the business has it."),
    durationMinutes: z.number().int(),
    productId: IdSchema.nullable().describe("The business's service of that name (not archived): the starter is added. Null: not yet."),
  }),
  "BT T2 (D-753): a service the business's type offers its owner, made only when picked with a price.",
);

export const appointmentStarterServicesContract = defineRoute({
  id: "appointments.starterServices",
  method: "GET",
  path: "/api/v1/appointments/starter-services",
  ...read("read"),
  summary: "The starter services the business's type offers",
  description: "A salon's Haircut (30 minutes), Facial (60) and Manicure (45); empty for a type that offers none. Each says whether the business has a service of its name already.",
  response: z.object({ items: z.array(StarterServiceSchema) }),
});

const AddedStarterSchema = z.object({ key: z.string(), productId: IdSchema, name: z.string() });

export const appointmentStarterServicesAddContract = defineRoute({
  id: "appointments.starterServices.add",
  method: "POST",
  path: "/api/v1/appointments/starter-services",
  ...settings("write"),
  body: z.object({
    picks: z
      .array(z.object({ key: z.string().trim().min(1).max(40), price: MoneyIn, durationMinutes: z.number().int().min(5).max(480).optional() }))
      .min(1)
      .max(20),
  }),
  summary: "Add the picked starter services with their prices",
  description:
    "Needs `appointments.settings` and `products.create`. Each pick becomes a service product (the plan's product limit applies) in the type's category, bookable for its minutes (or the length sent, in steps of 5). A pick the business has a service of that name for is skipped, never doubled. 400 for a key the type does not offer or a negative price.",
  response: z.object({ added: z.array(AddedStarterSchema), skipped: z.array(AddedStarterSchema) }),
});

export const appointmentSkillsContract = defineRoute({ id: "appointments.skills", method: "GET", path: "/api/v1/appointments/skills", ...read("read"), summary: "The skills named so far", response: z.object({ items: z.array(z.string()) }) });

export const ResourceSchema = component(
  "AppointmentResource",
  z.object({
    id: IdSchema,
    name: z.string(),
    resourceType: z.string(),
    locationId: IdSchema,
    capacity: z.number().int(),
    colour: z.string().nullable(),
    isBookable: z.boolean(),
    blocks: z.array(z.object({ id: IdSchema, from: InstantSchema, to: InstantSchema, reason: z.string(), repeat: z.enum(["none", "weekly"]) })),
    serviceIds: z.array(IdSchema).describe("The services that need it (a type's services too)."),
    futureUses: z.number().int().optional(),
  }),
  "A room, chair or piece of equipment appointments can need.",
);

const ResourceBody = { name: z.string().trim().min(1).max(80), resourceType: z.string().trim().min(1).max(40), capacity: z.number().int().min(1).max(200), colour: z.string().max(16).nullable().optional(), isBookable: z.boolean(), serviceIds: z.array(IdSchema).max(500).optional() };

export const appointmentResourcesListContract = defineRoute({ id: "appointments.resources.list", method: "GET", path: "/api/v1/appointments/resources", ...read("read"), querystring: z.object({ locationId: IdSchema.optional(), resourceType: z.string().max(40).optional() }), summary: "Resources", response: z.object({ items: z.array(ResourceSchema) }) });
export const appointmentResourcesCreateContract = defineRoute({ id: "appointments.resources.create", method: "POST", path: "/api/v1/appointments/resources", ...settings("write"), status: 201, body: z.object({ locationId: IdSchema, ...ResourceBody }), summary: "Add a resource", response: ResourceSchema });
export const appointmentResourcesUpdateContract = defineRoute({ id: "appointments.resources.update", method: "PATCH", path: "/api/v1/appointments/resources/:id", ...settings("write"), params: IdParams, body: z.object(ResourceBody).partial(), summary: "Change a resource", description: "Turning it off (`isBookable: false`) keeps the appointments that already use it; `futureUses` says how many.", response: ResourceSchema });
export const appointmentResourceBlockContract = defineRoute({ id: "appointments.resources.block", method: "POST", path: "/api/v1/appointments/resources/:id/blocks", ...settings("write"), params: IdParams, body: z.object({ from: InstantSchema, to: InstantSchema, reason: z.string().trim().min(1).max(120), repeat: z.enum(["none", "weekly"]) }), summary: "Block time on a resource", response: ResourceSchema });
export const appointmentResourceUnblockContract = defineRoute({ id: "appointments.resources.unblock", method: "DELETE", path: "/api/v1/appointments/resources/:id/blocks/:blockId", ...settings("write"), params: z.object({ id: IdSchema, blockId: IdSchema }), summary: "Remove a blocked time", response: ResourceSchema });

export const StaffSetupSchema = component(
  "AppointmentStaffSetup",
  z.object({
    employeeId: IdSchema,
    name: z.string(),
    role: z.string().nullable(),
    locationIds: z.array(IdSchema),
    isBookable: z.boolean(),
    bookableOnline: z.boolean(),
    levelId: IdSchema.nullable(),
    levelName: z.string().nullable(),
    serviceIds: z.array(IdSchema),
    skills: z.array(z.string()),
  }),
  "One person's appointment set-up. Working hours come from HR shifts.",
);

const StaffBody = { isBookable: z.boolean().optional(), bookableOnline: z.boolean().optional(), levelId: IdSchema.nullable().optional(), serviceIds: z.array(IdSchema).max(1000).optional(), skills: z.array(z.string().trim().min(1).max(60)).max(50).optional() };

export const appointmentStaffListContract = defineRoute({ id: "appointments.staff.list", method: "GET", path: "/api/v1/appointments/staff", ...read("read"), querystring: z.object({ locationId: IdSchema.optional() }), summary: "Staff and skills", response: z.object({ items: z.array(StaffSetupSchema) }) });
export const appointmentStaffSaveContract = defineRoute({ id: "appointments.staff.save", method: "PUT", path: "/api/v1/appointments/staff/:employeeId", ...settings("write"), params: z.object({ employeeId: IdSchema }), body: z.object(StaffBody), summary: "Save one person's appointment set-up", response: StaffSetupSchema });
export const appointmentStaffMatrixContract = defineRoute({ id: "appointments.staff.matrix", method: "PUT", path: "/api/v1/appointments/staff", ...settings("write"), body: z.object({ changes: z.array(z.object({ employeeId: IdSchema, ...StaffBody })).min(1).max(500) }), summary: "Save several people's set-up (the matrix)", response: z.object({ items: z.array(StaffSetupSchema) }) });

// ── Reports (SV13) ──────────────────────────────────────────────────────────────────────────────────

const ReportQuery = z.object({ locationId: IdSchema.optional(), from: InstantSchema, to: InstantSchema, employeeId: IdSchema.optional(), productId: IdSchema.optional() });
export const appointmentReportUtilisationContract = defineRoute({ id: "appointments.reports.utilisation", method: "GET", path: "/api/v1/appointments/reports/utilisation", ...manage("report", "browse"), querystring: ReportQuery, summary: "Utilisation by person", response: z.object({ utilisation: z.number().nullable().describe("Booked hours over open hours, 0 to 1."), bookedHours: z.number(), openHours: z.number(), idleHours: z.number(), rows: z.array(z.object({ employeeId: IdSchema, name: z.string(), openHours: z.number(), bookedHours: z.number(), utilisation: z.number().nullable(), appointments: z.number().int() })) }) });
export const appointmentReportNoShowsContract = defineRoute({ id: "appointments.reports.noShows", method: "GET", path: "/api/v1/appointments/reports/no-shows", ...manage("report", "browse"), querystring: ReportQuery, summary: "No-shows and late cancellations", response: z.object({
    noShowRate: z.number().nullable(),
    noShows: z.number().int(),
    lateCancellations: z.number().int(),
    depositsKept: Money,
    byWeek: z.array(z.object({ weekStart: Day, appointments: z.number().int(), noShows: z.number().int(), rate: z.number().nullable() })),
    repeat: z.array(z.object({ customerId: IdSchema, name: z.string(), appointments: z.number().int(), noShows: z.number().int(), lateCancellations: z.number().int(), depositsKept: Money })),
  }) });
export const appointmentReportPeopleContract = defineRoute({ id: "appointments.reports.people", method: "GET", path: "/api/v1/appointments/reports/people", ...manage("report", "browse"), querystring: ReportQuery, summary: "Revenue and commission by person", response: z.object({ revenue: Money, appointments: z.number().int(), average: Money, commission: Money, rows: z.array(z.object({ employeeId: IdSchema, name: z.string(), appointments: z.number().int(), revenue: Money, average: Money, commission: Money })) }) });
export const appointmentReportLeadTimeContract = defineRoute({ id: "appointments.reports.leadTime", method: "GET", path: "/api/v1/appointments/reports/lead-time", ...manage("report", "browse"), querystring: ReportQuery, summary: "Lead time", response: z.object({
    averageDays: z.number().nullable(),
    sameDay: z.number().int(),
    bookedOnline: z.number().int(),
    buckets: z.array(z.object({ bucket: z.enum(["same_day", "1_2_days", "3_7_days", "8_30_days", "over_30_days"]), count: z.number().int() })),
    byService: z.array(z.object({ productId: IdSchema, name: z.string(), appointments: z.number().int(), averageDays: z.number().nullable() })),
  }) });

// ── The booking page and the manage link (SV10 to SV12; no session) ───────────────────────────────────

const PublicRate = (action: string, preset: "strict" | "moderate" | "lenient" | "browse" = "lenient") => ({ rateLimit: { action: `appointments-public:${action}`, preset } });

export const PublicBranchSchema = z.object({ id: IdSchema, name: z.string(), address: z.string().nullable(), phone: z.string().nullable() });

export const publicBranchesContract = defineRoute({ id: "appointments.public.branches", method: "GET", path: "/api/v1/public/appointments/branches", ...PUBLIC, ...PublicRate("read", "browse"), summary: "The branches taking appointments online", response: z.object({ items: z.array(PublicBranchSchema) }) });

export const publicPageContract = defineRoute({
  id: "appointments.public.page",
  method: "GET",
  path: "/api/v1/public/appointments/page",
  ...PUBLIC,
  ...PublicRate("read", "browse"),
  querystring: z.object({ locationId: IdSchema }),
  summary: "A branch's booking page",
  description: "404 when the branch's page is off. Prices are null where the page hides them.",
  response: component(
    "AppointmentPublicPage",
    z.object({
      branch: PublicBranchSchema,
      zone: z.string(),
      page: z.object({ enabled: z.boolean(), intro: z.string(), showPrices: z.boolean(), chooseStaff: z.boolean(), showStaffPhotos: z.boolean(), email: z.enum(["required", "optional", "hidden"]), note: z.enum(["optional", "hidden"]), who: z.enum(["anyone", "signed_in"]) }),
      policy: z.string().describe("The cancellation policy in words."),
      services: z.array(z.object({ id: IdSchema, name: z.string(), durationMinutes: z.number().int(), price: Money.nullable(), depositAmount: Money.nullable() })),
      minNoticeHours: z.number().int(),
      maxAheadDays: z.number().int(),
      waitlistEnabled: z.boolean(),
    }),
  ),
});

export const publicPeopleContract = defineRoute({ id: "appointments.public.people", method: "GET", path: "/api/v1/public/appointments/people", ...PUBLIC, ...PublicRate("read", "browse"), querystring: z.object({ locationId: IdSchema, productId: IdSchema }), summary: "Who can do a service", description: "Empty when the page does not let customers choose.", response: z.object({ items: z.array(z.object({ employeeId: IdSchema, name: z.string() })) }) });

export const publicSlotsContract = defineRoute({ id: "appointments.public.slots", method: "GET", path: "/api/v1/public/appointments/slots", ...PUBLIC, ...PublicRate("slots", "browse"), querystring: z.object({ locationId: IdSchema, productId: IdSchema, fromDay: Day, toDay: Day, employeeId: IdSchema.optional() }), summary: "Free times for the booking page", description: "At most 62 days. Nothing is held while the customer chooses.", response: SlotDays });

export const PublicAppointmentSchema = component(
  "AppointmentPublicView",
  z.object({
    number: z.string(),
    status: z.enum(STATUSES),
    startsAt: InstantSchema,
    endsAt: InstantSchema,
    zone: z.string(),
    branch: z.object({ name: z.string(), address: z.string().nullable(), phone: z.string().nullable() }),
    items: z.array(z.object({ name: z.string(), employeeName: z.string().nullable(), startsAt: InstantSchema, endsAt: InstantSchema, price: Money })),
    total: Money,
    deposit: z.object({ status: z.enum(DEPOSIT_STATES), amount: Money, payUrl: z.string().nullable() }).nullable(),
    holdExpiresAt: InstantSchema.nullable(),
    phoneMasked: z.string(),
    policy: z.string(),
    cancelOutcome: z.string().nullable().describe("What cancelling now does to the deposit, in words."),
    canCancel: z.boolean(),
    canRequestChange: z.boolean(),
    openRequest: z.object({ requestedStartsAt: InstantSchema, expiresAt: InstantSchema }).nullable(),
    cancelledAt: InstantSchema.nullable(),
    cancelReason: z.string().nullable(),
  }),
  "An appointment as its customer sees it on their link.",
);

export const publicBookContract = defineRoute({
  id: "appointments.public.book",
  method: "POST",
  path: "/api/v1/public/appointments/book",
  ...PUBLIC,
  ...PublicRate("book", "strict"),
  status: CREATED_OR_REPLAYED,
  body: z.object({
    locationId: IdSchema,
    items: z.array(ItemInput).min(1).max(8),
    startsAt: InstantSchema,
    name: z.string().trim().max(120).default(""),
    phone: z.string().trim().max(30).default(""),
    email: z.string().trim().max(200).nullable().optional(),
    note: z.string().max(1000).nullable().optional(),
    offerToken: z.string().regex(/^a[A-Za-z0-9_-]{24}$/).nullable().optional().describe("A waiting-list offer's token: books the time held for the customer."),
    agreedToPolicy: z.boolean().optional(),
    idempotencyKey: RequestKey,
  }),
  summary: "Book an appointment on the booking page",
  description:
    "A signed-in portal customer (cookie) books as themselves; a page for signed-in customers only answers 409 with `details.signIn` otherwise. With a deposit the appointment is `requested` and holds its time for the settings' minutes: pay `payUrl` to confirm. A time taken meanwhile answers 409 (\"That time was just taken\").",
  response: z.object({ token: Token, manageUrl: z.string(), appointment: PublicAppointmentSchema, payUrl: z.string().nullable(), depositError: z.string().nullable() }),
});

export const publicOfferContract = defineRoute({
  id: "appointments.public.offer",
  method: "GET",
  path: "/api/v1/public/appointments/offers/:token",
  ...PUBLIC,
  ...PublicRate("read", "browse"),
  params: z.object({ token: Token }),
  summary: "The time held behind a waiting-list offer",
  description: "404 when the offer ran out.",
  response: z.object({ locationId: IdSchema, productId: IdSchema, employeeId: IdSchema.nullable(), startsAt: InstantSchema, until: InstantSchema, customerName: z.string() }),
});

export const publicWaitlistJoinContract = defineRoute({
  id: "appointments.public.waitlist",
  method: "POST",
  path: "/api/v1/public/appointments/waitlist",
  ...PUBLIC,
  ...PublicRate("waitlist", "strict"),
  status: 201,
  body: z.object({ locationId: IdSchema, name: z.string().trim().min(1).max(120), phone: z.string().trim().min(3).max(30), email: z.string().trim().max(200).nullable().optional(), ...WaitlistWish }),
  summary: "Join the waiting list from the booking page",
  response: z.object({ id: IdSchema, status: z.literal("waiting") }),
});

export const publicManageGetContract = defineRoute({ id: "appointments.public.manage.get", method: "GET", path: "/api/v1/public/appointments/manage/:token", ...PUBLIC, ...PublicRate("manage", "browse"), params: z.object({ token: Token }), summary: "An appointment by its link", description: "404 for an unknown link or one a week past the appointment.", response: PublicAppointmentSchema });

export const publicManageCancelContract = defineRoute({ id: "appointments.public.manage.cancel", method: "POST", path: "/api/v1/public/appointments/manage/:token/cancel", ...PUBLIC, ...PublicRate("manage-write", "strict"), params: z.object({ token: Token }), summary: "Cancel an appointment from its link", description: "The policy decides what happens to the deposit (see `cancelOutcome` of the view).", response: PublicAppointmentSchema });

export const publicManageRequestContract = defineRoute({
  id: "appointments.public.manage.request",
  method: "POST",
  path: "/api/v1/public/appointments/manage/:token/request-change",
  ...PUBLIC,
  ...PublicRate("manage-write", "strict"),
  params: z.object({ token: Token }),
  body: z.object({ startsAt: InstantSchema, employeeId: IdSchema.nullable().optional(), note: z.string().max(500).nullable().optional() }),
  summary: "Ask for another time",
  description: "The time must be free now. Staff accept or decline; no answer in time and the request expires.",
  response: PublicAppointmentSchema,
});

const PortalAppointmentRow = z.object({
  token: z.string(),
  number: z.string(),
  status: z.enum(STATUSES),
  startsAt: InstantSchema,
  endsAt: InstantSchema,
  zone: z.string(),
  serviceNames: z.array(z.string()),
  employeeNames: z.array(z.string()),
  total: Money,
  depositStatus: z.enum(DEPOSIT_STATES).nullable(),
  firstProductId: IdSchema.nullable(),
  firstEmployeeId: IdSchema.nullable(),
  locationId: IdSchema,
});

export const publicPortalAppointmentsContract = defineRoute({
  id: "appointments.public.portal",
  method: "GET",
  path: "/api/v1/public/customers/:token/appointments",
  ...PUBLIC,
  ...PublicRate("portal", "browse"),
  params: z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/).describe("A staff-made link's token, or `session` for the signed-in customer.") }),
  summary: "A customer's appointments (the portal)",
  response: z.union([
    z.object({ valid: z.literal(false) }),
    z.object({
      valid: z.literal(true),
      upcoming: z.array(PortalAppointmentRow),
      past: z.array(PortalAppointmentRow),
    }),
  ]),
});


export const APPOINTMENTS_CONTRACTS = [
  appointmentsListContract,
  appointmentsCalendarContract,
  appointmentsSlotsContract,
  appointmentRequestsListContract,
  appointmentWaitlistListContract,
  appointmentSkillsContract,
  appointmentResourcesListContract,
  appointmentStaffListContract,
  appointmentReportUtilisationContract,
  appointmentReportNoShowsContract,
  appointmentReportPeopleContract,
  appointmentReportLeadTimeContract,
  appointmentsGetContract,
  appointmentsCancelPreviewContract,
  appointmentsCreateContract,
  appointmentsNotesContract,
  appointmentsRescheduleContract,
  appointmentsConfirmContract,
  appointmentsCheckInContract,
  appointmentsStartContract,
  appointmentsCompleteContract,
  appointmentsCancelContract,
  appointmentsNoShowContract,
  appointmentsDepositLinkContract,
  appointmentRequestsAcceptContract,
  appointmentRequestsDeclineContract,
  appointmentWaitlistAddContract,
  appointmentWaitlistOfferContract,
  appointmentWaitlistRemoveContract,
  appointmentServiceGetContract,
  appointmentServiceSaveContract,
  appointmentStarterServicesContract,
  appointmentStarterServicesAddContract,
  appointmentDoctorsListContract,
  appointmentDoctorSaveContract,
  appointmentConsultationFeeContract,
  appointmentResourcesCreateContract,
  appointmentResourcesUpdateContract,
  appointmentResourceBlockContract,
  appointmentResourceUnblockContract,
  appointmentStaffSaveContract,
  appointmentStaffMatrixContract,
  publicBranchesContract,
  publicPageContract,
  publicPeopleContract,
  publicSlotsContract,
  publicBookContract,
  publicOfferContract,
  publicWaitlistJoinContract,
  publicManageGetContract,
  publicManageCancelContract,
  publicManageRequestContract,
  publicPortalAppointmentsContract,
] as const;
