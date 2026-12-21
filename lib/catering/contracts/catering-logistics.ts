import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { decimalIn, IdSchema, InstantSchema, Money, Quantity } from "@/lib/contracts/common";

/**
 * BT Catering lane C4 (D-808; docs/business-types/19-catering.md §২ rows 12–14, 16, 18, §9). One API module
 * (`catering-logistics`) beside C1's `catering`, every route `module: "catering"` (the opt-in module, 403 MODULE_DISABLED
 * without it) and, by its id, under CONTRACT_FEATURES' `catering.logistics.` → `catering.logistics` or `catering.reports.` →
 * `catering.events`:
 *
 * - Logistics (`/api/v1/catering/logistics/*`): an event's logistics tab in one read; the equipment picker, availability (on
 *   hand − allocations whose times overlap, with who holds them), allocate (more than available only with
 *   `catering.logistics` and a reason: else 409 with the figures), release, returns (in parts: came back, damaged, lost, the
 *   customer at fault and a charge; damaged and lost leave stock as adjustments, the loss's cost goes to the event's project);
 *   the equipment still out; a session's vehicle, driver and departure (clashes come back as warnings); its staff (an HR
 *   roster shift while HR is on, else names and counts); its labour and transport written to the project once served.
 * - Reports (`/api/v1/catering/reports/*`): the reports page's strip; the event sheet (BEO) and the customer's contract as
 *   data the browser prints. The five catering reports themselves run on the report path (`/api/v1/reports/catering-*`).
 *
 * Keys: reading `catering.view`, `catering.manage` or `catering.logistics`; writing `catering.logistics` (allocating within what
 * is available also `catering.manage`); the strip `catering.reports`. Another branch's event, session or row is 404.
 */

const MEMBER = ["member"] as const;
const MODULE = "catering" as const;
const READERS = ["catering.view", "catering.manage", "catering.logistics"] as const;
const LOGISTICS = "catering.logistics" as const;
const ALLOCATORS = ["catering.logistics", "catering.manage"] as const;
const PRINT_READERS = ["catering.view", "catering.manage", "catering.logistics", "catering.payments"] as const;
const IdParams = z.object({ id: IdSchema });
const NullableText = (max: number) => z.string().trim().max(max).nullable().optional();
const QtyIn = decimalIn("quantity", { min: 0 });
const MoneyIn = decimalIn("money", { min: 0 });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");

export const CATERING_ALLOCATION_STATES = ["active", "closed", "released"] as const;
export const CATERING_STAFF_ROLE_VALUES = ["supervisor", "cook", "helper", "waiter", "driver", "cleaner", "other"] as const;
export const CATERING_STAFF_STATES = ["active", "released"] as const;

