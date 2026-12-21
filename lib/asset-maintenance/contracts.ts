import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { IdSchema, InstantSchema, Money, MoneyIn } from "@/lib/port-shims/contracts";

/**
 * BT Wave 1 Lane S (D-778; docs/business-types/00-shared-foundations.md row "maintenance"): asset maintenance, one API module
 * (`asset-maintenance`), on accounting's fixed assets. The plan feature `assets.maintenance` (CONTRACT_FEATURES
 * `assetMaintenance.`, on in every plan by default); the owner's switch Settings → Inventory `assetMaintenance` (a write while
 * off is 400; reads always answer).
 *
 * - `assetMaintenance.assets*`: the assets as maintenance lists them, one asset's history, its linked appointments resource
 *   (a downtime blocks it), and `assetMaintenance.availability` (`assetAvailable(assetId, at)`).
 * - `assetMaintenance.tickets.*`: tickets (open, edit, close with the cost and how it was paid, reopen, cancel). A cost posts
 *   through the accounting job after the commit (Dr repairs and maintenance / Cr cash, bank or payable), never inline.
 * - `assetMaintenance.plans.*`: planned service every N days, the due list, a ticket from a plan.
 * - `assetMaintenance.downtimes.*`: downtime windows (open, end, cancel) and `assetMaintenance.down`, the equipment-down list.
 *
 * An asset or record of a branch outside the member's scope is 404.
 *
 * BT Wave 2 Lane H3 (D-785): a downtime carries its notes (`notes`: bookings already made on the linked resource in its window, a
 * hotel room it could not take out of order; listed, never moved); a ticket says whether the asset's warranty covers it
 * (`underWarranty`) and carries its open downtimes' notes; `assetMaintenance.warranty.*` (an asset's warranty: one active, a new
 * one voids the old); `assetMaintenance.technicians` (the staff picker; the ticket takes `technicianId`).
 */

const MEMBER = ["member"] as const;
const SEE = ["inventory.view", "inventory.maintenance", "accounting.view"] as const;
const SEE_AVAILABILITY = ["inventory.view", "inventory.maintenance", "accounting.view", "appointments.view", "pos.access"] as const;
const WRITE = "inventory.maintenance";
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");

export const MAINTENANCE_TICKET_STATUSES = ["open", "closed", "cancelled"] as const;
export const MAINTENANCE_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const MAINTENANCE_PAID_WITH = ["cash", "bank", "payable"] as const;
export const SERVICE_PLAN_STATUSES = ["active", "paused", "ended"] as const;
export const DOWNTIME_STATUSES = ["open", "ended", "cancelled"] as const;
export const DUE_STATES = ["overdue", "today", "soon", "later"] as const;

const DowntimeNoteSchema = z.object({ kind: z.enum(["appointments", "hotel_room"]), text: z.string(), refs: z.array(z.string()).describe("The bookings' numbers.") });

const WarrantySchema = z.object({
  id: IdSchema,
  assetId: IdSchema,
  provider: z.string(),
  startsOn: Day,
  endsOn: Day,
  terms: z.string().nullable(),
  reference: z.string().nullable(),
  status: z.enum(["active", "void"]),
  state: z.enum(["covered", "expired", "not_started"]),
  daysToGo: z.number().int().describe("Days to its last day (negative once expired)."),
  createdAt: InstantSchema,
});

const AssetRowSchema = z.object({
  id: IdSchema,
  number: z.string(),
  name: z.string(),
  locationId: IdSchema.nullable(),
  locationName: z.string().nullable(),
  openTickets: z.number().int(),
  downNow: z.boolean(),
  nextDueDay: z.string().nullable(),
  resourceId: IdSchema.nullable(),
  resourceName: z.string().nullable(),
});

const AssetSchema = z.object({
  id: IdSchema,
  number: z.string(),
  name: z.string(),
  status: z.enum(["active", "disposed", "voided"]),
  locationId: IdSchema.nullable(),
  locationName: z.string().nullable(),
});

const LinkSchema = z.object({
  assetId: IdSchema,
  resourceId: IdSchema,
  resourceName: z.string(),
  resourceType: z.string(),
  locationId: IdSchema,
  linkedAt: InstantSchema,
});

