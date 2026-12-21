import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { ClientRequestIdSchema, decimalIn, IdSchema, Money, Quantity } from "@/lib/contracts/common";

/**
 * BT C1 Catering (D-805; docs/business-types/19-catering.md §9). The opt-in module `catering` (a plan, an administrator or
 * the catering type switches it on): every route names `module: "catering"`, and CONTRACT_FEATURES puts `catering.` under
 * the feature `catering.events` (403 MODULE_DISABLED when either is off).
 *
 * - Settings → Catering (`/api/v1/catering/settings`): the first advance, the cancellation steps, the guests billed, the
 *   guest lock, the production buffer, the daily capacity, the reminder.
 * - Menu packages (`/packages`): a price per guest, the fewest guests, sections with the dishes chosen in them.
 * - Events (`/events`): a booking with its sessions (`/events/:id/sessions`, `/sessions/:id`: time, place, guests, menu,
 *   move, cancel, served), its quotation (`/events/:id/quote`), the confirm (the first advance, C2's gate, or the override
 *   with a reason), the cancellation (C2 settles the money), its project. The calendar (`/calendar`) warns of days over
 *   the kitchen's capacity.
 *
 * Keys: every `catering.*` key reads; `catering.manage` makes and changes; `catering.cancel` cancels; confirming without
 * the advance needs `catering.confirm_override`. Another branch's event is 404. Money is a decimal string out, a decimal
 * string or a number in. C2–C4 add `catering.money.*`, `catering.production.*`, `catering.logistics.*`, `catering.reports.*`.
 */

const MEMBER = ["member"] as const;
const MODULE = "catering" as const;
export const CATERING_ROUTE_READERS = [
  "catering.view",
  "catering.manage",
  "catering.confirm_override",
  "catering.payments",
  "catering.cancel",
  "catering.close",
  "catering.production",
  "catering.logistics",
  "catering.reports",
] as const;
const MANAGE = "catering.manage" as const;
const CANCEL = "catering.cancel" as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const Time = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$/, "A time as HH:MM");
const NullableText = (max: number) => z.string().trim().max(max).nullable().optional();
const IdParams = z.object({ id: IdSchema });
const Version = z.number().int().min(1).optional().describe("The event's version as last read: a stale one is 409.");
const MoneyIn = decimalIn("money", { min: 0 });
const QtyIn = decimalIn("quantity", { gt: 0 });
const Guests = z.number().int().min(0).max(100_000);

export const CATERING_EVENT_STATUS_VALUES = ["inquiry", "quoted", "confirmed", "in_production", "served", "closed", "cancelled"] as const;
export const CATERING_SESSION_STATUS_VALUES = ["planned", "served", "cancelled"] as const;
export const CATERING_EVENT_TYPE_VALUES = ["wedding", "holud", "reception", "akika", "birthday", "office", "religious", "other"] as const;
export const CATERING_MENU_LINE_KIND_VALUES = ["package", "dish", "extra"] as const;
export const CATERING_BILL_GUEST_VALUES = ["max", "guaranteed", "served"] as const;

