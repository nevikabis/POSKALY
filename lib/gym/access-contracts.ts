import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { IdSchema, InstantSchema, listQuery, listPage, Money, MoneyIn } from "@/lib/port-shims/contracts";
import { DeviceSchema, PairingSchema } from "@/lib/restaurant/contracts/devices";
import { TAG_LABEL_FORMATS, TagSchema } from "@/lib/tags/contracts";

/**
 * BT Wave 2 G2 Gym & Club (D-782; docs/business-types/09-gym-club.md): the gate and attendance, facilities and lockers, the
 * gym's equipment and the gym reports (the type-only feature `gym.access`, CONTRACT_FEATURES `gym.access.` and `gymGate.`),
 * and the member card (`gym.cards.*`, the member records' feature `gym.members` by the `gym.` prefix). Another type's shop
 * is 403 MODULE_DISABLED.
 *
 * - The desk (`/api/v1/gym/access/*`, a member): what the gate would say (`/check`), check-in and check-out by a card, a QR,
 *   a typed member no., an RFID or fingerprint id or the customer, a manual override with its reason (`gym.override`), the
 *   entry log (paged), who is in, a plan's access (days, hours, branches, facilities, visits a day), the gate's settings,
 *   members' reader ids, the gate devices (made with a pairing code), facilities and their equipment, lockers, the equipment
 *   page (Lane S's maintenance) and the reports.
 * - A gate device (`/api/v1/gym/gate/*`, `Authorization: Device <token>` of a paired `gym_gate`): its config, a scan answered
 *   with open or deny and the reason, and its offline events in one batch (deduplicated by the device's event id; late and
 *   mismatched ones flagged, never doubled). The branch and facility come from the device, never from the request.
 *
 * Read with any gym key; written with `gym.gate`, `gym.override`, `gym.lockers` or `gym.facilities` (a locker's deposit also
 * `gym.money`). Another branch's place, visit, locker or gate is 404; another business's is never seen.
 */

const MEMBER = ["member"] as const;
const READ = ["gym.view", "gym.members", "gym.money", "gym.fitness", "gym.club", "gym.committee", "gym.gate", "gym.override", "gym.lockers", "gym.facilities"] as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const Time = z.string().regex(/^([01]?\d|2[0-4]):[0-5]\d$/, "A time as HH:MM");
const IdParams = z.object({ id: IdSchema });
const CustomerParams = z.object({ customerId: IdSchema });
const Ref = z.object({ id: IdSchema, name: z.string() });

export const GYM_ACCESS_REASONS = [
  "ok",
  "override",
  "guest",
  "repeat",
  "exit",
  "unknown_credential",
  "card_inactive",
  "not_member",
  "suspended",
  "left",
  "no_membership",
  "expired",
  "paused",
  "not_started",
  "overdue",
  "wrong_day",
  "outside_hours",
  "wrong_branch",
  "facility_not_in_plan",
  "facility_closed",
  "facility_full",
  "daily_limit",
  "guest_unpaid",
  "guest_used",
  "guest_wrong_day",
  "guest_wrong_branch",
  "guest_cancelled",
] as const;
export const GYM_CREDENTIAL_KINDS = ["card", "qr", "member_no", "rfid", "fingerprint", "guest_pass", "manual"] as const;
export const GYM_READ_KINDS = ["card", "qr", "member_no", "rfid", "fingerprint", "guest_pass"] as const;
export const GYM_ACCESS_SOURCES = ["gate", "desk", "override", "offline"] as const;
export const GYM_GATE_DIRECTIONS = ["in", "out", "both"] as const;
export const GYM_FACILITY_KINDS = ["gym_floor", "pool", "sauna", "steam", "studio", "court", "spa", "locker_room", "other"] as const;
export const GYM_LOCKER_LOCKS = ["key", "code", "card"] as const;