const DowntimeSchema = z.object({
  id: IdSchema,
  assetId: IdSchema,
  assetName: z.string(),
  assetNumber: z.string(),
  locationId: IdSchema.nullable(),
  locationName: z.string().nullable(),
  ticketId: IdSchema.nullable(),
  ticketNumber: z.string().nullable(),
  startsAt: InstantSchema,
  endsAt: InstantSchema.nullable(),
  reason: z.string(),
  status: z.enum(DOWNTIME_STATUSES),
  resourceId: IdSchema.nullable(),
  resourceName: z.string().nullable(),
  endedAt: InstantSchema.nullable(),
  notes: z.array(DowntimeNoteSchema).describe("What it found in its way when it opened: listed, never moved."),
});

const TicketSchema = z.object({
  id: IdSchema,
  number: z.string(),
  assetId: IdSchema,
  assetName: z.string(),
  assetNumber: z.string(),
  locationId: IdSchema.nullable(),
  locationName: z.string().nullable(),
  status: z.enum(MAINTENANCE_TICKET_STATUSES),
  priority: z.enum(MAINTENANCE_PRIORITIES),
  title: z.string(),
  problem: z.string().nullable(),
  technicianId: IdSchema.nullable(),
  technicianName: z.string().nullable(),
  technician: z.string().nullable(),
  notes: z.string().nullable(),
  servicePlanId: IdSchema.nullable(),
  cost: Money,
  paidWith: z.enum(MAINTENANCE_PAID_WITH).nullable(),
  vendorName: z.string().nullable(),
  openedBy: IdSchema.nullable(),
  openedAt: InstantSchema,
  closedAt: InstantSchema.nullable(),
  closeNote: z.string().nullable(),
  reopenCount: z.number().int(),
  cancelledAt: InstantSchema.nullable(),
  can: z.object({ close: z.boolean(), reopen: z.boolean(), cancel: z.boolean(), edit: z.boolean() }),
  underWarranty: z.boolean().describe("The asset's warranty covers the day the ticket was opened."),
  warrantyProvider: z.string().nullable(),
  downNotes: z.array(DowntimeNoteSchema),
});

const TicketDetailSchema = TicketSchema.extend({
  downtimes: z.array(DowntimeSchema),
  costs: z.array(z.object({ id: IdSchema, kind: z.enum(["cost", "reversal"]), amount: Money, paidWith: z.enum(MAINTENANCE_PAID_WITH), vendorName: z.string().nullable(), posted: z.boolean(), at: InstantSchema })),
});

const PlanSchema = z.object({
  id: IdSchema,
  assetId: IdSchema,
  assetName: z.string(),
  assetNumber: z.string(),
  locationId: IdSchema.nullable(),
  locationName: z.string().nullable(),
  title: z.string(),
  everyDays: z.number().int(),
  lastDoneDay: z.string().nullable(),
  nextDueDay: z.string(),
  status: z.enum(SERVICE_PLAN_STATUSES),
  note: z.string().nullable(),
  due: z.enum(DUE_STATES).nullable(),
  openTicketId: IdSchema.nullable(),
});

const TicketBody = z.object({
  assetId: IdSchema,
  title: z.string().min(1).max(200),
  problem: z.string().max(2000).nullable().optional(),
  priority: z.enum(MAINTENANCE_PRIORITIES).optional(),
  technicianId: IdSchema.nullable().optional(),
  technicianName: z.string().max(200).nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
  servicePlanId: IdSchema.nullable().optional(),
  takeDown: z.boolean().optional().describe("Open a downtime with the ticket (from `downFrom` or now, until `downUntil` or the close)."),
  downFrom: InstantSchema.nullable().optional(),
  downUntil: InstantSchema.nullable().optional(),
  requestKey: z.string().max(100).nullable().optional(),
});

const Reason = z.object({ reason: z.string().max(500).nullable().optional() });

// ---------------------------------------------------------------- assets

export const maintenanceAssetsContract = defineRoute({
  id: "assetMaintenance.assets",
  method: "GET",
  path: "/api/v1/asset-maintenance/assets",
  auth: MEMBER,
  permission: SEE,
  rateLimit: { action: "assetMaintenance:read", preset: "browse" },
  tags: ["asset-maintenance"],
  querystring: z.object({ search: z.string().max(100).optional(), locationId: IdSchema.optional() }),
  summary: "The active fixed assets with their open tickets, downtime now, next service and resource",
  response: z.object({ assets: z.array(AssetRowSchema), enabled: z.boolean() }),
});