const read = (action: string) => ({ action: `catering:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `catering:${action}:write`, preset: "moderate" as const });
const BASE = { auth: MEMBER, module: MODULE, tags: ["catering"] as const } as const;

// ------------------------------------------------------------------ settings

const CancelStep = z.object({ daysBefore: z.number().int().min(0).max(3650), keepPercent: z.number().int().min(0).max(100) });

const SettingsSchema = z.object({
  minAdvancePercent: z.number().int().min(0).max(100).describe("The first instalment's share of the contract a confirm needs."),
  cancelSteps: z.array(CancelStep).min(1).max(10).describe("Cancelled at least `daysBefore` days ahead: keep `keepPercent` of the contract (never more than was paid)."),
  billGuests: z.enum(CATERING_BILL_GUEST_VALUES).describe("The guests the final bill counts."),
  guestLockDays: z.number().int().min(0).max(60),
  productionBufferPercent: z.number().int().min(0).max(100),
  dailyGuestCapacity: z.number().int().min(1).max(1_000_000).nullable().describe("The kitchen's guests a day; more is a warning, never a refusal (null: no limit)."),
  reminderDaysBefore: z.number().int().min(0).max(60),
});

export const cateringSettingsGetContract = defineRoute({
  ...BASE,
  id: "catering.settings.get",
  method: "GET",
  path: "/api/v1/catering/settings",
  permission: [...CATERING_ROUTE_READERS],
  rateLimit: read("settings"),
  summary: "Settings → Catering (the defaults while none were saved)",
  response: SettingsSchema,
});

export const cateringSettingsSaveContract = defineRoute({
  ...BASE,
  id: "catering.settings.save",
  method: "PUT",
  path: "/api/v1/catering/settings",
  permission: MANAGE,
  rateLimit: write("settings"),
  body: SettingsSchema.partial(),
  summary: "Change Settings → Catering (the fields sent)",
  response: SettingsSchema,
});

// ------------------------------------------------------------------ packages

const PackageItemSchema = z.object({
  id: IdSchema,
  productId: IdSchema,
  productName: z.string(),
  variantId: IdSchema.nullable(),
  variantName: z.string().nullable(),
  portionPerGuest: Quantity,
  extraPrice: Money,
});

const PackageSectionSchema = z.object({ id: IdSchema, name: z.string(), minChoose: z.number().int(), maxChoose: z.number().int(), items: z.array(PackageItemSchema) });

const PackageSchema = z.object({
  id: IdSchema,
  name: z.string(),
  description: z.string().nullable(),
  pricePerGuest: Money,
  minGuests: z.number().int(),
  productId: IdSchema.describe("The bill item: a service product with no stock and no recipe."),
  productName: z.string(),
  sortOrder: z.number().int(),
  status: z.enum(["active", "archived"]),
  sections: z.array(PackageSectionSchema),
  updatedAt: z.string(),
});

const PackageBody = z.object({
  name: z.string().trim().min(1).max(120),
  description: NullableText(1000),
  pricePerGuest: MoneyIn,
  minGuests: z.number().int().min(1).max(100_000).nullable().optional(),
  productId: IdSchema.nullable().optional().describe("The bill item (a service that keeps no stock); none: one is made with the package."),
  sortOrder: z.number().int().min(0).max(10_000).nullable().optional(),
  sections: z
    .array(
      z.object({
        id: IdSchema.nullable().optional(),
        name: z.string().trim().min(1).max(80),
        minChoose: z.number().int().min(0).max(50),
        maxChoose: z.number().int().min(1).max(50),
        items: z
          .array(
            z.object({
              id: IdSchema.nullable().optional(),
              productId: IdSchema,
              variantId: IdSchema.nullable().optional(),
              portionPerGuest: QtyIn,
              extraPrice: MoneyIn.nullable().optional(),
            }),
          )
          .max(60)
          .optional(),
      }),
    )
    .max(20),
});

export const cateringPackagesFindContract = defineRoute({
  ...BASE,
  id: "catering.packages.find",
  method: "GET",
  path: "/api/v1/catering/packages",
  permission: [...CATERING_ROUTE_READERS],
  rateLimit: read("packages"),
  querystring: z.object({ includeArchived: z.enum(["true", "false"]).optional() }),
  summary: "The menu packages",
  response: z.object({ packages: z.array(PackageSchema) }),
});

export const cateringPackageGetContract = defineRoute({
  ...BASE,
  id: "catering.packages.get",
  method: "GET",
  path: "/api/v1/catering/packages/:id",
  permission: [...CATERING_ROUTE_READERS],
  rateLimit: read("packages"),
  params: IdParams,
  summary: "One menu package with its sections and dishes",
  response: PackageSchema,
});

export const cateringPackageCreateContract = defineRoute({
  ...BASE,
  id: "catering.packages.create",
  method: "POST",
  status: 201,
  path: "/api/v1/catering/packages",
  permission: MANAGE,
  rateLimit: write("packages"),
  body: PackageBody,
  summary: "Make a menu package",
  response: PackageSchema,
});

export const cateringPackageUpdateContract = defineRoute({
  ...BASE,
  id: "catering.packages.update",
  method: "PUT",
  path: "/api/v1/catering/packages/:id",
  permission: MANAGE,
  rateLimit: write("packages"),
  params: IdParams,
  body: PackageBody,
  summary: "Change a menu package (sections and dishes as sent; the rest archived)",
  response: PackageSchema,
});

export const cateringPackageStatusContract = defineRoute({
  ...BASE,
  id: "catering.packages.status",
  method: "POST",
  path: "/api/v1/catering/packages/:id/status",
  permission: MANAGE,
  rateLimit: write("packages"),
  params: IdParams,
  body: z.object({ status: z.enum(["active", "archived"]) }),
  summary: "Archive or restore a menu package",
  response: PackageSchema,
});

// ------------------------------------------------------------------ events

const MenuLineSchema = z.object({
  id: IdSchema,
  kind: z.enum(CATERING_MENU_LINE_KIND_VALUES),
  packageId: IdSchema.nullable(),
  packageName: z.string().nullable(),
  sectionId: IdSchema.nullable(),
  sectionName: z.string().nullable(),
  productId: IdSchema,
  productName: z.string(),
  variantId: IdSchema.nullable(),
  variantName: z.string().nullable(),
  portionPerGuest: Quantity,
  qty: Quantity,
  unitPrice: Money,
  amount: Money,
  note: z.string().nullable(),
  sortOrder: z.number().int(),
});

const SessionSchema = z.object({
  id: IdSchema,
  eventId: IdSchema,
  name: z.string(),
  serveDate: z.string(),
  serveAt: z.string(),
  endsAt: z.string().nullable(),
  venue: z.string().nullable(),
  address: z.string().nullable(),
  guestsExpected: z.number().int(),
  guestsGuaranteed: z.number().int().nullable(),
  guestsServed: z.number().int().nullable(),
  guests: z.number().int(),
  status: z.enum(CATERING_SESSION_STATUS_VALUES),
  vehicleId: IdSchema.nullable(),
  driverStaffId: IdSchema.nullable(),
  departAt: z.string().nullable(),
  note: z.string().nullable(),
  sortOrder: z.number().int(),
  servedAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  cancelReason: z.string().nullable(),
  guestsLocked: z.boolean(),
  menu: z.array(MenuLineSchema),
  total: Money,
});

const TermsSchema = z.object({
  id: IdSchema,
  quotationId: IdSchema,
  revision: z.number().int(),
  acceptedAt: z.string(),
  lines: z.array(z.object({ productId: z.string(), variantId: z.string().nullable(), name: z.string(), qty: Quantity, unitPrice: Money, amount: Money, sessionId: z.string().nullable() })),
  terms: z.string().nullable(),
  total: Money,
  sessionTotals: z.array(z.object({ sessionId: z.string(), total: Money })),
  instalments: z.array(z.object({ label: z.string(), percent: z.number(), due: z.string().nullable() })),
});

const WarningSchema = z.object({ day: z.string(), guests: z.number().int(), capacity: z.number().int() });

export const CateringEventSchema = z.object({
  id: IdSchema,
  number: z.string(),
  customerId: IdSchema,
  customerName: z.string(),
  customerPhone: z.string().nullable(),
  locationId: IdSchema,
  locationName: z.string(),
  contactName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  eventType: z.enum(CATERING_EVENT_TYPE_VALUES),
  title: z.string().nullable(),
  status: z.enum(CATERING_EVENT_STATUS_VALUES),
  quotationId: IdSchema.nullable(),
  quotation: z.object({ id: IdSchema, number: z.string(), status: z.string(), revision: z.number().int(), total: Money, validUntil: z.string() }).nullable(),
  termsId: IdSchema.nullable(),
  terms: TermsSchema.nullable(),
  projectId: IdSchema.nullable(),
  saleId: IdSchema.nullable(),
  closeKey: z.string().nullable(),
  contractTotal: Money,
  estimateTotal: Money,
  requoteDue: z.boolean(),
  note: z.string().nullable(),
  version: z.number().int(),
  confirmedAt: z.string().nullable(),
  confirmOverrideReason: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  cancelReason: z.string().nullable(),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  firstDay: z.string().nullable(),
  lastDay: z.string().nullable(),
  sessions: z.array(SessionSchema),
  changes: z.array(z.object({ id: IdSchema, sessionId: IdSchema.nullable(), kind: z.string(), detail: z.record(z.string(), z.unknown()), reason: z.string().nullable(), actorName: z.string().nullable(), createdAt: z.string() })),
  warnings: z.array(WarningSchema),
});

const EventSummarySchema = z.object({
  id: IdSchema,
  number: z.string(),
  title: z.string().nullable(),
  eventType: z.enum(CATERING_EVENT_TYPE_VALUES),
  status: z.enum(CATERING_EVENT_STATUS_VALUES),
  customerId: IdSchema,
  customerName: z.string(),
  customerPhone: z.string().nullable(),
  locationId: IdSchema,
  locationName: z.string(),
  contractTotal: Money,
  firstDay: z.string().nullable(),
  lastDay: z.string().nullable(),
  sessions: z.number().int(),
  guests: z.number().int(),
  createdAt: z.string(),
});

const SessionBody = z.object({
  name: z.string().trim().min(1).max(80),
  serveDate: Day,
  serveAt: Time,
  endsAt: Time.nullable().optional(),
  venue: NullableText(160),
  address: NullableText(500),
  guestsExpected: Guests,
  guestsGuaranteed: Guests.nullable().optional(),
  note: NullableText(1000),
});

export const cateringEventsFindContract = defineRoute({
  ...BASE,
  id: "catering.events.find",
  method: "GET",
  path: "/api/v1/catering/events",
  permission: [...CATERING_ROUTE_READERS],
  rateLimit: read("events"),
  querystring: z.object({
    status: z.enum([...CATERING_EVENT_STATUS_VALUES, "open", "any"]).optional(),
    locationId: IdSchema.optional(),
    customerId: IdSchema.optional(),
    from: Day.optional(),
    to: Day.optional(),
    q: z.string().trim().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
  }),
  summary: "The events, the newest first (a day range: those with a session in it)",
  response: z.object({ events: z.array(EventSummarySchema) }),
});

export const cateringEventCreateContract = defineRoute({
  ...BASE,
  id: "catering.events.create",
  method: "POST",
  status: 201,
  path: "/api/v1/catering/events",
  permission: MANAGE,
  rateLimit: write("events"),
  body: z.object({
    customerId: IdSchema,
    locationId: IdSchema,
    eventType: z.enum(CATERING_EVENT_TYPE_VALUES).nullable().optional(),
    title: NullableText(160),
    contactName: NullableText(160),
    contactPhone: NullableText(40),
    note: NullableText(2000),
    clientRequestId: ClientRequestIdSchema.nullable().optional(),
    sessions: z.array(SessionBody).min(1).max(20),
  }),
  summary: "Open a booking with its sessions (an inquiry until quoted)",
  response: CateringEventSchema,
});

export const cateringEventGetContract = defineRoute({
  ...BASE,
  id: "catering.events.get",
  method: "GET",
  path: "/api/v1/catering/events/:id",
  permission: [...CATERING_ROUTE_READERS],
  rateLimit: read("events"),
  params: IdParams,
  summary: "One event: its sessions and menus, terms, quotation, history and the capacity warnings",
  response: CateringEventSchema,
});

export const cateringEventUpdateContract = defineRoute({
  ...BASE,
  id: "catering.events.update",
  method: "PATCH",
  path: "/api/v1/catering/events/:id",
  permission: MANAGE,
  rateLimit: write("events"),
  params: IdParams,
  body: z.object({
    version: Version,
    customerId: IdSchema.optional(),
    locationId: IdSchema.optional(),
    eventType: z.enum(CATERING_EVENT_TYPE_VALUES).nullable().optional(),
    title: NullableText(160),
    contactName: NullableText(160),
    contactPhone: NullableText(40),
    note: NullableText(2000),
  }),
  summary: "Change the booking's own facts (its customer and branch only while an inquiry)",
  response: CateringEventSchema,
});

export const cateringEventQuoteContract = defineRoute({
  ...BASE,
  id: "catering.events.quote",
  method: "POST",
  path: "/api/v1/catering/events/:id/quote",
  permission: MANAGE,
  rateLimit: write("events"),
  params: IdParams,
  body: z.object({
    version: Version,
    validUntil: Day.nullable().optional(),
    terms: NullableText(4000),
    note: NullableText(2000),
    instalments: z
      .array(z.object({ label: z.string().trim().min(1).max(60), percent: z.number().gt(0).max(100), due: Day.nullable() }))
      .max(12)
      .nullable()
      .optional()
      .describe("The instalments as percents of the total, adding to 100 (none: the first advance by Settings → Catering, the rest on the first day)."),
  }),
  summary: "Quote (or re-quote) the event from its sessions' menus: one quotation, revised after",
  response: CateringEventSchema,
});

export const cateringEventConfirmContract = defineRoute({
  ...BASE,
  id: "catering.events.confirm",
  method: "POST",
  path: "/api/v1/catering/events/:id/confirm",
  permission: MANAGE,
  rateLimit: write("events"),
  params: IdParams,
  body: z.object({
    version: Version,
    override: z.object({ reason: z.string().trim().min(1).max(300) }).nullable().optional().describe("Confirm without the first advance (catering.confirm_override)."),
  }),
  summary: "Confirm the event: the quotation accepted and the first advance paid (or the override); its project made",
  response: CateringEventSchema,
});

const CancelBody = z.object({
  version: Version,
  reason: z.string().trim().min(1).max(300),
  keepOverride: MoneyIn.nullable().optional().describe("C2: keep this amount instead of the rule's."),
});

export const cateringEventCancelContract = defineRoute({
  ...BASE,
  id: "catering.events.cancel",
  method: "POST",
  path: "/api/v1/catering/events/:id/cancel",
  permission: CANCEL,
  rateLimit: write("events"),
  params: IdParams,
  body: CancelBody,
  summary: "Cancel the event before it is served: the money settled by the cancellation rule",
  response: CateringEventSchema,
});

export const cateringEventProjectContract = defineRoute({
  ...BASE,
  id: "catering.events.project",
  method: "POST",
  path: "/api/v1/catering/events/:id/project",
  permission: MANAGE,
  rateLimit: write("events"),
  params: IdParams,
  body: z.object({ version: Version }),
  summary: "Make the event's customer project now (projects were off when it was confirmed)",
  response: CateringEventSchema,
});

export const cateringSessionAddContract = defineRoute({
  ...BASE,
  id: "catering.events.sessions.add",
  method: "POST",
  path: "/api/v1/catering/events/:id/sessions",
  permission: MANAGE,
  rateLimit: write("events"),
  params: IdParams,
  body: SessionBody.extend({ version: Version }),
  summary: "Add a session to the event",
  response: CateringEventSchema,
});

export const cateringSessionUpdateContract = defineRoute({
  ...BASE,
  id: "catering.sessions.update",
  method: "PATCH",
  path: "/api/v1/catering/sessions/:id",
  permission: MANAGE,
  rateLimit: write("events"),
  params: IdParams,
  body: z.object({
    version: Version,
    name: z.string().trim().min(1).max(80).optional(),
    serveAt: Time.optional(),
    endsAt: Time.nullable().optional(),
    venue: NullableText(160),
    address: NullableText(500),
    guestsExpected: Guests.optional(),
    guestsGuaranteed: Guests.nullable().optional(),
    note: NullableText(1000),
    reason: NullableText(300).describe("Needed when the guests change after the lock day."),
  }),
  summary: "Change a planned session's time, place or guests (its day: move)",
  response: CateringEventSchema,
});

export const cateringSessionMenuContract = defineRoute({
  ...BASE,
  id: "catering.sessions.menu",
  method: "PUT",
  path: "/api/v1/catering/sessions/:id/menu",
  permission: MANAGE,
  rateLimit: write("events"),
  params: IdParams,
  body: z.object({
    version: Version,
    packages: z
      .array(
        z.object({
          packageId: IdSchema,
          unitPrice: MoneyIn.nullable().optional().describe("A price per guest for this session (none: the package's)."),
          choices: z.array(z.object({ sectionId: IdSchema, productId: IdSchema, variantId: IdSchema.nullable().optional() })).max(100),
        }),
      )
      .max(10),
    extras: z
      .array(z.object({ productId: IdSchema, variantId: IdSchema.nullable().optional(), qty: QtyIn, unitPrice: MoneyIn, note: NullableText(300) }))
      .max(50)
      .nullable()
      .optional(),
    reason: NullableText(300),
  }),
  summary: "Set a session's menu: packages with the dishes chosen, and extras",
  response: CateringEventSchema,
});

export const cateringSessionMoveContract = defineRoute({
  ...BASE,
  id: "catering.sessions.move",
  method: "POST",
  path: "/api/v1/catering/sessions/:id/move",
  permission: MANAGE,
  rateLimit: write("events"),
  params: IdParams,
  body: z.object({ version: Version, serveDate: Day, serveAt: Time.nullable().optional(), endsAt: Time.nullable().optional(), reason: NullableText(300) }),
  summary: "Move a planned session to another day (its cooking and logistics released)",
  response: CateringEventSchema,
});

export const cateringSessionCancelContract = defineRoute({
  ...BASE,
  id: "catering.sessions.cancel",
  method: "POST",
  path: "/api/v1/catering/sessions/:id/cancel",
  permission: CANCEL,
  rateLimit: write("events"),
  params: IdParams,
  body: CancelBody,
  summary: "Cancel one session (the last one cancels the event): its share settled by the cancellation rule",
  response: CateringEventSchema,
});

export const cateringSessionServedContract = defineRoute({
  ...BASE,
  id: "catering.sessions.served",
  method: "POST",
  path: "/api/v1/catering/sessions/:id/served",
  permission: MANAGE,
  rateLimit: write("events"),
  params: IdParams,
  body: z.object({ version: Version, guestsServed: Guests, note: NullableText(1000) }),
  summary: "A session served, with the guests counted (the last one makes the event served)",
  response: CateringEventSchema,
});

// ------------------------------------------------------------------ calendar

export const cateringCalendarContract = defineRoute({
  ...BASE,
  id: "catering.calendar",
  method: "GET",
  path: "/api/v1/catering/calendar",
  permission: [...CATERING_ROUTE_READERS],
  rateLimit: read("calendar"),
  querystring: z.object({ from: Day, to: Day, locationId: IdSchema.optional(), includeCancelled: z.enum(["true", "false"]).optional() }),
  summary: "The sessions of a range of days (at most 92), each day's guests and the days over the kitchen's capacity",
  response: z.object({
    from: z.string(),
    to: z.string(),
    capacity: z.number().int().nullable(),
    days: z.array(z.object({ day: z.string(), guests: z.number().int(), sessions: z.number().int(), over: z.boolean() })),
    sessions: z.array(
      z.object({
        sessionId: IdSchema,
        eventId: IdSchema,
        number: z.string(),
        title: z.string().nullable(),
        eventType: z.enum(CATERING_EVENT_TYPE_VALUES),
        eventStatus: z.enum(CATERING_EVENT_STATUS_VALUES),
        customerName: z.string(),
        locationId: IdSchema,
        name: z.string(),
        serveDate: z.string(),
        serveAt: z.string(),
        endsAt: z.string().nullable(),
        venue: z.string().nullable(),
        guests: z.number().int(),
        status: z.enum(CATERING_SESSION_STATUS_VALUES),
      }),
    ),
    warnings: z.array(WarningSchema),
  }),
});

export const cateringQuotationEventContract = defineRoute({
  ...BASE,
  id: "catering.quotations.event",
  method: "GET",
  path: "/api/v1/catering/quotations/:id/event",
  permission: [...CATERING_ROUTE_READERS, "quotations.view"],
  rateLimit: read("events"),
  params: IdParams,
  summary: "The catering event a quotation was made for (the quotation page's badge), or null",
  response: z.object({ event: z.object({ id: IdSchema, number: z.string(), status: z.string() }).nullable() }),
});

export const CATERING_CONTRACTS = [
  cateringSettingsGetContract,
  cateringSettingsSaveContract,
  cateringPackagesFindContract,
  cateringPackageGetContract,
  cateringPackageCreateContract,
  cateringPackageUpdateContract,
  cateringPackageStatusContract,
  cateringEventsFindContract,
  cateringEventCreateContract,
  cateringEventGetContract,
  cateringEventUpdateContract,
  cateringEventQuoteContract,
  cateringEventConfirmContract,
  cateringEventCancelContract,
  cateringEventProjectContract,
  cateringSessionAddContract,
  cateringSessionUpdateContract,
  cateringSessionMenuContract,
  cateringSessionMoveContract,
  cateringSessionCancelContract,
  cateringSessionServedContract,
  cateringCalendarContract,
  cateringQuotationEventContract,
] as const;