const read = (action: string) => ({ action: `gym:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `gym:${action}:write`, preset: "moderate" as const });
const reader = (action: string) => ({ auth: MEMBER, permission: [...READ] as [string, ...string[]], rateLimit: read(action), tags: ["gym"] as const });
const writer = (action: string, permission: string | [string, ...string[]]) => ({ auth: MEMBER, permission, rateLimit: write(action), tags: ["gym"] as const });

// ------------------------------------------------------------------ the desk

const PersonSchema = z.object({ customerId: IdSchema, name: z.string(), memberNo: z.string().nullable(), photoUrl: z.string().nullable() });

export const GateAnswerSchema = z.object({
  eventId: IdSchema,
  open: z.boolean().describe("The door opens (allowed) or stays shut (denied): what the hardware acts on."),
  decision: z.enum(["allowed", "denied"]),
  reason: z.enum(GYM_ACCESS_REASONS),
  message: z.string().describe("A short line for the gate's display or the desk."),
  direction: z.enum(["in", "out"]),
  person: PersonSchema.nullable(),
  guestName: z.string().nullable(),
  membership: z.object({ id: IdSchema, planName: z.string().nullable(), endsOn: Day.nullable() }).nullable(),
  package: z.object({ id: IdSchema, name: z.string(), visitsLeft: z.number().int(), endsOn: Day.nullable() }).nullable().describe("The person's visit pack or day pass, with the visits left now (a check-in it let in took one)."),
  visitId: IdSchema.nullable(),
  repeat: z.boolean().describe("A second read within the repeat window: the same entry, no second visit."),
  late: z.boolean(),
  mismatch: z.boolean(),
  openMs: z.number().int().nullable().describe("How long a device's relay holds the door open; null at the desk or when denied."),
  occurredAt: InstantSchema,
});

const DeskBody = z.object({
  credential: z.string().trim().max(200).optional().describe("What was scanned or typed: a member card's code, its QR, a member no., an RFID or fingerprint id, a guest pass QR (`GP-<id>`)."),
  kind: z.enum(GYM_READ_KINDS).optional().describe("What the credential is; absent: guessed (guest pass, card, member no., reader id)."),
  customerId: IdSchema.optional().describe("The customer picked by name, instead of a credential."),
  locationId: IdSchema,
  facilityId: IdSchema.nullable().optional().describe("A facility inside the branch (pool, sauna…); absent: the main entrance."),
  requestKey: z.string().trim().max(120).optional().describe("A retry with the same key answers the entry already written."),
});

export const gymAccessCheckContract = defineRoute({
  id: "gym.access.check",
  method: "POST",
  path: "/api/v1/gym/access/check",
  ...reader("access"),
  body: DeskBody.omit({ requestKey: true }),
  summary: "What the gate would say for this person here now (nothing written)",
  description: "The member page's and the desk's scan: who it is and the decision with its reason. A member card's scan writes the tag's `scanned` event (Lane S); no entry is logged.",
  response: z.object({
    credential: z.object({ kind: z.enum(GYM_CREDENTIAL_KINDS), found: z.boolean(), problem: z.string().nullable() }),
    person: PersonSchema.nullable(),
    verdict: z.object({ allowed: z.boolean(), reason: z.enum(GYM_ACCESS_REASONS), message: z.string(), membershipId: IdSchema.nullable(), planName: z.string().nullable(), endsOn: Day.nullable(), packageId: IdSchema.nullable().optional(), visitsLeft: z.number().int().nullable().optional() }),
  }),
});

export const gymAccessCheckInContract = defineRoute({
  id: "gym.access.checkIn",
  method: "POST",
  path: "/api/v1/gym/access/check-in",
  ...writer("access", ["gym.gate", "gym.override"]),
  body: DeskBody,
  summary: "Check a member in at the desk",
  description:
    "The gate's decision (membership active, expired, paused or not started; payment due; the plan's days, hours, branches, facilities and visits a day; a facility's hours and capacity), written to the entry log as `desk`. Allowed opens a visit (a second check-in within the repeat window is `repeat`, no second visit). A refusal is answered 200 with `open: false` and its reason.",
  response: GateAnswerSchema,
});

export const gymAccessCheckOutContract = defineRoute({
  id: "gym.access.checkOut",
  method: "POST",
  path: "/api/v1/gym/access/check-out",
  ...writer("access", ["gym.gate", "gym.override"]),
  body: DeskBody,
  summary: "Check a member out at the desk",
  description: "Closes the person's open visit at the place; a known person always leaves (`exit`).",
  response: GateAnswerSchema,
});

export const gymAccessOverrideContract = defineRoute({
  id: "gym.access.override",
  method: "POST",
  path: "/api/v1/gym/access/override",
  ...writer("access", "gym.override"),
  body: DeskBody.extend({ visitorName: z.string().trim().max(200).optional().describe("A visitor without a customer record."), reason: z.string().trim().min(3).max(300) }),
  summary: "Let someone in that the gate refused, with the reason",
  description: "Written as `override` with the reason and who did it; the refusal the gate would have given is kept in the entry's note.",
  response: GateAnswerSchema,
});

export const gymAccessVisitCheckOutContract = defineRoute({
  id: "gym.access.visitCheckOut",
  method: "POST",
  path: "/api/v1/gym/access/visits/:id/check-out",
  ...writer("access", ["gym.gate", "gym.override"]),
  params: IdParams,
  summary: "Check out an open visit (someone who left without scanning)",
  response: GateAnswerSchema,
});

const EntrySchema = z.object({
  id: IdSchema,
  occurredAt: InstantSchema,
  receivedAt: InstantSchema,
  locationId: IdSchema,
  locationName: z.string().nullable(),
  facilityId: IdSchema.nullable(),
  facilityName: z.string().nullable(),
  deviceId: IdSchema.nullable(),
  source: z.enum(GYM_ACCESS_SOURCES),
  direction: z.enum(["in", "out"]),
  decision: z.enum(["allowed", "denied"]),
  reason: z.enum(GYM_ACCESS_REASONS),
  message: z.string(),
  credentialKind: z.enum(GYM_CREDENTIAL_KINDS),
  credentialText: z.string().nullable().describe("What was read; a reader's id cut to its last four characters."),
  customer: Ref.nullable(),
  guestPassId: IdSchema.nullable(),
  membershipId: IdSchema.nullable(),
  visitId: IdSchema.nullable(),
  overrideReason: z.string().nullable(),
  byUserId: IdSchema.nullable(),
  late: z.boolean(),
  mismatch: z.boolean(),
  note: z.string().nullable(),
});

export const gymAccessEntriesContract = defineRoute({
  id: "gym.access.entries.list",
  method: "GET",
  path: "/api/v1/gym/access/entries",
  ...reader("access"),
  querystring: listQuery({
    locationId: IdSchema.optional(),
    facilityId: IdSchema.optional(),
    customerId: IdSchema.optional(),
    fromDay: Day.optional(),
    toDay: Day.optional(),
    decision: z.enum(["allowed", "denied"]).optional(),
    source: z.enum(GYM_ACCESS_SOURCES).optional(),
    flagged: z.enum(["true", "false"]).transform((value) => value === "true").optional().describe("Only overrides, late and mismatched offline entries."),
  }),
  summary: "The entry log, newest first",
  description: "Every decision at a gate, the desk, an override or a device's offline batch; append-only.",
  response: listPage(EntrySchema),
});

const VisitSchema = z.object({
  id: IdSchema,
  customer: Ref.nullable(),
  memberNo: z.string().nullable(),
  visitorName: z.string().nullable(),
  guestPassId: IdSchema.nullable(),
  locationId: IdSchema,
  facilityId: IdSchema.nullable(),
  facilityName: z.string().nullable(),
  checkedInAt: InstantSchema,
  checkedOutAt: InstantSchema.nullable(),
  status: z.enum(["open", "closed", "auto_closed"]),
  minutes: z.number().int().nullable(),
});

export const gymAccessInsideContract = defineRoute({
  id: "gym.access.inside",
  method: "GET",
  path: "/api/v1/gym/access/inside",
  ...reader("access"),
  querystring: z.object({ locationId: IdSchema.optional(), facilityId: IdSchema.optional() }),
  summary: "Who is in now (a short list, at most 500)",
  response: z.object({ visits: z.array(VisitSchema), count: z.number().int() }),
});

export const gymAccessVisitsOfContract = defineRoute({
  id: "gym.access.visitsOf",
  method: "GET",
  path: "/api/v1/gym/access/customers/:customerId/visits",
  ...reader("access"),
  params: CustomerParams,
  summary: "A member's last visits (a short list, at most 100)",
  response: z.object({ visits: z.array(VisitSchema) }),
});

// BT Wave 3 G3 (D-786): a member's photo taken or uploaded at the desk (the files upload path, then this route).
export const gymAccessMemberPhotoContract = defineRoute({
  id: "gym.access.members.photo",
  method: "PUT",
  path: "/api/v1/gym/access/customers/:customerId/photo",
  ...writer("access", ["gym.gate", "gym.members"]),
  params: CustomerParams,
  // BT port wave 6: Posify keeps no file registry; the desk sends the uploaded image's address (`photoUrl`, /api/upload's answer).
  body: z.object({ fileId: z.string().max(64).nullable().optional(), photoUrl: z.string().max(2048).nullable().optional() }),
  summary: "Set or clear a member's photo from the desk",
  description: "The file is a stored image of the business (`POST /files/uploads`, then completed); the member record keeps its permanent address, shown on the desk's card and in the gate's answer. `fileId: null` clears it. A customer who is not a member, or a file not found, is 404; a document or an upload not finished is 400.",
  response: z.object({ customerId: IdSchema, photoUrl: z.string().nullable() }),
});

// ------------------------------------------------------------------ settings and a plan's access

const SettingsSchema = z.object({
  denyOnDue: z.boolean(),
  dueAllowance: Money,
  graceDays: z.number().int(),
  repeatScanSeconds: z.number().int(),
  lateAfterMinutes: z.number().int(),
  autoCloseHours: z.number().int(),
});

export const gymAccessSettingsGetContract = defineRoute({ id: "gym.access.settings.get", method: "GET", path: "/api/v1/gym/access/settings", ...reader("access"), summary: "The gate's settings", response: SettingsSchema });

export const gymAccessSettingsSaveContract = defineRoute({
  id: "gym.access.settings.save",
  method: "PUT",
  path: "/api/v1/gym/access/settings",
  ...writer("access-setup", "gym.facilities"),
  body: z.object({
    denyOnDue: z.boolean().optional(),
    dueAllowance: MoneyIn.optional(),
    graceDays: z.number().int().min(0).max(60).optional(),
    repeatScanSeconds: z.number().int().min(0).max(3600).optional(),
    lateAfterMinutes: z.number().int().min(1).max(1440).optional(),
    autoCloseHours: z.number().int().min(1).max(48).optional(),
  }),
  summary: "Change the gate's settings",
  description: "Refuse a member who owes more than the allowance; grace days after a membership ends; the repeat-scan window; when an offline entry is late; when an open visit closes by itself.",
  response: SettingsSchema,
});

const PlanAccessSchema = z.object({
  planId: IdSchema,
  planName: z.string(),
  saved: z.boolean(),
  days: z.array(z.number().int()).describe("ISO weekdays, 1 Monday … 7 Sunday."),
  windows: z.array(z.object({ start: Time, end: Time })).describe("Empty: all day."),
  locationIds: z.array(IdSchema).describe("Empty: every branch."),
  allFacilities: z.boolean(),
  facilityIds: z.array(IdSchema),
  visitsPerDay: z.number().int().nullable(),
  locations: z.array(Ref),
  facilities: z.array(Ref),
});

export const gymAccessPlansContract = defineRoute({ id: "gym.access.plans", method: "GET", path: "/api/v1/gym/access/plans", ...reader("access"), summary: "Every membership plan's access (setup data, a short list)", response: z.object({ plans: z.array(PlanAccessSchema) }) });

export const gymAccessPlanGetContract = defineRoute({ id: "gym.access.plans.get", method: "GET", path: "/api/v1/gym/access/plans/:planId", ...reader("access"), params: z.object({ planId: IdSchema }), summary: "A plan's access", response: PlanAccessSchema });

export const gymAccessPlanSaveContract = defineRoute({
  id: "gym.access.plans.save",
  method: "PUT",
  path: "/api/v1/gym/access/plans/:planId",
  ...writer("access-setup", "gym.facilities"),
  params: z.object({ planId: IdSchema }),
  body: z.object({
    days: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
    windows: z.array(z.object({ start: Time, end: Time })).max(6).optional(),
    locationIds: z.array(IdSchema).max(100).optional(),
    allFacilities: z.boolean().optional(),
    facilityIds: z.array(IdSchema).max(100).optional(),
    visitsPerDay: z.number().int().min(1).max(20).nullable().optional(),
  }),
  summary: "Set what a plan opens at the gate",
  description: "A weekend plan opens Saturday and Sunday only; an off-peak plan its windows; a branch plan its branches; a basic plan no sauna. A plan never saved opens every day, all day, everywhere.",
  response: PlanAccessSchema,
});

// ------------------------------------------------------------------ readers' ids

const CredentialSchema = z.object({ id: IdSchema, customerId: IdSchema, kind: z.enum(["rfid", "fingerprint"]), hint: z.string(), label: z.string().nullable(), status: z.enum(["active", "removed"]), createdAt: InstantSchema, removedAt: InstantSchema.nullable() });

export const gymAccessCredentialsContract = defineRoute({ id: "gym.access.credentials", method: "GET", path: "/api/v1/gym/access/customers/:customerId/credentials", ...reader("access"), params: CustomerParams, summary: "A member's RFID and fingerprint ids (a short list)", response: z.object({ credentials: z.array(CredentialSchema) }) });

export const gymAccessCredentialAddContract = defineRoute({
  id: "gym.access.credentials.add",
  method: "POST",
  status: 201,
  path: "/api/v1/gym/access/customers/:customerId/credentials",
  ...writer("access", ["gym.gate", "gym.override"]),
  params: CustomerParams,
  body: z.object({ kind: z.enum(["rfid", "fingerprint"]), value: z.string().trim().min(3).max(128), label: z.string().trim().max(80).nullable().optional() }),
  summary: "Enrol an RFID card's UID or a fingerprint reader's id",
  description: "The same id active for someone else is 409.",
  response: CredentialSchema,
});

export const gymAccessCredentialRemoveContract = defineRoute({ id: "gym.access.credentials.remove", method: "POST", path: "/api/v1/gym/access/credentials/:id/remove", ...writer("access", ["gym.gate", "gym.override"]), params: IdParams, summary: "Stop a reader's id opening the gate", response: CredentialSchema });

// ------------------------------------------------------------------ gate devices

const GateSchema = z.object({
  deviceId: IdSchema,
  name: z.string(),
  status: z.enum(["pending", "paired", "revoked"]),
  locationId: IdSchema.nullable(),
  locationName: z.string().nullable(),
  facilityId: IdSchema.nullable(),
  facilityName: z.string().nullable(),
  direction: z.enum(GYM_GATE_DIRECTIONS),
  openMs: z.number().int(),
  pairedAt: InstantSchema.nullable(),
  lastSeenAt: InstantSchema.nullable(),
  revokedAt: InstantSchema.nullable(),
});

const GateConfigBody = z.object({ facilityId: IdSchema.nullable().optional(), direction: z.enum(GYM_GATE_DIRECTIONS).optional(), openMs: z.number().int().min(200).max(30_000).optional() });

export const gymAccessGatesContract = defineRoute({ id: "gym.access.gates", method: "GET", path: "/api/v1/gym/access/gates", ...reader("access"), querystring: z.object({ locationId: IdSchema.optional() }), summary: "The gate devices (a short list, at most 200)", response: z.object({ gates: z.array(GateSchema) }) });

export const gymAccessGateCreateContract = defineRoute({
  id: "gym.access.gates.create",
  method: "POST",
  status: 201,
  path: "/api/v1/gym/access/gates",
  ...writer("access-setup", "gym.facilities"),
  body: GateConfigBody.extend({ name: z.string().trim().min(1).max(80), locationId: IdSchema }),
  summary: "Make a gate device and its pairing code",
  description: "A device of kind `gym_gate` at the branch, pending until the reader pairs with the code (10 minutes, five wrong tries) at `POST /gym/gate/pair`. Revoked from Settings → Devices.",
  response: z.object({ gate: GateSchema, device: DeviceSchema, pairing: PairingSchema }),
});

export const gymAccessGateGetContract = defineRoute({ id: "gym.access.gates.get", method: "GET", path: "/api/v1/gym/access/gates/:deviceId", ...reader("access"), params: z.object({ deviceId: IdSchema }), summary: "A gate device", response: GateSchema });

export const gymAccessGateUpdateContract = defineRoute({ id: "gym.access.gates.update", method: "PUT", path: "/api/v1/gym/access/gates/:deviceId", ...writer("access-setup", "gym.facilities"), params: z.object({ deviceId: IdSchema }), body: GateConfigBody, summary: "Change what a gate guards, its direction and its relay time", response: GateSchema });

// BT Wave 3 G3 (D-786): a gate's code renewed from the gym's own Gates page (the platform's re-pair, audited).
export const gymAccessGateRenewContract = defineRoute({
  id: "gym.access.gates.renew",
  method: "POST",
  path: "/api/v1/gym/access/gates/:deviceId/renew",
  ...writer("access-setup", "gym.facilities"),
  params: z.object({ deviceId: IdSchema }),
  summary: "Give a gate device a new pairing code",
  description: "The platform's device services: a paired gate is revoked first (its reader stops at once), then a fresh code (10 minutes, five wrong tries) for `POST /gym/gate/pair`. Written to the activity log. Another branch's gate is 404.",
  response: z.object({ gate: GateSchema, device: DeviceSchema, pairing: PairingSchema, revoked: z.boolean() }),
});

// ------------------------------------------------------------------ facilities and equipment

const FacilitySchema = z.object({
  id: IdSchema,
  name: z.string(),
  kind: z.enum(GYM_FACILITY_KINDS),
  locationId: IdSchema,
  locationName: z.string().nullable(),
  capacity: z.number().int().nullable(),
  days: z.array(z.number().int()),
  opensTime: Time,
  closesTime: Time,
  note: z.string().nullable(),
  status: z.enum(["active", "closed", "removed"]),
  equipment: z.number().int(),
  lockers: z.number().int(),
  insideNow: z.number().int(),
});

const FacilityBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  kind: z.enum(GYM_FACILITY_KINDS).optional(),
  capacity: z.number().int().min(1).max(10_000).nullable().optional(),
  days: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
  opensTime: Time.optional(),
  closesTime: Time.optional(),
  note: z.string().trim().max(500).nullable().optional(),
  status: z.enum(["active", "closed"]).optional(),
});

export const gymAccessFacilitiesContract = defineRoute({ id: "gym.access.facilities", method: "GET", path: "/api/v1/gym/access/facilities", ...reader("facilities"), querystring: z.object({ locationId: IdSchema.optional(), includeRemoved: z.enum(["true", "false"]).transform((value) => value === "true").optional() }), summary: "The facilities (setup data, a short list)", response: z.object({ facilities: z.array(FacilitySchema) }) });

export const gymAccessFacilityCreateContract = defineRoute({ id: "gym.access.facilities.create", method: "POST", status: 201, path: "/api/v1/gym/access/facilities", ...writer("facilities", "gym.facilities"), body: FacilityBody.extend({ name: z.string().trim().min(1).max(120), locationId: IdSchema }), summary: "Add a facility (pool, sauna, studio…) at a branch", description: "A second facility of the same name at the branch is 409.", response: FacilitySchema });

export const gymAccessFacilityGetContract = defineRoute({ id: "gym.access.facilities.get", method: "GET", path: "/api/v1/gym/access/facilities/:id", ...reader("facilities"), params: IdParams, summary: "A facility", response: FacilitySchema });

export const gymAccessFacilityUpdateContract = defineRoute({ id: "gym.access.facilities.update", method: "PUT", path: "/api/v1/gym/access/facilities/:id", ...writer("facilities", "gym.facilities"), params: IdParams, body: FacilityBody, summary: "Change a facility's hours, capacity, or close it", response: FacilitySchema });

export const gymAccessFacilityRemoveContract = defineRoute({ id: "gym.access.facilities.remove", method: "POST", path: "/api/v1/gym/access/facilities/:id/remove", ...writer("facilities", "gym.facilities"), params: IdParams, summary: "Remove a facility (kept as removed; its equipment links end)", response: FacilitySchema });

export const gymAccessFacilityEquipmentContract = defineRoute({
  id: "gym.access.facilities.equipment",
  method: "PUT",
  path: "/api/v1/gym/access/facilities/:id/equipment",
  ...writer("facilities", "gym.facilities"),
  params: IdParams,
  body: z.object({ assetIds: z.array(IdSchema).max(500) }),
  summary: "Set a facility's equipment (fixed assets) as a whole list",
  description: "An asset linked to another facility moves here; an asset of another branch or no longer in use is 400.",
  response: z.object({ facilityId: IdSchema, assetIds: z.array(IdSchema) }),
});

// BT Wave 3 G3 (D-786): a machine's active warranty (asset maintenance's, Lane H3): who gives it, its last day, whether it covers today.
const WarrantySchema = z.object({ provider: z.string(), endsOn: Day, underWarranty: z.boolean() });

const EquipmentSchema = z.object({
  id: IdSchema,
  number: z.string(),
  name: z.string(),
  locationId: IdSchema.nullable(),
  locationName: z.string().nullable(),
  openTickets: z.number().int(),
  downNow: z.boolean(),
  nextDueDay: Day.nullable(),
  facilityId: IdSchema.nullable(),
  facilityName: z.string().nullable(),
  warranty: WarrantySchema.nullable(),
});

const TicketSummarySchema = z.object({
  id: IdSchema,
  number: z.string(),
  status: z.enum(["open", "closed", "cancelled"]),
  priority: z.enum(["low", "normal", "high", "urgent"]),
  title: z.string(),
  problem: z.string().nullable(),
  technician: z.string().nullable(),
  cost: Money,
  openedAt: InstantSchema,
  closedAt: InstantSchema.nullable(),
  /** D-786: the asset's warranty covered the day the ticket was opened (call the provider before paying a technician). */
  underWarranty: z.boolean(),
  warrantyProvider: z.string().nullable(),
});

const ServicePlanSummarySchema = z.object({ id: IdSchema, title: z.string(), everyDays: z.number().int(), nextDueDay: Day.nullable(), status: z.enum(["active", "paused", "ended"]) });

export const gymAccessEquipmentContract = defineRoute({
  id: "gym.access.equipment",
  method: "GET",
  path: "/api/v1/gym/access/equipment",
  ...reader("equipment"),
  querystring: z.object({ locationId: IdSchema.optional(), facilityId: IdSchema.optional(), search: z.string().trim().max(80).optional(), downOnly: z.enum(["true", "false"]).transform((value) => value === "true").optional() }),
  summary: "The gym's equipment with its facility, open tickets and downtime (a short list, at most 1000)",
  response: z.object({ equipment: z.array(EquipmentSchema) }),
});

export const gymAccessEquipmentGetContract = defineRoute({
  id: "gym.access.equipment.get",
  method: "GET",
  path: "/api/v1/gym/access/equipment/:assetId",
  ...reader("equipment"),
  params: z.object({ assetId: IdSchema }),
  summary: "A machine: its tickets, planned services and whether it can be used now",
  response: z.object({ asset: EquipmentSchema, tickets: z.array(TicketSummarySchema), plans: z.array(ServicePlanSummarySchema), available: z.boolean() }),
});

export const gymAccessEquipmentReportContract = defineRoute({
  id: "gym.access.equipment.report",
  method: "POST",
  status: 201,
  path: "/api/v1/gym/access/equipment/:assetId/report",
  ...writer("equipment", ["gym.facilities", "gym.gate", "gym.fitness"]),
  params: z.object({ assetId: IdSchema }),
  body: z.object({ title: z.string().trim().min(1).max(200), problem: z.string().trim().max(2000).nullable().optional(), priority: z.enum(["low", "normal", "high", "urgent"]).optional(), takeDown: z.boolean().optional(), requestKey: z.string().trim().max(100).optional() }),
  summary: "Report a broken machine (a maintenance ticket, out of use at once)",
  description: "Asset maintenance's ticket (D-778) with its downtime unless `takeDown` is false; closed with its cost from Inventory → Maintenance.",
  response: TicketSummarySchema,
});

// ------------------------------------------------------------------ lockers

const AssignmentSchema = z.object({
  id: IdSchema,
  lockerId: IdSchema,
  lockerNumber: z.string(),
  holder: z.enum(["member", "day"]),
  customer: Ref.nullable(),
  dayName: z.string().nullable(),
  startsAt: InstantSchema,
  untilOn: Day.nullable(),
  keyNo: z.string().nullable(),
  code: z.string().nullable(),
  deposit: z.object({ id: IdSchema, amount: Money, status: z.string() }).nullable(),
  status: z.enum(["active", "released"]),
  releasedAt: InstantSchema.nullable(),
  releaseNote: z.string().nullable(),
  overdue: z.boolean(),
});

const LockerSchema = z.object({
  id: IdSchema,
  number: z.string(),
  locationId: IdSchema,
  locationName: z.string().nullable(),
  facilityId: IdSchema.nullable(),
  facilityName: z.string().nullable(),
  lock: z.enum(GYM_LOCKER_LOCKS),
  status: z.enum(["available", "out_of_order", "removed"]),
  note: z.string().nullable(),
  current: AssignmentSchema.nullable(),
});

export const gymAccessLockersContract = defineRoute({
  id: "gym.access.lockers",
  method: "GET",
  path: "/api/v1/gym/access/lockers",
  ...reader("lockers"),
  querystring: z.object({ locationId: IdSchema.optional(), facilityId: IdSchema.optional(), state: z.enum(["free", "taken", "out_of_order"]).optional() }),
  summary: "The lockers and who holds each now (a branch's lockers, at most 1000)",
  response: z.object({ lockers: z.array(LockerSchema) }),
});

export const gymAccessLockersCreateContract = defineRoute({
  id: "gym.access.lockers.create",
  method: "POST",
  status: 201,
  path: "/api/v1/gym/access/lockers",
  ...writer("lockers-setup", "gym.facilities"),
  body: z.object({
    locationId: IdSchema,
    facilityId: IdSchema.nullable().optional(),
    numbers: z.array(z.string().trim().min(1).max(20)).max(500).optional(),
    from: z.number().int().min(0).max(100_000).optional().describe("The first number of a run (with `to`)."),
    to: z.number().int().min(0).max(100_000).optional(),
    prefix: z.string().trim().max(10).nullable().optional(),
    lock: z.enum(GYM_LOCKER_LOCKS).optional(),
  }),
  summary: "Add lockers: listed numbers, or a run with a prefix (B-1 … B-40)",
  description: "Up to 500, all or none; a number the branch has already is 409.",
  response: z.object({ lockers: z.array(LockerSchema) }),
});

export const gymAccessLockerUpdateContract = defineRoute({
  id: "gym.access.lockers.update",
  method: "PUT",
  path: "/api/v1/gym/access/lockers/:id",
  ...writer("lockers-setup", "gym.facilities"),
  params: IdParams,
  body: z.object({ number: z.string().trim().min(1).max(20).optional(), facilityId: IdSchema.nullable().optional(), lock: z.enum(GYM_LOCKER_LOCKS).optional(), note: z.string().trim().max(300).nullable().optional(), status: z.enum(["available", "out_of_order"]).optional() }),
  summary: "Change a locker, or put it out of order (409 while it is given)",
  response: LockerSchema,
});

export const gymAccessLockerRemoveContract = defineRoute({ id: "gym.access.lockers.remove", method: "POST", path: "/api/v1/gym/access/lockers/:id/remove", ...writer("lockers-setup", "gym.facilities"), params: IdParams, summary: "Remove a locker (409 while it is given)", response: z.object({ id: IdSchema, status: z.literal("removed") }) });

export const gymAccessLockerAssignContract = defineRoute({
  id: "gym.access.lockers.assign",
  method: "POST",
  status: 201,
  path: "/api/v1/gym/access/lockers/:id/assign",
  ...writer("lockers", "gym.lockers"),
  params: IdParams,
  body: z.object({
    holder: z.enum(["member", "day"]),
    customerId: IdSchema.nullable().optional(),
    dayName: z.string().trim().max(200).nullable().optional(),
    untilOn: Day.nullable().optional().describe("A member's rental runs to this day; a day user's ends today."),
    keyNo: z.string().trim().max(40).nullable().optional(),
    code: z.string().trim().max(40).nullable().optional(),
    depositId: IdSchema.nullable().optional().describe("A deposit already held for the customer."),
    deposit: z.object({ amount: MoneyIn, method: z.string().trim().min(1).max(40), registerSessionId: IdSchema.nullable().optional() }).nullable().optional().describe("Take a security deposit now (needs gym.money)."),
    requestKey: z.string().trim().max(120).optional(),
  }),
  summary: "Give a locker to a member or a day user",
  description: "One active assignment per locker: a second (even from two desks at once) is 409 `locker_taken`; out of order 409. A deposit is D-779's (a liability until refunded or kept).",
  response: AssignmentSchema,
});

export const gymAccessLockerReleaseContract = defineRoute({
  id: "gym.access.lockers.release",
  method: "POST",
  path: "/api/v1/gym/access/locker-assignments/:id/release",
  ...writer("lockers", "gym.lockers"),
  params: IdParams,
  body: z.object({ note: z.string().trim().max(300).nullable().optional(), refundDeposit: z.boolean().optional(), refundMethod: z.string().trim().max(40).nullable().optional() }),
  summary: "Take a locker back (its deposit refunded with it when asked, needs gym.money)",
  response: AssignmentSchema,
});

export const gymAccessLockerAssignmentsContract = defineRoute({
  id: "gym.access.lockers.assignments",
  method: "GET",
  path: "/api/v1/gym/access/locker-assignments",
  ...reader("lockers"),
  querystring: z.object({ lockerId: IdSchema.optional(), customerId: IdSchema.optional(), status: z.enum(["active", "released"]).optional(), locationId: IdSchema.optional() }),
  summary: "Locker assignments, newest first (a short list, at most 200)",
  response: z.object({ assignments: z.array(AssignmentSchema) }),
});

// ------------------------------------------------------------------ reports

const Period = z.object({ fromDay: Day.optional(), toDay: Day.optional(), locationId: IdSchema.optional() });
const PeriodOut = { fromDay: Day, toDay: Day };

export const gymAccessAttendanceContract = defineRoute({
  id: "gym.access.reports.attendance",
  method: "GET",
  path: "/api/v1/gym/access/reports/attendance",
  ...reader("reports"),
  querystring: Period,
  summary: "Daily attendance: visits, people, guests, refusals, average stay",
  description: "From the main gate's visits and the entry log, by business day; at most 92 days (the last 30 by default).",
  response: z.object({
    ...PeriodOut,
    days: z.array(z.object({ day: Day, visits: z.number().int(), people: z.number().int(), members: z.number().int(), guests: z.number().int(), denied: z.number().int(), averageMinutes: z.number().nullable() })),
    totals: z.object({ visits: z.number().int(), people: z.number().int(), guests: z.number().int(), denied: z.number().int(), averageMinutes: z.number().nullable(), averagePerDay: z.number() }),
  }),
});

export const gymAccessPeakHoursContract = defineRoute({
  id: "gym.access.reports.peakHours",
  method: "GET",
  path: "/api/v1/gym/access/reports/peak-hours",
  ...reader("reports"),
  querystring: Period.extend({ facilityId: IdSchema.optional() }),
  summary: "Peak hours: check-ins by hour and weekday",
  response: z.object({
    ...PeriodOut,
    visits: z.number().int(),
    hours: z.array(z.object({ hour: z.number().int(), visits: z.number().int(), perDay: z.number() })),
    weekdays: z.array(z.object({ weekday: z.number().int(), visits: z.number().int() })),
    peakHour: z.number().int().nullable(),
    grid: z.array(z.array(z.number().int())).describe("Visits per weekday (rows, Monday first) and hour (columns)."),
  }),
});

export const gymAccessAbsentContract = defineRoute({
  id: "gym.access.reports.absent",
  method: "GET",
  path: "/api/v1/gym/access/reports/absent",
  ...reader("reports"),
  querystring: z.object({ days: z.coerce.number().int().min(1).max(365).optional(), locationId: IdSchema.optional() }),
  summary: "Absent members: holding a current membership, not seen for N days (at most 1000)",
  response: z.object({
    days: z.number().int(),
    today: Day,
    count: z.number().int(),
    members: z.array(z.object({ customerId: IdSchema, name: z.string(), phone: z.string().nullable(), memberNo: z.string(), joinedOn: Day, lastVisitDay: Day.nullable(), daysAway: z.number().int(), planName: z.string().nullable(), endsOn: Day.nullable() })),
  }),
});

const EventRowSchema = z.object({ id: IdSchema, name: z.string(), code: z.string(), startsAt: InstantSchema, capacity: z.number().int(), registered: z.number().int(), attended: z.number().int(), fill: z.number() });

export const gymAccessClassFillContract = defineRoute({
  id: "gym.access.reports.classFill",
  method: "GET",
  path: "/api/v1/gym/access/reports/class-fill",
  ...reader("reports"),
  querystring: Period,
  summary: "Class fill: each class session's places booked, attended and no-shows; events' tickets",
  response: z.object({
    ...PeriodOut,
    sessions: z.array(z.object({ productId: IdSchema, name: z.string(), startsAt: InstantSchema, locationId: IdSchema, capacity: z.number().int(), booked: z.number().int(), attended: z.number().int(), noShows: z.number().int(), fill: z.number() })),
    classes: z.array(z.object({ productId: IdSchema, name: z.string(), sessions: z.number().int(), booked: z.number().int(), places: z.number().int(), attended: z.number().int(), fill: z.number() })),
    events: z.array(EventRowSchema),
  }),
});

export const gymAccessFacilitiesReportContract = defineRoute({
  id: "gym.access.reports.facilities",
  method: "GET",
  path: "/api/v1/gym/access/reports/facilities",
  ...reader("reports"),
  querystring: Period,
  summary: "Facility and locker use",
  response: z.object({
    ...PeriodOut,
    facilities: z.array(
      z.object({
        id: IdSchema,
        name: z.string(),
        kind: z.enum(GYM_FACILITY_KINDS),
        locationId: IdSchema,
        capacity: z.number().int().nullable(),
        status: z.enum(["active", "closed", "removed"]),
        visits: z.number().int(),
        people: z.number().int(),
        averageMinutes: z.number().nullable(),
        refusedFull: z.number().int(),
        refusedClosed: z.number().int(),
        refusedNotInPlan: z.number().int(),
        insideNow: z.number().int(),
      }),
    ),
    lockers: z.object({ lockers: z.number().int(), takenNow: z.number().int(), freeNow: z.number().int(), outOfOrder: z.number().int(), given: z.number().int(), givenToMembers: z.number().int(), givenForTheDay: z.number().int(), overdue: z.number().int(), depositsHeld: Money }),
  }),
});

export const gymAccessEquipmentReportsContract = defineRoute({
  id: "gym.access.reports.equipment",
  method: "GET",
  path: "/api/v1/gym/access/reports/equipment",
  ...reader("reports"),
  querystring: Period,
  summary: "Equipment down, tickets, maintenance cost and hours down",
  response: z.object({
    ...PeriodOut,
    assets: z.array(
      z.object({
        id: IdSchema,
        number: z.string(),
        name: z.string(),
        locationId: IdSchema.nullable(),
        facilityId: IdSchema.nullable(),
        facilityName: z.string().nullable(),
        downNow: z.boolean(),
        openTickets: z.number().int(),
        ticketsOpened: z.number().int(),
        ticketsUnderWarranty: z.number().int(),
        warranty: WarrantySchema.nullable(),
        maintenanceCost: Money,
        hoursDown: z.number(),
        nextDueDay: Day.nullable(),
      }),
    ),
    totals: z.object({ assets: z.number().int(), downNow: z.number().int(), ticketsOpened: z.number().int(), ticketsUnderWarranty: z.number().int(), underWarranty: z.number().int(), maintenanceCost: Money, hoursDown: z.number() }),
  }),
});

export const gymAccessGuestsReportContract = defineRoute({
  id: "gym.access.reports.guests",
  method: "GET",
  path: "/api/v1/gym/access/reports/guests",
  ...reader("reports"),
  querystring: Period,
  summary: "Guests: passes free, due, paid and used at the gate; the members who bring most",
  response: z.object({
    ...PeriodOut,
    totals: z.object({ passes: z.number().int(), free: z.number().int(), due: z.number().int(), paid: z.number().int(), cancelled: z.number().int(), entered: z.number().int(), feesPaid: Money, feesDue: Money }),
    days: z.array(z.object({ day: Day, passes: z.number().int() })),
    topHosts: z.array(z.object({ customerId: IdSchema, name: z.string(), passes: z.number().int() })),
  }),
});

// Gym & Club fixes (D19): the member reports: active now, ending within 30 days, renewed and not renewed in the period.
export const gymAccessMembersReportContract = defineRoute({
  id: "gym.access.reports.members",
  method: "GET",
  path: "/api/v1/gym/access/reports/members",
  ...reader("reports"),
  querystring: Period.extend({ kind: z.enum(["active", "ending", "renewed", "notRenewed"]).optional() }),
  summary: "Members: active, ending soon, renewed and not renewed in a period",
  response: z.object({
    ...PeriodOut,
    kind: z.enum(["active", "ending", "renewed", "notRenewed"]),
    members: z.array(z.object({ id: IdSchema, customerId: IdSchema, name: z.string(), memberNo: z.string().nullable(), phone: z.string().nullable(), planName: z.string(), startsOn: Day, endsOn: Day, status: z.string() })),
    totals: z.object({ members: z.number().int() }),
  }),
});

export const gymAccessEventsReportContract = defineRoute({
  id: "gym.access.reports.events",
  method: "GET",
  path: "/api/v1/gym/access/reports/events",
  ...reader("reports"),
  querystring: Period,
  summary: "Events: places, registered, attended, no-shows and fees",
  response: z.object({
    ...PeriodOut,
    events: z.array(
      EventRowSchema.extend({ kind: z.string(), status: z.string(), members: z.number().int(), guests: z.number().int(), noShows: z.number().int(), feesPaid: Money, feesDue: Money }),
    ),
    totals: z.object({ events: z.number().int(), registered: z.number().int(), attended: z.number().int(), feesPaid: Money, feesDue: Money }),
  }),
});

export const gymAccessGuestPassQrContract = defineRoute({
  id: "gym.access.guestPassQr",
  method: "GET",
  path: "/api/v1/gym/access/guest-passes/:id/qr",
  ...reader("access"),
  params: IdParams,
  summary: "What a guest pass's QR carries, for the desk to print or show",
  response: z.object({ code: z.string() }),
});

// ------------------------------------------------------------------ the member card (gym.members)

const CardWriters: [string, ...string[]] = ["gym.members", "gym.gate"];

export const gymCardsOfContract = defineRoute({ id: "gym.cards.of", method: "GET", path: "/api/v1/gym/cards/customers/:customerId", ...reader("cards"), params: CustomerParams, summary: "A member's cards, the active one first (a short list)", response: z.object({ cards: z.array(TagSchema) }) });

export const gymCardIssueContract = defineRoute({
  id: "gym.cards.issue",
  method: "POST",
  status: 201,
  path: "/api/v1/gym/cards/customers/:customerId",
  ...writer("cards", CardWriters),
  params: CustomerParams,
  body: z.object({ code: z.string().trim().max(64).nullable().optional().describe("The code already printed or encoded on the card (an RFID card's UID); absent: the next MC- number."), locationId: IdSchema.nullable().optional(), note: z.string().trim().max(300).nullable().optional() }),
  summary: "Issue a member's card (a member_card tag)",
  description: "One active card per customer: a second is 409. The customer must be a member (400). Needs Settings → Inventory → Tags on.",
  response: TagSchema,
});

export const gymCardReplaceContract = defineRoute({
  id: "gym.cards.replace",
  method: "POST",
  path: "/api/v1/gym/cards/:tagId/replace",
  ...writer("cards", CardWriters),
  params: z.object({ tagId: IdSchema }),
  body: z.object({ lost: z.boolean().optional(), reason: z.string().trim().max(300).nullable().optional(), code: z.string().trim().max(64).nullable().optional(), locationId: IdSchema.nullable().optional(), reissue: z.boolean().optional() }),
  summary: "Replace a member's card (lost or worn); the old one stops opening the gate",
  response: TagSchema,
});

export const gymCardPrintContract = defineRoute({
  id: "gym.cards.print",
  method: "POST",
  path: "/api/v1/gym/cards/print",
  ...writer("cards", CardWriters),
  body: z.object({ tagIds: z.array(IdSchema).min(1).max(200), format: z.enum(TAG_LABEL_FORMATS).optional(), copies: z.number().int().min(1).max(10).optional(), locationId: IdSchema.nullable().optional(), targetDeviceId: IdSchema.nullable().optional() }),
  summary: "Print member cards (barcode and QR of the card's code)",
  description: "A `label` print job at the branch or printer device; the labels are answered either way for the browser.",
  response: z.object({ labels: z.array(z.object({ code: z.string(), barcode: z.string().nullable(), qr: z.string().nullable(), title: z.string(), subtitle: z.string().nullable() })), format: z.enum(TAG_LABEL_FORMATS), copies: z.number().int(), printJobId: IdSchema.nullable() }),
});

// ------------------------------------------------------------------ a gate device

export const gymGatePairContract = defineRoute({
  id: "gymGate.pair",
  method: "POST",
  path: "/api/v1/gym/gate/pair",
  // The code is the credential: a reader signed in as no one.
  auth: ["anonymous", "member"],
  exposure: "public",
  bodyLimit: 4096,
  headers: [{ name: "X-Tenant-Handle", required: true, description: "The business that issued the code." }],
  tags: ["gym"],
  summary: "Pair a gym gate device with its code",
  description:
    "Trades a gate's code (from `POST /gym/access/gates`) for its device token, sent as `Authorization: Device <token>` on `/gym/gate/*`; every other route refuses it. A code issued for another kind of device is refused as a wrong code and is not used up.",
  body: z.object({ code: z.string().trim().length(8), name: z.string().trim().max(80).optional() }),
  response: z.object({ token: z.string().describe("`pdt.<handle>.<secret>`; kept by the reader."), device: z.object({ id: IdSchema, name: z.string(), locationId: IdSchema }) }),
});

const GateConfigSchema = z.object({
  deviceId: IdSchema,
  name: z.string(),
  locationId: IdSchema,
  facilityId: IdSchema.nullable(),
  direction: z.enum(GYM_GATE_DIRECTIONS),
  openMs: z.number().int(),
  repeatScanSeconds: z.number().int(),
  serverTime: InstantSchema.describe("The server's clock, for the reader's own (offline events carry the reader's time)."),
});

export const gymGateConfigContract = defineRoute({
  id: "gymGate.config",
  method: "GET",
  path: "/api/v1/gym/gate/config",
  auth: ["device"],
  rateLimit: { action: "gym:gate:config", preset: "browse" },
  tags: ["gym"],
  summary: "The paired gate's place, direction and relay time",
  description: "A device of another kind, a revoked one or one at no branch is 403.",
  response: GateConfigSchema,
});

export const gymGateScanContract = defineRoute({
  id: "gymGate.scan",
  method: "POST",
  path: "/api/v1/gym/gate/scan",
  auth: ["device"],
  rateLimit: { action: "gym:gate:scan", preset: "lenient" },
  bodyLimit: 4096,
  tags: ["gym"],
  body: z.object({
    credential: z.string().trim().min(1).max(200).describe("What the reader read: a card's code or QR, an RFID UID, a fingerprint id, a member no., a guest pass QR."),
    kind: z.enum(GYM_READ_KINDS).optional(),
    direction: z.enum(["in", "out"]).optional().describe("A two-way gate's side; a one-way gate's own direction wins."),
    deviceEventId: z.string().trim().min(1).max(80).optional().describe("The reader's id of this read: a resend answers the first."),
  }),
  summary: "A read at the gate: open or deny, with the reason",
  description: "The same decision as the desk's, written as `gate`; refusals are 200 with `open: false`.",
  response: GateAnswerSchema,
});

export const gymGateOfflineContract = defineRoute({
  id: "gymGate.offline",
  method: "POST",
  path: "/api/v1/gym/gate/events",
  auth: ["device"],
  rateLimit: { action: "gym:gate:offline", preset: "moderate" },
  bodyLimit: 512 * 1024,
  tags: ["gym"],
  body: z.object({
    events: z
      .array(
        z.object({
          deviceEventId: z.string().trim().min(1).max(80),
          occurredAt: InstantSchema,
          credential: z.string().trim().min(1).max(200),
          kind: z.enum(GYM_READ_KINDS).nullable().optional(),
          direction: z.enum(["in", "out"]),
          decision: z.enum(["allowed", "denied"]).describe("What the reader did while offline."),
        }),
      )
      .min(1)
      .max(500),
  }),
  summary: "A reader's offline events, sent in one batch",
  description:
    "Each event is written once (the reader's event id per device): a batch sent twice records nothing the second time. Written oldest first with the reader's decision and the server's reason; `late` when it arrived after the late minutes, `mismatch` when the server would have decided otherwise; an entry for someone already inside is `repeat`. A time in the future or older than 30 days is refused.",
  response: z.object({
    recorded: z.number().int(),
    duplicates: z.number().int(),
    rejected: z.number().int(),
    results: z.array(
      z.object({
        deviceEventId: z.string(),
        status: z.enum(["recorded", "duplicate", "rejected"]),
        eventId: IdSchema.nullable(),
        decision: z.enum(["allowed", "denied"]).nullable(),
        reason: z.enum(GYM_ACCESS_REASONS).nullable(),
        late: z.boolean(),
        mismatch: z.boolean(),
        problem: z.string().nullable(),
      }),
    ),
  }),
});

export const GYM_ACCESS_CONTRACTS = [
  gymAccessCheckContract,
  gymAccessCheckInContract,
  gymAccessCheckOutContract,
  gymAccessOverrideContract,
  gymAccessVisitCheckOutContract,
  gymAccessEntriesContract,
  gymAccessInsideContract,
  gymAccessVisitsOfContract,
  gymAccessMemberPhotoContract,
  gymAccessGateRenewContract,
  gymAccessSettingsGetContract,
  gymAccessSettingsSaveContract,
  gymAccessPlansContract,
  gymAccessPlanGetContract,
  gymAccessPlanSaveContract,
  gymAccessCredentialsContract,
  gymAccessCredentialAddContract,
  gymAccessCredentialRemoveContract,
  gymAccessGatesContract,
  gymAccessGateCreateContract,
  gymAccessGateGetContract,
  gymAccessGateUpdateContract,
  gymAccessFacilitiesContract,
  gymAccessFacilityCreateContract,
  gymAccessFacilityGetContract,
  gymAccessFacilityUpdateContract,
  gymAccessFacilityRemoveContract,
  gymAccessFacilityEquipmentContract,
  gymAccessEquipmentContract,
  gymAccessEquipmentGetContract,
  gymAccessEquipmentReportContract,
  gymAccessLockersContract,
  gymAccessLockersCreateContract,
  gymAccessLockerUpdateContract,
  gymAccessLockerRemoveContract,
  gymAccessLockerAssignContract,
  gymAccessLockerReleaseContract,
  gymAccessLockerAssignmentsContract,
  gymAccessAttendanceContract,
  gymAccessPeakHoursContract,
  gymAccessAbsentContract,
  gymAccessClassFillContract,
  gymAccessFacilitiesReportContract,
  gymAccessEquipmentReportsContract,
  gymAccessGuestsReportContract,
  gymAccessEventsReportContract,
  gymAccessMembersReportContract,
  gymAccessGuestPassQrContract,
  gymCardsOfContract,
  gymCardIssueContract,
  gymCardReplaceContract,
  gymCardPrintContract,
  gymGatePairContract,
  gymGateConfigContract,
  gymGateScanContract,
  gymGateOfflineContract,
] as const;