export const maintenanceAssetContract = defineRoute({
  id: "assetMaintenance.asset",
  method: "GET",
  path: "/api/v1/asset-maintenance/assets/:assetId",
  auth: MEMBER,
  permission: SEE,
  rateLimit: { action: "assetMaintenance:read", preset: "browse" },
  tags: ["asset-maintenance"],
  params: z.object({ assetId: IdSchema }),
  summary: "One asset's maintenance: its tickets, plans, downtimes and linked resource",
  response: z.object({ asset: AssetSchema, link: LinkSchema.nullable(), tickets: z.array(TicketSchema), plans: z.array(PlanSchema), downtimes: z.array(DowntimeSchema), available: z.boolean(), warranty: WarrantySchema.nullable() }),
});

export const maintenanceLinkContract = defineRoute({
  id: "assetMaintenance.link",
  method: "PUT",
  path: "/api/v1/asset-maintenance/assets/:assetId/resource",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  params: z.object({ assetId: IdSchema }),
  body: z.object({ resourceId: IdSchema.nullable() }),
  summary: "Link the asset to an appointments resource (null: unlink); its open downtimes block the new one",
  response: z.object({ link: LinkSchema.nullable() }),
});

export const maintenanceAvailabilityContract = defineRoute({
  id: "assetMaintenance.availability",
  method: "GET",
  path: "/api/v1/asset-maintenance/assets/:assetId/availability",
  auth: MEMBER,
  permission: SEE_AVAILABILITY,
  rateLimit: { action: "assetMaintenance:read", preset: "lenient" },
  tags: ["asset-maintenance"],
  params: z.object({ assetId: IdSchema }),
  querystring: z.object({ at: InstantSchema.optional() }),
  summary: "assetAvailable(assetId, at): whether the asset can be used at an instant (now by default)",
  response: z.object({ assetId: IdSchema, at: InstantSchema, available: z.boolean(), reason: z.enum(["down", "disposed", "voided"]).nullable(), downtime: DowntimeSchema.nullable() }),
});

// ---------------------------------------------------------------- tickets

export const maintenanceTicketsFindContract = defineRoute({
  id: "assetMaintenance.tickets.find",
  method: "GET",
  path: "/api/v1/asset-maintenance/tickets",
  auth: MEMBER,
  permission: SEE,
  rateLimit: { action: "assetMaintenance:read", preset: "browse" },
  tags: ["asset-maintenance"],
  querystring: z.object({
    status: z.enum([...MAINTENANCE_TICKET_STATUSES, "any"]).optional(),
    assetId: IdSchema.optional(),
    locationId: IdSchema.optional(),
    search: z.string().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
  }),
  summary: "The maintenance tickets (open by default), newest first",
  response: z.object({ tickets: z.array(TicketSchema) }),
});

export const maintenanceTicketGetContract = defineRoute({
  id: "assetMaintenance.tickets.get",
  method: "GET",
  path: "/api/v1/asset-maintenance/tickets/:ticketId",
  auth: MEMBER,
  permission: SEE,
  rateLimit: { action: "assetMaintenance:read", preset: "browse" },
  tags: ["asset-maintenance"],
  params: z.object({ ticketId: IdSchema }),
  summary: "A ticket with its downtimes and cost rows",
  response: TicketDetailSchema,
});

export const maintenanceTicketOpenContract = defineRoute({
  id: "assetMaintenance.tickets.open",
  method: "POST",
  path: "/api/v1/asset-maintenance/tickets",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  body: TicketBody,
  summary: "Open a maintenance ticket (MT-…)",
  description: "400 while Settings → Inventory `assetMaintenance` is off, or for an asset disposed or voided.",
  response: TicketSchema,
});

export const maintenanceTicketUpdateContract = defineRoute({
  id: "assetMaintenance.tickets.update",
  method: "PATCH",
  path: "/api/v1/asset-maintenance/tickets/:ticketId",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  params: z.object({ ticketId: IdSchema }),
  body: TicketBody.pick({ title: true, problem: true, priority: true, technicianId: true, technicianName: true, notes: true }).partial(),
  summary: "Edit an open ticket",
  response: TicketSchema,
});