const read = (action: string) => ({ action: `catering:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `catering:${action}:write`, preset: "moderate" as const });

// ------------------------------------------------------------------ shapes

const ReturnSchema = z.object({
  id: IdSchema,
  returnedQty: Quantity,
  damagedQty: Quantity,
  lostQty: Quantity,
  customerAtFault: z.boolean(),
  charge: Money.describe("Billed to the customer on the event's final bill (C2's close)."),
  lossCost: Money.describe("The damaged and lost units' cost, written to the event's project."),
  damagedAdjustmentId: IdSchema.nullable(),
  lostAdjustmentId: IdSchema.nullable(),
  note: z.string().nullable(),
  returnedAt: InstantSchema,
});

const AllocationSchema = z.object({
  id: IdSchema,
  eventId: IdSchema,
  sessionId: IdSchema,
  locationId: IdSchema,
  productId: IdSchema,
  variantId: IdSchema.nullable(),
  productName: z.string(),
  variantName: z.string().nullable(),
  sku: z.string().nullable(),
  qty: Quantity,
  returnedQty: Quantity,
  damagedQty: Quantity,
  lostQty: Quantity,
  outstanding: Quantity.describe("Still out: allocated less what came back, was damaged or was lost."),
  outAt: InstantSchema,
  dueBackAt: InstantSchema,
  status: z.enum(CATERING_ALLOCATION_STATES),
  overrideReason: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: InstantSchema,
  returns: z.array(ReturnSchema),
});

const StaffSchema = z.object({
  id: IdSchema,
  eventId: IdSchema,
  sessionId: IdSchema,
  shiftId: IdSchema.nullable(),
  employeeId: IdSchema.nullable(),
  staffId: z.string().nullable(),
  name: z.string(),
  role: z.enum(CATERING_STAFF_ROLE_VALUES),
  headcount: z.number().int(),
  hours: Quantity.nullable(),
  cost: Money,
  status: z.enum(CATERING_STAFF_STATES),
  note: z.string().nullable(),
  shiftStartsAt: InstantSchema.nullable(),
  shiftEndsAt: InstantSchema.nullable(),
});

const SessionFactsShape = {
  id: IdSchema,
  eventId: IdSchema,
  name: z.string(),
  serveDate: Day,
  serveAt: InstantSchema.nullable(),
  endsAt: InstantSchema.nullable(),
  venue: z.string().nullable(),
  address: z.string().nullable(),
  guestsExpected: z.number().int().nullable(),
  guestsGuaranteed: z.number().int().nullable(),
  guestsServed: z.number().int().nullable(),
  status: z.string(),
  vehicleId: IdSchema.nullable(),
  driverStaffId: z.string().nullable(),
  departAt: InstantSchema.nullable(),
  sortOrder: z.number().int(),
};
const SessionFactsSchema = z.object(SessionFactsShape);

const EventFactsSchema = z.object({
  id: IdSchema,
  number: z.string(),
  customerId: IdSchema.nullable(),
  customerName: z.string().nullable(),
  customerPhone: z.string().nullable(),
  locationId: IdSchema,
  locationName: z.string().nullable(),
  contactName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  eventType: z.string().nullable(),
  status: z.string(),
  quotationId: IdSchema.nullable(),
  termsId: IdSchema.nullable(),
  projectId: IdSchema.nullable(),
  saleId: IdSchema.nullable(),
  contractTotal: Money,
  createdAt: InstantSchema.nullable(),
});

const PostedCostSchema = z.object({
  sourceKind: z.string(),
  sourceId: z.string(),
  kind: z.string(),
  day: Day,
  description: z.string(),
  amount: Money,
  status: z.string(),
});

const EventLogisticsSchema = z.object({
  eventId: IdSchema,
  number: z.string(),
  status: z.string(),
  locationId: IdSchema,
  projectId: IdSchema.nullable(),
  hrOn: z.boolean().describe("HR's roster is there to pick staff from (the `hrm` module)."),
  sessions: z.array(
    z.object({
      ...SessionFactsShape,
      vehicleName: z.string().nullable(),
      driverName: z.string().nullable(),
      defaultOutAt: InstantSchema,
      defaultDueBackAt: InstantSchema,
      equipment: z.array(AllocationSchema),
      staff: z.array(StaffSchema),
      staffCost: Money,
    }),
  ),
  costs: z.array(PostedCostSchema).describe("The logistics costs already written to the event's project."),
  can: z.object({ allocate: z.boolean(), override: z.boolean(), logistics: z.boolean() }),
});

// ------------------------------------------------------------------ the event's logistics tab

export const cateringLogisticsEventContract = defineRoute({
  id: "catering.logistics.event",
  method: "GET",
  path: "/api/v1/catering/logistics/events/:id",
  auth: MEMBER,
  permission: [...READERS],
  module: MODULE,
  rateLimit: read("logistics"),
  tags: ["catering"],
  params: IdParams,
  summary: "An event's logistics: each session's vehicle, equipment and staff, and the costs written to its project",
  response: EventLogisticsSchema,
});

// ------------------------------------------------------------------ equipment

export const cateringEquipmentPickerContract = defineRoute({
  id: "catering.logistics.equipmentPicker",
  method: "GET",
  path: "/api/v1/catering/logistics/equipment/picker",
  auth: MEMBER,
  permission: [...ALLOCATORS],
  module: MODULE,
  rateLimit: read("equipment"),
  tags: ["catering"],
  querystring: z.object({ locationId: IdSchema, q: z.string().trim().max(80).optional() }),
  summary: "Stock items of a branch to allocate as equipment (at most 30), with their on hand",
  response: z.object({ items: z.array(z.object({ productId: IdSchema, variantId: IdSchema.nullable(), name: z.string(), sku: z.string().nullable(), onHand: Quantity })) }),
});

export const cateringEquipmentAvailabilityContract = defineRoute({
  id: "catering.logistics.availability",
  method: "GET",
  path: "/api/v1/catering/logistics/equipment/availability",
  auth: MEMBER,
  permission: [...READERS],
  module: MODULE,
  rateLimit: read("equipment"),
  tags: ["catering"],
  querystring: z.object({ productId: IdSchema, variantId: IdSchema.optional(), locationId: IdSchema, outAt: InstantSchema, dueBackAt: InstantSchema, excludeAllocationId: IdSchema.optional() }),
  summary: "What of an item is free for a window: on hand less the allocations whose times overlap, with who holds them",
  response: z.object({
    productId: IdSchema,
    variantId: IdSchema.nullable(),
    locationId: IdSchema,
    onHand: Quantity,
    heldElsewhere: Quantity,
    available: Quantity,
    holders: z.array(z.object({ allocationId: IdSchema, eventId: IdSchema, eventNumber: z.string().nullable(), sessionId: IdSchema, sessionName: z.string().nullable(), outstanding: Quantity, outAt: InstantSchema, dueBackAt: InstantSchema })),
  }),
});

export const cateringEquipmentOutContract = defineRoute({
  id: "catering.logistics.equipmentOut",
  method: "GET",
  path: "/api/v1/catering/logistics/equipment/out",
  auth: MEMBER,
  permission: [...READERS, "catering.reports"],
  module: MODULE,
  rateLimit: read("equipment"),
  tags: ["catering"],
  querystring: z.object({ locationId: IdSchema.optional(), overdueOnly: z.coerce.boolean().optional() }),
  summary: "Equipment still out at events, soonest due back first (the equipment page)",
  response: z.object({
    rows: z.array(
      AllocationSchema.extend({
        eventNumber: z.string(),
        eventStatus: z.string(),
        customerName: z.string().nullable(),
        sessionName: z.string(),
        serveDate: Day,
        locationName: z.string().nullable(),
        overdue: z.boolean(),
      }),
    ),
  }),
});

export const cateringEquipmentAllocateContract = defineRoute({
  id: "catering.logistics.allocate",
  method: "POST",
  status: 201,
  path: "/api/v1/catering/logistics/allocations",
  auth: MEMBER,
  permission: [...ALLOCATORS],
  module: MODULE,
  rateLimit: write("equipment"),
  tags: ["catering"],
  body: z.object({
    sessionId: IdSchema,
    productId: IdSchema,
    variantId: IdSchema.nullable().optional(),
    qty: decimalIn("quantity", { gt: 0 }),
    outAt: InstantSchema.nullable().optional().describe("Default: the session's departure (else serving time) ."),
    dueBackAt: InstantSchema.nullable().optional().describe("Default: six hours after the session ends, else a day after it goes out."),
    overrideReason: NullableText(300).describe("Taking more than is free: `catering.logistics` alone, with this reason (audited)."),
    note: NullableText(300),
    requestKey: z.string().trim().min(8).max(80).nullable().optional().describe("A retry with the same key answers the same allocation."),
  }),
  summary: "Allocate equipment to a session",
  description: "More than is free for the window is 409 CONFLICT with the figures (`details`: onHand, heldElsewhere, available, holders) unless an override reason is sent by someone with `catering.logistics`.",
  response: AllocationSchema,
});

export const cateringEquipmentReleaseContract = defineRoute({
  id: "catering.logistics.release",
  method: "POST",
  path: "/api/v1/catering/logistics/allocations/:id/release",
  auth: MEMBER,
  permission: LOGISTICS,
  module: MODULE,
  rateLimit: write("equipment"),
  tags: ["catering"],
  params: IdParams,
  body: z.object({ reason: NullableText(300) }),
  summary: "Release an allocation nothing of which went out (it holds nothing any more)",
  response: AllocationSchema,
});

export const cateringEquipmentReturnContract = defineRoute({
  id: "catering.logistics.return",
  method: "POST",
  status: 201,
  path: "/api/v1/catering/logistics/allocations/:id/returns",
  auth: MEMBER,
  permission: LOGISTICS,
  module: MODULE,
  rateLimit: write("equipment"),
  tags: ["catering"],
  params: IdParams,
  body: z.object({
    returnedQty: QtyIn.nullable().optional(),
    damagedQty: QtyIn.nullable().optional(),
    lostQty: QtyIn.nullable().optional(),
    customerAtFault: z.boolean().nullable().optional(),
    charge: MoneyIn.nullable().optional().describe("Only when the customer was at fault: billed on the event's final bill."),
    note: NullableText(300),
    requestKey: z.string().trim().min(8).max(80).nullable().optional(),
  }),
  summary: "Record what came back of an allocation (in parts)",
  description: "Damaged and lost units leave stock as adjustments (journals after the commit); their cost goes to the event's project once. Everything accounted for closes the allocation.",
  response: AllocationSchema,
});

// ------------------------------------------------------------------ vehicle and driver

export const cateringLogisticsVehiclesContract = defineRoute({
  id: "catering.logistics.vehicles",
  method: "GET",
  path: "/api/v1/catering/logistics/vehicles",
  auth: MEMBER,
  permission: [...READERS],
  module: MODULE,
  rateLimit: read("vehicles"),
  tags: ["catering"],
  summary: "The delivery vehicles (not retired) and the staff who may drive",
  response: z.object({
    vehicles: z.array(z.object({ id: IdSchema, registration: z.string(), name: z.string().nullable(), status: z.string(), defaultDriverId: z.string().nullable() })),
    drivers: z.array(z.object({ id: z.string(), name: z.string() })),
  }),
});

export const cateringSessionVehicleContract = defineRoute({
  id: "catering.logistics.vehicle",
  method: "PUT",
  path: "/api/v1/catering/logistics/sessions/:id/vehicle",
  auth: MEMBER,
  permission: LOGISTICS,
  module: MODULE,
  rateLimit: write("vehicles"),
  tags: ["catering"],
  params: IdParams,
  body: z.object({ vehicleId: IdSchema.nullable().optional(), driverStaffId: z.string().trim().max(40).nullable().optional(), departAt: InstantSchema.nullable().optional() }),
  summary: "Set (or clear) a session's vehicle, driver and departure",
  description: "The vehicle's usual driver when none is sent. Another planned session the same day with the same vehicle or driver comes back in `warnings`; it is not refused.",
  response: z.object({ session: SessionFactsSchema, warnings: z.array(z.string()) }),
});

// ------------------------------------------------------------------ staff

const StaffBody = z.object({
  shiftId: IdSchema.nullable().optional().describe("An HR roster shift (HR on): its person, hours and the shift's times."),
  staffId: z.string().trim().max(40).nullable().optional(),
  name: NullableText(120),
  role: z.enum(CATERING_STAFF_ROLE_VALUES).nullable().optional(),
  headcount: z.number().int().min(1).max(1000).nullable().optional(),
  hours: decimalIn("quantity", { min: 0, max: 10_000 }).nullable().optional(),
  cost: MoneyIn.nullable().optional(),
  note: NullableText(300),
});

export const cateringSessionRosterContract = defineRoute({
  id: "catering.logistics.roster",
  method: "GET",
  path: "/api/v1/catering/logistics/sessions/:id/roster",
  auth: MEMBER,
  permission: [...READERS],
  module: MODULE,
  rateLimit: read("staff"),
  tags: ["catering"],
  params: IdParams,
  summary: "HR's roster shifts of the session's day and branch to pick staff from (none while HR is off)",
  response: z.object({ hrOn: z.boolean(), shifts: z.array(z.object({ id: IdSchema, employeeId: IdSchema, name: z.string(), startsAt: InstantSchema, endsAt: InstantSchema, hours: Quantity, status: z.string(), label: z.string().nullable() })) }),
});

export const cateringSessionStaffAddContract = defineRoute({
  id: "catering.logistics.staffAdd",
  method: "POST",
  status: 201,
  path: "/api/v1/catering/logistics/sessions/:id/staff",
  auth: MEMBER,
  permission: LOGISTICS,
  module: MODULE,
  rateLimit: write("staff"),
  tags: ["catering"],
  params: IdParams,
  body: StaffBody,
  summary: "Add staff to a session: a roster shift, or a name (or a group: a role and a count)",
  response: StaffSchema,
});

export const cateringSessionStaffUpdateContract = defineRoute({
  id: "catering.logistics.staffUpdate",
  method: "PUT",
  path: "/api/v1/catering/logistics/staff/:id",
  auth: MEMBER,
  permission: LOGISTICS,
  module: MODULE,
  rateLimit: write("staff"),
  tags: ["catering"],
  params: IdParams,
  body: StaffBody,
  summary: "Change a session's staff row (the fields sent)",
  response: StaffSchema,
});

export const cateringSessionStaffReleaseContract = defineRoute({
  id: "catering.logistics.staffRelease",
  method: "POST",
  path: "/api/v1/catering/logistics/staff/:id/release",
  auth: MEMBER,
  permission: LOGISTICS,
  module: MODULE,
  rateLimit: write("staff"),
  tags: ["catering"],
  params: IdParams,
  summary: "Take a staff row off the session",
  response: StaffSchema,
});

// ------------------------------------------------------------------ costs

export const cateringSessionCostsContract = defineRoute({
  id: "catering.logistics.costs",
  method: "POST",
  path: "/api/v1/catering/logistics/sessions/:id/costs",
  auth: MEMBER,
  permission: LOGISTICS,
  module: MODULE,
  rateLimit: write("costs"),
  tags: ["catering"],
  params: IdParams,
  body: z.object({ transportCost: MoneyIn.nullable().optional(), transportNote: NullableText(120) }),
  summary: "Write a served session's labour and transport to the event's project (each once)",
  description: "409 before the session was served or while the event has no project. A second press writes nothing more.",
  response: z.object({ costs: z.array(PostedCostSchema) }),
});

// ------------------------------------------------------------------ reports page and prints

export const cateringReportsSummaryContract = defineRoute({
  id: "catering.reports.summary",
  method: "GET",
  path: "/api/v1/catering/reports/summary",
  auth: MEMBER,
  permission: "catering.reports",
  module: MODULE,
  rateLimit: read("reports"),
  tags: ["catering"],
  querystring: z.object({ locationId: IdSchema.optional() }),
  summary: "The catering reports page's strip: the next 7 days' sessions, instalments overdue, equipment overdue, this month's revenue",
  response: z.object({
    today: Day,
    sessionsNext7: z.number().int(),
    guestsNext7: z.number().int(),
    instalmentsOverdue: z.number().int(),
    owedOverdue: Money,
    equipmentOverdue: z.number().int(),
    revenueThisMonth: Money,
    eventsClosedThisMonth: z.number().int(),
  }),
});

const BusinessSchema = z.object({ name: z.string(), phone: z.string().nullable(), email: z.string().nullable(), address: z.string().nullable() });

export const cateringEventSheetContract = defineRoute({
  id: "catering.reports.eventSheet",
  method: "GET",
  path: "/api/v1/catering/reports/events/:id/sheet",
  auth: MEMBER,
  permission: [...PRINT_READERS],
  module: MODULE,
  rateLimit: read("prints"),
  tags: ["catering"],
  params: IdParams,
  summary: "The event sheet (BEO) to print: each session's times, venue, guests, menu, equipment, vehicle and staff; no prices",
  response: z.object({
    business: BusinessSchema,
    printedOn: Day,
    event: EventFactsSchema,
    sessions: z.array(
      z.object({
        ...SessionFactsShape,
        vehicleName: z.string().nullable(),
        driverName: z.string().nullable(),
        menu: z.array(z.object({ id: IdSchema, sessionId: IdSchema, kind: z.string(), packageName: z.string().nullable(), sectionName: z.string().nullable(), itemName: z.string().nullable(), portionPerGuest: Quantity.nullable(), qty: Quantity, unit: z.string().nullable() })),
        equipment: z.array(AllocationSchema),
        staff: z.array(StaffSchema),
      }),
    ),
  }),
});

export const cateringEventContractContract = defineRoute({
  id: "catering.reports.contract",
  method: "GET",
  path: "/api/v1/catering/reports/events/:id/contract",
  auth: MEMBER,
  permission: [...PRINT_READERS],
  module: MODULE,
  rateLimit: read("prints"),
  tags: ["catering"],
  params: IdParams,
  summary: "The customer's contract to print: the accepted terms, the instalments and the cancellation steps",
  response: z.object({
    business: BusinessSchema,
    printedOn: Day,
    event: EventFactsSchema,
    sessions: z.array(SessionFactsSchema),
    terms: z
      .object({
        revision: z.number().int().nullable(),
        acceptedAt: z.string().nullable(),
        lines: z.array(z.object({ description: z.string(), qty: Quantity.nullable(), unitPrice: Money.nullable(), amount: Money.nullable() })),
        text: z.string().nullable(),
        total: Money,
      })
      .nullable()
      .describe("The accepted quotation's snapshot; null before a quotation was accepted."),
    instalments: z.array(z.object({ dueDate: Day, amount: Money, waived: z.boolean() })),
    cancelSteps: z.array(z.object({ daysBefore: z.number().int(), keepPercent: z.number() })).describe("Settings → Catering, latest first: cancelled this many days or more before, this percent of the contract is kept."),
  }),
});

export const cateringLogisticsContracts = [
  cateringLogisticsEventContract,
  cateringEquipmentPickerContract,
  cateringEquipmentAvailabilityContract,
  cateringEquipmentOutContract,
  cateringEquipmentAllocateContract,
  cateringEquipmentReleaseContract,
  cateringEquipmentReturnContract,
  cateringLogisticsVehiclesContract,
  cateringSessionVehicleContract,
  cateringSessionRosterContract,
  cateringSessionStaffAddContract,
  cateringSessionStaffUpdateContract,
  cateringSessionStaffReleaseContract,
  cateringSessionCostsContract,
  cateringReportsSummaryContract,
  cateringEventSheetContract,
  cateringEventContractContract,
] as const;