export const maintenanceTicketCloseContract = defineRoute({
  id: "assetMaintenance.tickets.close",
  method: "POST",
  path: "/api/v1/asset-maintenance/tickets/:ticketId/close",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  params: z.object({ ticketId: IdSchema }),
  body: z.object({
    cost: MoneyIn,
    paidWith: z.enum(MAINTENANCE_PAID_WITH).nullable().optional(),
    vendorName: z.string().max(200).nullable().optional(),
    closeNote: z.string().max(1000).nullable().optional(),
    endDowntime: z.boolean().optional(),
  }),
  summary: "Close a ticket with its cost; the cost posts after the commit through the accounting job",
  response: TicketSchema,
});

export const maintenanceTicketReopenContract = defineRoute({
  id: "assetMaintenance.tickets.reopen",
  method: "POST",
  path: "/api/v1/asset-maintenance/tickets/:ticketId/reopen",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  params: z.object({ ticketId: IdSchema }),
  body: Reason,
  summary: "Reopen a closed ticket (its cost taken back by a reversal)",
  response: TicketSchema,
});

export const maintenanceTicketCancelContract = defineRoute({
  id: "assetMaintenance.tickets.cancel",
  method: "POST",
  path: "/api/v1/asset-maintenance/tickets/:ticketId/cancel",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  params: z.object({ ticketId: IdSchema }),
  body: Reason,
  summary: "Cancel an open ticket (its downtimes cancelled)",
  response: TicketSchema,
});

// ---------------------------------------------------------------- planned service

export const maintenancePlansDueContract = defineRoute({
  id: "assetMaintenance.plans.due",
  method: "GET",
  path: "/api/v1/asset-maintenance/plans/due",
  auth: MEMBER,
  permission: SEE,
  rateLimit: { action: "assetMaintenance:read", preset: "browse" },
  tags: ["asset-maintenance"],
  querystring: z.object({ soonDays: z.coerce.number().int().min(0).max(365).optional(), locationId: IdSchema.optional() }),
  summary: "Planned service overdue or due soon",
  response: z.object({ plans: z.array(PlanSchema) }),
});

export const maintenancePlanCreateContract = defineRoute({
  id: "assetMaintenance.plans.create",
  method: "POST",
  path: "/api/v1/asset-maintenance/plans",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  body: z.object({ assetId: IdSchema, title: z.string().min(1).max(200), everyDays: z.number().int().min(1).max(3650), startDay: Day.nullable().optional(), note: z.string().max(500).nullable().optional() }),
  summary: "Plan a service every N days",
  response: PlanSchema,
});

export const maintenancePlanUpdateContract = defineRoute({
  id: "assetMaintenance.plans.update",
  method: "PATCH",
  path: "/api/v1/asset-maintenance/plans/:planId",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  params: z.object({ planId: IdSchema }),
  body: z.object({
    title: z.string().min(1).max(200).optional(),
    everyDays: z.number().int().min(1).max(3650).optional(),
    nextDueDay: Day.nullable().optional(),
    status: z.enum(SERVICE_PLAN_STATUSES).optional(),
    note: z.string().max(500).nullable().optional(),
  }),
  summary: "Edit, pause or end a planned service",
  response: PlanSchema,
});

export const maintenancePlanTicketContract = defineRoute({
  id: "assetMaintenance.plans.ticket",
  method: "POST",
  path: "/api/v1/asset-maintenance/plans/:planId/ticket",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  params: z.object({ planId: IdSchema }),
  body: z.object({ technicianId: IdSchema.nullable().optional(), technicianName: z.string().max(200).nullable().optional(), takeDown: z.boolean().optional() }),
  summary: "Open the plan's ticket (or answer the one already open)",
  response: TicketSchema,
});

// ---------------------------------------------------------------- downtime

export const maintenanceDownContract = defineRoute({
  id: "assetMaintenance.down",
  method: "GET",
  path: "/api/v1/asset-maintenance/down",
  auth: MEMBER,
  permission: SEE_AVAILABILITY,
  rateLimit: { action: "assetMaintenance:read", preset: "browse" },
  tags: ["asset-maintenance"],
  querystring: z.object({ locationId: IdSchema.optional(), at: InstantSchema.optional() }),
  summary: "The equipment down now (or at `at`), and the downtimes still to come",
  response: z.object({ down: z.array(DowntimeSchema), upcoming: z.array(DowntimeSchema) }),
});

export const maintenanceDowntimeOpenContract = defineRoute({
  id: "assetMaintenance.downtimes.open",
  method: "POST",
  path: "/api/v1/asset-maintenance/downtimes",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  body: z.object({ assetId: IdSchema, startsAt: InstantSchema.nullable().optional(), endsAt: InstantSchema.nullable().optional(), reason: z.string().min(1).max(500), ticketId: IdSchema.nullable().optional() }),
  summary: "Take an asset out of use (from now or `startsAt`, until `endsAt` or ended)",
  response: DowntimeSchema,
});

export const maintenanceDowntimeEndContract = defineRoute({
  id: "assetMaintenance.downtimes.end",
  method: "POST",
  path: "/api/v1/asset-maintenance/downtimes/:downtimeId/end",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  params: z.object({ downtimeId: IdSchema }),
  summary: "End a downtime now (its resource unblocked)",
  response: DowntimeSchema,
});

export const maintenanceDowntimeCancelContract = defineRoute({
  id: "assetMaintenance.downtimes.cancel",
  method: "POST",
  path: "/api/v1/asset-maintenance/downtimes/:downtimeId/cancel",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  params: z.object({ downtimeId: IdSchema }),
  summary: "Cancel a downtime entered by mistake",
  response: DowntimeSchema,
});

// ---------------------------------------------------------------- BT H3 (D-785): warranty, technicians

export const maintenanceWarrantyGetContract = defineRoute({
  id: "assetMaintenance.warranty.get",
  method: "GET",
  path: "/api/v1/asset-maintenance/assets/:assetId/warranty",
  auth: MEMBER,
  permission: SEE,
  rateLimit: { action: "assetMaintenance:read", preset: "browse" },
  tags: ["asset-maintenance"],
  params: z.object({ assetId: IdSchema }),
  summary: "The asset's active warranty and the ones before it (a short list)",
  response: z.object({ warranty: WarrantySchema.nullable(), history: z.array(WarrantySchema) }),
});

export const maintenanceWarrantySaveContract = defineRoute({
  id: "assetMaintenance.warranty.save",
  method: "PUT",
  path: "/api/v1/asset-maintenance/assets/:assetId/warranty",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  params: z.object({ assetId: IdSchema }),
  body: z.object({ provider: z.string().trim().min(1).max(200), startsOn: Day, endsOn: Day, terms: z.string().max(2000).nullable().optional(), reference: z.string().max(100).nullable().optional() }),
  summary: "Save the asset's warranty (the active one before it is voided)",
  response: WarrantySchema,
});

export const maintenanceWarrantyVoidContract = defineRoute({
  id: "assetMaintenance.warranty.void",
  method: "POST",
  path: "/api/v1/asset-maintenance/assets/:assetId/warranty/void",
  auth: MEMBER,
  permission: WRITE,
  rateLimit: { action: "assetMaintenance:write", preset: "moderate" },
  tags: ["asset-maintenance"],
  params: z.object({ assetId: IdSchema }),
  body: z.object({}),
  summary: "Void the asset's active warranty (entered by mistake)",
  response: z.object({ warranty: WarrantySchema.nullable() }),
});

export const maintenanceTechniciansContract = defineRoute({
  id: "assetMaintenance.technicians",
  method: "GET",
  path: "/api/v1/asset-maintenance/technicians",
  auth: MEMBER,
  permission: SEE,
  rateLimit: { action: "assetMaintenance:read", preset: "browse" },
  tags: ["asset-maintenance"],
  querystring: z.object({ locationId: IdSchema.optional() }),
  summary: "The staff a ticket's technician is picked from (active, of the branch or everywhere; a short list)",
  response: z.object({ technicians: z.array(z.object({ id: IdSchema, name: z.string() })) }),
});

export const ASSET_MAINTENANCE_CONTRACTS = [
  maintenanceAssetsContract,
  maintenanceAssetContract,
  maintenanceLinkContract,
  maintenanceAvailabilityContract,
  maintenanceTicketsFindContract,
  maintenanceTicketGetContract,
  maintenanceTicketOpenContract,
  maintenanceTicketUpdateContract,
  maintenanceTicketCloseContract,
  maintenanceTicketReopenContract,
  maintenanceTicketCancelContract,
  maintenancePlansDueContract,
  maintenancePlanCreateContract,
  maintenancePlanUpdateContract,
  maintenancePlanTicketContract,
  maintenanceDownContract,
  maintenanceDowntimeOpenContract,
  maintenanceDowntimeEndContract,
  maintenanceDowntimeCancelContract,
  maintenanceWarrantyGetContract,
  maintenanceWarrantySaveContract,
  maintenanceWarrantyVoidContract,
  maintenanceTechniciansContract,
] as const;
