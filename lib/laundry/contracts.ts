import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { Cost, decimalIn, IdSchema, InstantSchema, Money, MoneyIn, Quantity, Rate } from "@/lib/port-shims/contracts";

/**
 * BT L Laundry (D-780; docs/business-types/11-laundry.md). Two type-only features (F1, D-751), a laundry's alone; another
 * type's shop is 403 MODULE_DISABLED (CONTRACT_FEATURES):
 *
 * - `laundry.*` → `laundry.garments`: the settings and routes (`/api/v1/laundry/settings`, `/routes`), a job's garments,
 *   its laundry details and its deliveries (`/jobs/:jobId/garments`, `/profile`, `/deliveries`: some garments now, the rest
 *   later), garments by number or word, one garment with its stages and QC (`/garments*`), stains and damage
 *   (`/garments/:id/marks`), moving garments on (`/garments/move`), the quality check (`/garments/:id/qc`, `laundry.qc`),
 *   a department's queue (`/queues/:department`), packages (`/packages`), a customer's addresses and preferences
 *   (`/customers/:customerId`), lost or wrong garment complaints (`/complaints`, settled with `laundry.claims`).
 * - `laundry.batches.*` → `laundry.batches`: wash batches, their chemicals out of stock and cost, finish, fail, re-run.
 *
 * BT Wave 2 Lane L2 (D-783): garment tags (`/garments/scan`, `/garments/labels`: Lane S's tag registry, the garment's number
 * as the code), the machine register (`/machines*`, ids `laundry.batches.machines.*` so `laundry.batches` gates them; a
 * breakdown opens Lane S's ticket), riders and pickups and drop-offs (`/riders*`, `/errands*`: a rider's own runs with
 * `laundry.rider`), the operations report (`/reports/operations`, `jobs.manage`). A batch names its machine and load.
 *
 * Who acts is the job card's person: a member at a browser or someone on a paired till (`jobs.view` reads, `jobs.update`
 * moves, `jobs.complete` hands over, `jobs.manage` the settings, routes and packages). Another branch's garment, batch or
 * complaint is 404; another business's is never seen. The job's money stays the job card's: its hand over
 * (`jobCards.handover`) bills every line and refuses while a garment still here is not ready or has not passed QC.
 */

const ACTORS = ["member", "operator"] as const;
type Keys = string | readonly [string, ...string[]];
const read = (permission: Keys) => ({ auth: ACTORS, permission, rateLimit: { action: "laundry:read", preset: "browse" as const }, tags: ["laundry"] as const });
const write = (permission: Keys) => ({ auth: ACTORS, permission, rateLimit: { action: "laundry:write", preset: "moderate" as const }, tags: ["laundry"] as const });

export const LAUNDRY_DEPARTMENT_VALUES = ["sorting", "spotting", "wash", "dry_clean", "dry", "iron", "press", "fold", "repair", "qc", "packing"] as const;
export const LAUNDRY_BATCH_DEPARTMENT_VALUES = ["wash", "dry_clean", "dry"] as const;
export const LAUNDRY_GARMENT_STATUS_VALUES = ["received", "in_process", "ready", "delivered", "lost", "void"] as const;
export const LAUNDRY_MARK_KIND_VALUES = ["stain", "damage", "tear", "missing_button", "missing_zip", "colour_bleed", "shrink_risk", "other"] as const;
export const LAUNDRY_STAIN_TYPE_VALUES = ["oil", "ink", "wine", "blood", "food", "rust", "sweat", "paint", "makeup", "mud", "unknown"] as const;
export const LAUNDRY_COMPLAINT_KIND_VALUES = ["lost", "wrong_garment", "damaged", "other"] as const;

const Department = z.enum(LAUNDRY_DEPARTMENT_VALUES);
const BatchDepartment = z.enum(LAUNDRY_BATCH_DEPARTMENT_VALUES);
const GarmentStatus = z.enum(LAUNDRY_GARMENT_STATUS_VALUES);
const QcState = z.enum(["pending", "passed", "failed"]);
const MarkKind = z.enum(LAUNDRY_MARK_KIND_VALUES);
const StainType = z.enum(LAUNDRY_STAIN_TYPE_VALUES);
const MarkStage = z.enum(["intake", "process", "handover"]);
const RowStatus = z.enum(["active", "archived"]);
const Starch = z.enum(["none", "light", "medium", "heavy"]);
const Finish = z.enum(["fold", "hanger"]);
const PackageKind = z.enum(["household", "hotel", "corporate"]);
const BatchStatus = z.enum(["open", "running", "done", "failed", "cancelled"]);
const ComplaintKind = z.enum(LAUNDRY_COMPLAINT_KIND_VALUES);
const ComplaintStatus = z.enum(["open", "settled", "rejected"]);
const Liability = z.enum(["shop", "customer", "shared", "none"]);
const Settlement = z.enum(["payout", "store_credit", "none"]);
const Text = (max: number) => z.string().trim().max(max);
const NullableText = (max: number) => z.string().trim().max(max).nullable().optional();
const IdParams = z.object({ id: IdSchema });
const JobParams = z.object({ jobId: IdSchema });
const CustomerParams = z.object({ customerId: IdSchema });
const StatusBody = z.object({ status: RowStatus });
const ReasonBody = z.object({ reason: Text(500).min(1) });
const Pin = z.object({ x: z.number().min(0).max(100), y: z.number().min(0).max(100) });
const Limit = z.coerce.number().int().min(1).max(200).optional();

// ------------------------------------------------------------------ settings and routes

/** BT L3 (D-787): when the door code is sent; a rider's cash warning. */
const CodeSendAt = z.enum(["booking", "out"]);
const CodeChannel = z.enum(["whatsapp", "sms"]);
const CashWarning = z.enum(["over_limit", "too_old"]);

const SettingsSchema = z.object({
  minimumOrder: Money.describe("The shop's minimum order per job; \"0\": none."),
  minimumLabel: z.string().describe("The top-up line's text on the job and its sale."),
  qcRequired: z.boolean().describe("A garment passes QC before it is ready and handed over."),
  pickupCharge: Money.describe("BT L2: a pickup's charge on the job; \"0\": free."),
  deliveryCharge: Money.describe("BT L2: a drop-off's charge on the job; \"0\": free."),
  freeDeliveryOver: Money.nullable().describe("No pickup or delivery charge once the job's garments come to this much; null: always charged."),
  deliveryLabel: z.string().describe("The charge line's text on the job and its sale."),
  codeSendAt: CodeSendAt.describe("BT L3: when a drop-off's door code goes to the customer by SMS or WhatsApp: at booking, or when the rider leaves."),
  riderCashLimit: Money.nullable().describe("BT L3: a rider holding more cash than this is warned; null: no amount limit."),
  riderCashHours: z.number().int().nullable().describe("BT L3: a rider holding cash longer than this many hours is warned; null: no age limit."),
});

export const laundrySettingsGetContract = defineRoute({ id: "laundry.settings.get", method: "GET", path: "/api/v1/laundry/settings", ...read("jobs.view"), summary: "The laundry settings", response: SettingsSchema });

export const laundrySettingsSaveContract = defineRoute({
  id: "laundry.settings.save",
  method: "PUT",
  path: "/api/v1/laundry/settings",
  ...write("jobs.manage"),
  body: z.object({
    minimumOrder: MoneyIn.optional(),
    minimumLabel: Text(120).min(1).optional(),
    qcRequired: z.boolean().optional(),
    pickupCharge: MoneyIn.optional(),
    deliveryCharge: MoneyIn.optional(),
    freeDeliveryOver: MoneyIn.nullable().optional(),
    deliveryLabel: Text(120).min(1).optional(),
    codeSendAt: CodeSendAt.optional(),
    riderCashLimit: MoneyIn.nullable().optional(),
    riderCashHours: z.number().int().min(1).max(720).nullable().optional(),
  }),
  summary: "Change the laundry settings (what is sent; the rest stays)",
  response: SettingsSchema,
});

const RouteSchema = z.object({ id: IdSchema, name: z.string(), stages: z.array(Department), status: RowStatus });
const RouteBody = z.object({ name: Text(80).min(1), stages: z.array(Department).min(1).max(12) });

export const laundryRoutesFindContract = defineRoute({
  id: "laundry.routes.find",
  method: "GET",
  path: "/api/v1/laundry/routes",
  ...read("jobs.view"),
  querystring: z.object({ includeArchived: z.enum(["0", "1"]).optional() }),
  summary: "The service routes (the starting four are made on the first read)",
  response: z.object({ routes: z.array(RouteSchema) }),
});

export const laundryRouteCreateContract = defineRoute({ id: "laundry.routes.create", method: "POST", status: 201, path: "/api/v1/laundry/routes", ...write("jobs.manage"), body: RouteBody, summary: "Add a service route", description: "One active route per name (any case); each department once.", response: RouteSchema });
export const laundryRouteUpdateContract = defineRoute({ id: "laundry.routes.update", method: "PUT", path: "/api/v1/laundry/routes/:id", ...write("jobs.manage"), params: IdParams, body: RouteBody, summary: "Change a service route", description: "Garments already taken in keep the route they were given.", response: RouteSchema });
export const laundryRouteStatusContract = defineRoute({ id: "laundry.routes.status", method: "POST", path: "/api/v1/laundry/routes/:id/status", ...write("jobs.manage"), params: IdParams, body: StatusBody, summary: "Archive a route or bring it back", response: RouteSchema });

// ------------------------------------------------------------------ garments

const MarkSchema = z.object({
  id: IdSchema,
  garmentId: IdSchema,
  kind: MarkKind,
  stainType: StainType.nullable(),
  place: z.string().nullable(),
  note: z.string().nullable(),
  photoKey: z.string().nullable().describe("A stored file's key (the files upload); the page signs the link."),
  photoName: z.string().nullable(),
  pin: Pin.nullable(),
  stage: MarkStage,
  status: z.enum(["active", "void"]),
  label: z.string().describe("\"Ink stain, left cuff\""),
  createdAt: InstantSchema,
});

const MarkBody = z.object({
  kind: MarkKind,
  stainType: StainType.nullable().optional(),
  place: NullableText(120),
  note: NullableText(500),
  photoKey: NullableText(500),
  photoName: NullableText(200),
  pin: Pin.nullable().optional(),
  stage: MarkStage.optional(),
});

export const GarmentSchema = z.object({
  id: IdSchema,
  number: z.string().describe("G-000001, the tag's number"),
  jobId: IdSchema,
  jobNumber: z.string(),
  jobLineId: IdSchema.nullable(),
  customerId: IdSchema,
  customerName: z.string(),
  locationId: IdSchema,
  kind: z.string(),
  colour: z.string().nullable(),
  brand: z.string().nullable(),
  fabric: z.string().nullable(),
  service: z.string(),
  stages: z.array(Department),
  stageIndex: z.number().int().describe("-1 before the first department; stages.length once ready."),
  department: Department.nullable(),
  status: GarmentStatus,
  qcState: QcState,
  rewashCount: z.number().int(),
  bleedRisk: z.boolean(),
  note: z.string().nullable(),
  deliveredAt: InstantSchema.nullable(),
  marks: z.array(MarkSchema),
  weightKg: Quantity.nullable().describe("BT L2: its weight in kg when weighed at intake."),
  tagCode: z.string().nullable().describe("BT L2: the code of its active printed tag (null: none, or Tags are off)."),
  createdAt: InstantSchema,
  updatedAt: InstantSchema,
});

const ProfileSchema = z.object({
  jobId: IdSchema,
  packageId: IdSchema.nullable(),
  packageName: z.string().nullable(),
  addressId: IdSchema.nullable(),
  address: z.string().nullable(),
  preferences: z.object({ starch: Starch.nullable(), finish: Finish.nullable(), note: z.string().nullable() }).nullable(),
  minimumOrder: Money,
  minimumTopUp: Money.describe("The top-up line's amount now; \"0\" while the garments reach the minimum."),
  deliveryCharge: Money.describe("BT L2: the job's pickup and delivery charge line now; \"0\": none."),
});

const JobGarmentsSchema = z.object({
  jobId: IdSchema,
  garments: z.array(GarmentSchema),
  counts: z.object({ all: z.number().int(), ready: z.number().int(), delivered: z.number().int(), inProcess: z.number().int(), received: z.number().int(), lost: z.number().int() }),
  profile: ProfileSchema.nullable(),
  warnings: z.array(z.string()).describe("Stains, damage and colour-bleed risks to read out at intake and hand over."),
});

export const laundryJobGarmentsGetContract = defineRoute({ id: "laundry.jobGarments.get", method: "GET", path: "/api/v1/laundry/jobs/:jobId/garments", ...read("jobs.view"), params: JobParams, summary: "A job's garments, their counts, its laundry details and the warnings", response: JobGarmentsSchema });

export const laundryGarmentsIntakeContract = defineRoute({
  id: "laundry.garments.intake",
  method: "POST",
  status: 201,
  path: "/api/v1/laundry/jobs/:jobId/garments",
  ...write("jobs.update"),
  idempotency: "required",
  params: JobParams,
  body: z.object({
    garments: z
      .array(
        z.object({
          kind: Text(80).min(1),
          colour: NullableText(60),
          brand: NullableText(80),
          fabric: NullableText(60),
          service: NullableText(80).describe("The route's name; default: the customer's default service."),
          jobLineId: IdSchema.nullable().optional().describe("An existing line of the job; else a line is made for the garment."),
          price: MoneyIn.nullable().optional().describe("The new line's price; default: the package's rate, else the service product's price."),
          productId: IdSchema.nullable().optional(),
          note: NullableText(500),
          marks: z.array(MarkBody).max(20).optional(),
          weightKg: decimalIn("quantity", { gt: 0 }).nullable().optional().describe("BT L2: its weight in kg (a batch's load adds them up)."),
        }),
      )
      .min(1)
      .max(200),
  }),
  summary: "Take garments in on a job: numbered, routed, their stains and damage noted",
  description:
    "Each garment gets its number from the business's numbering and, with Tags on (Settings → Inventory), a printed tag carrying that number. The minimum order's top-up line follows. A retry with the same Idempotency-Key answers the first call's garments.",
  response: z.object({ garments: z.array(GarmentSchema), replayed: z.boolean() }),
});

export const laundryJobProfileSaveContract = defineRoute({
  id: "laundry.jobProfile.save",
  method: "PUT",
  path: "/api/v1/laundry/jobs/:jobId/profile",
  ...write("jobs.update"),
  params: JobParams,
  body: z.object({ packageId: IdSchema.nullable().optional(), addressId: IdSchema.nullable().optional(), starch: Starch.nullable().optional(), finish: Finish.nullable().optional(), note: NullableText(500) }),
  summary: "Change a job's package, address and preferences (the minimum follows the package)",
  response: ProfileSchema,
});

const DeliverySchema = z.object({
  id: IdSchema,
  jobId: IdSchema,
  kind: z.enum(["partial", "final"]),
  garmentCount: z.number().int(),
  garments: z.array(z.string()),
  receiverName: z.string().nullable(),
  signed: z.boolean(),
  note: z.string().nullable(),
  deliveredAt: InstantSchema,
});

export const laundryDeliveryCreateContract = defineRoute({
  id: "laundry.deliveries.create",
  method: "POST",
  status: 201,
  path: "/api/v1/laundry/jobs/:jobId/deliveries",
  ...write("jobs.complete"),
  idempotency: "required",
  params: JobParams,
  body: z.object({ garmentIds: z.array(IdSchema).min(1).max(200), receiverName: NullableText(160), signaturePng: z.string().max(400_000).nullable().optional(), note: NullableText(500) }),
  summary: "Hand some garments over now (the rest later)",
  description: "Each garment must be ready, with a passed QC when the shop asks for it (409 names the ones that are not). The job's sale comes with the job's own hand over.",
  response: z.object({ delivery: DeliverySchema, job: JobGarmentsSchema, replayed: z.boolean() }),
});

export const laundryDeliveriesFindContract = defineRoute({ id: "laundry.deliveries.find", method: "GET", path: "/api/v1/laundry/jobs/:jobId/deliveries", ...read("jobs.view"), params: JobParams, summary: "A job's deliveries, oldest first", response: z.object({ deliveries: z.array(DeliverySchema) }) });

export const laundryGarmentsFindContract = defineRoute({
  id: "laundry.garments.find",
  method: "GET",
  path: "/api/v1/laundry/garments",
  ...read("jobs.view"),
  querystring: z.object({ q: z.string().trim().max(80).optional(), status: GarmentStatus.optional(), locationId: IdSchema.optional(), customerId: IdSchema.optional(), limit: Limit }),
  summary: "Garments by number, kind, colour, brand, job or owner (newest first, at most 200)",
  response: z.object({ garments: z.array(GarmentSchema) }),
});

export const laundryGarmentByNumberContract = defineRoute({
  id: "laundry.garments.byNumber",
  method: "GET",
  path: "/api/v1/laundry/garments/by-number/:number",
  ...read("jobs.view"),
  params: z.object({ number: z.string().trim().min(1).max(40) }),
  summary: "A garment by its tag's number",
  response: GarmentSchema,
});

const StageSchema = z.object({
  id: IdSchema,
  department: Department,
  pass: z.number().int(),
  inAt: InstantSchema,
  inBy: z.string().nullable(),
  outAt: InstantSchema.nullable(),
  outBy: IdSchema.nullable(),
  minutes: z.number().int().nullable(),
  batchId: IdSchema.nullable(),
});

const QcSchema = z.object({ id: IdSchema, garmentId: IdSchema, inspectorId: IdSchema, inspectorName: z.string().nullable(), result: z.enum(["pass", "fail"]), reasons: z.array(z.string()), note: z.string().nullable(), at: InstantSchema });

export const laundryGarmentGetContract = defineRoute({
  id: "laundry.garments.get",
  method: "GET",
  path: "/api/v1/laundry/garments/:id",
  ...read("jobs.view"),
  params: IdParams,
  summary: "One garment with its stages (in and out, minutes) and its quality checks",
  response: z.object({ garment: GarmentSchema, stages: z.array(StageSchema), qc: z.array(QcSchema) }),
});

export const laundryGarmentUpdateContract = defineRoute({
  id: "laundry.garments.update",
  method: "PUT",
  path: "/api/v1/laundry/garments/:id",
  ...write("jobs.update"),
  params: IdParams,
  body: z.object({ kind: Text(80).min(1).optional(), colour: NullableText(60), brand: NullableText(80), fabric: NullableText(60), note: NullableText(500), weightKg: decimalIn("quantity", { gt: 0 }).nullable().optional() }),
  summary: "Change a garment's description",
  response: GarmentSchema,
});

export const laundryGarmentVoidContract = defineRoute({ id: "laundry.garments.void", method: "POST", path: "/api/v1/laundry/garments/:id/void", ...write("jobs.update"), params: IdParams, body: ReasonBody, summary: "Void a garment taken in by mistake (before it entered a department)", description: "The line made for it alone goes with it; the minimum follows.", response: GarmentSchema });

export const laundryMarkAddContract = defineRoute({ id: "laundry.marks.add", method: "POST", path: "/api/v1/laundry/garments/:id/marks", ...write("jobs.update"), params: IdParams, body: MarkBody, summary: "Record a stain, damage, missing button or zip, or a colour-bleed warning", response: z.object({ marks: z.array(MarkSchema) }) });

export const laundryMarkVoidContract = defineRoute({
  id: "laundry.marks.void",
  method: "POST",
  path: "/api/v1/laundry/garments/:id/marks/:markId/void",
  ...write("jobs.update"),
  params: z.object({ id: IdSchema, markId: IdSchema }),
  summary: "Void a mark recorded in error",
  response: z.object({ marks: z.array(MarkSchema) }),
});

export const laundryGarmentsMoveContract = defineRoute({
  id: "laundry.garments.move",
  method: "POST",
  path: "/api/v1/laundry/garments/move",
  ...write("jobs.update"),
  body: z.object({ garmentIds: z.array(IdSchema).min(1).max(200), from: Department.nullable().optional().describe("The department the caller saw them in (null: not started); a garment moved meanwhile is 409.") }),
  summary: "Move garments on to their next department (or ready)",
  description: "Leaving QC, or the last department, needs a passed QC when the shop asks for it (409).",
  response: z.object({ garments: z.array(GarmentSchema) }),
});

export const laundryQcRecordContract = defineRoute({
  id: "laundry.qc.record",
  method: "POST",
  path: "/api/v1/laundry/garments/:id/qc",
  ...write("laundry.qc"),
  params: IdParams,
  body: z.object({ result: z.enum(["pass", "fail"]), reasons: z.array(Text(120)).max(10).optional(), note: NullableText(500) }),
  summary: "Record a quality check: a pass lets it move on, a fail sends it back for another wash",
  response: GarmentSchema,
});

const QueueItemSchema = z.object({ garment: GarmentSchema, inAt: InstantSchema.nullable(), waitingMinutes: z.number().int(), jobDueAt: InstantSchema.nullable(), overdue: z.boolean() });

export const laundryQueueGetContract = defineRoute({
  id: "laundry.queues.get",
  method: "GET",
  path: "/api/v1/laundry/queues/:department",
  ...read("jobs.view"),
  params: z.object({ department: Department }),
  querystring: z.object({ locationId: IdSchema.optional() }),
  summary: "A department's queue: the garments in it now, oldest in first, with the counts of every department",
  response: z.object({ department: Department, items: z.array(QueueItemSchema), counts: z.record(z.string(), z.number().int()) }),
});

// ------------------------------------------------------------------ packages and customers

const PackageSchema = z.object({
  id: IdSchema,
  name: z.string(),
  kind: PackageKind,
  minimumOrder: Money.nullable().describe("Null: the shop's; \"0\": none."),
  rates: z.array(z.object({ service: z.string(), price: Money })),
  note: z.string().nullable(),
  status: RowStatus,
  members: z.number().int(),
});

const PackageBody = z.object({
  name: Text(120).min(1),
  kind: PackageKind,
  minimumOrder: MoneyIn.nullable().optional(),
  rates: z.array(z.object({ service: Text(80).min(1), price: MoneyIn })).max(50).optional(),
  note: NullableText(500),
});

export const laundryPackagesFindContract = defineRoute({ id: "laundry.packages.find", method: "GET", path: "/api/v1/laundry/packages", ...read(["jobs.view", "customers.view"]), querystring: z.object({ status: RowStatus.optional() }), summary: "Household, hotel and corporate packages", response: z.object({ packages: z.array(PackageSchema) }) });
export const laundryPackageCreateContract = defineRoute({ id: "laundry.packages.create", method: "POST", status: 201, path: "/api/v1/laundry/packages", ...write("jobs.manage"), body: PackageBody, summary: "Add a package", response: PackageSchema });
export const laundryPackageUpdateContract = defineRoute({ id: "laundry.packages.update", method: "PUT", path: "/api/v1/laundry/packages/:id", ...write("jobs.manage"), params: IdParams, body: PackageBody, summary: "Change a package", response: PackageSchema });
export const laundryPackageStatusContract = defineRoute({ id: "laundry.packages.status", method: "POST", path: "/api/v1/laundry/packages/:id/status", ...write("jobs.manage"), params: IdParams, body: StatusBody, summary: "Archive a package or bring it back", response: PackageSchema });

const AddressSchema = z.object({ id: IdSchema, customerId: IdSchema, label: z.string(), address: z.string(), area: z.string().nullable(), landmark: z.string().nullable(), phone: z.string().nullable(), status: RowStatus });
const AddressBody = z.object({ label: Text(60).min(1), address: Text(500).min(1), area: NullableText(120), landmark: NullableText(200), phone: NullableText(40) });

const LaundryCustomerSchema = z.object({
  customerId: IdSchema,
  package: PackageSchema.omit({ members: true }).nullable(),
  starch: Starch.nullable(),
  finish: Finish.nullable(),
  defaultService: z.string().nullable(),
  defaultAddressId: IdSchema.nullable(),
  note: z.string().nullable(),
  addresses: z.array(AddressSchema),
});

export const laundryCustomerGetContract = defineRoute({ id: "laundry.customers.get", method: "GET", path: "/api/v1/laundry/customers/:customerId", ...read(["customers.view", "jobs.view"]), params: CustomerParams, summary: "A customer's package, preferences and addresses", response: LaundryCustomerSchema });

export const laundryCustomerSaveContract = defineRoute({
  id: "laundry.customers.save",
  method: "PUT",
  path: "/api/v1/laundry/customers/:customerId",
  ...write("customers.edit"),
  params: CustomerParams,
  body: z.object({ packageId: IdSchema.nullable().optional(), starch: Starch.nullable().optional(), finish: Finish.nullable().optional(), defaultService: NullableText(80), defaultAddressId: IdSchema.nullable().optional(), note: NullableText(500) }),
  summary: "Change a customer's package and preferences",
  response: LaundryCustomerSchema,
});

export const laundryAddressCreateContract = defineRoute({ id: "laundry.addresses.create", method: "POST", status: 201, path: "/api/v1/laundry/customers/:customerId/addresses", ...write("customers.edit"), params: CustomerParams, body: AddressBody, summary: "Add an address to a customer's address book", response: AddressSchema });
export const laundryAddressUpdateContract = defineRoute({ id: "laundry.addresses.update", method: "PUT", path: "/api/v1/laundry/customers/:customerId/addresses/:id", ...write("customers.edit"), params: z.object({ customerId: IdSchema, id: IdSchema }), body: AddressBody, summary: "Change an address", response: AddressSchema });
export const laundryAddressStatusContract = defineRoute({ id: "laundry.addresses.status", method: "POST", path: "/api/v1/laundry/customers/:customerId/addresses/:id/status", ...write("customers.edit"), params: z.object({ customerId: IdSchema, id: IdSchema }), body: StatusBody, summary: "Archive an address or bring it back", response: AddressSchema });

// ------------------------------------------------------------------ complaints

const ComplaintSchema = z.object({
  id: IdSchema,
  number: z.string(),
  garmentId: IdSchema,
  garmentNumber: z.string(),
  garmentKind: z.string(),
  jobId: IdSchema,
  customerId: IdSchema,
  customerName: z.string(),
  locationId: IdSchema,
  kind: ComplaintKind,
  description: z.string(),
  otherGarmentId: IdSchema.nullable(),
  declaredValue: Money.nullable(),
  status: ComplaintStatus,
  liability: Liability.nullable(),
  compensation: Money,
  settlement: Settlement.nullable(),
  expenseId: IdSchema.nullable(),
  storeCreditId: IdSchema.nullable(),
  decisionNote: z.string().nullable(),
  decidedAt: InstantSchema.nullable(),
  createdAt: InstantSchema,
});

export const laundryComplaintsFindContract = defineRoute({
  id: "laundry.complaints.find",
  method: "GET",
  path: "/api/v1/laundry/complaints",
  ...read("jobs.view"),
  querystring: z.object({ status: ComplaintStatus.optional(), garmentId: IdSchema.optional(), jobId: IdSchema.optional(), limit: Limit }),
  summary: "Lost, wrong and damaged garment complaints (newest first, at most 200)",
  response: z.object({ complaints: z.array(ComplaintSchema) }),
});

export const laundryComplaintCreateContract = defineRoute({
  id: "laundry.complaints.create",
  method: "POST",
  status: 201,
  path: "/api/v1/laundry/complaints",
  ...write("jobs.update"),
  idempotency: "required",
  body: z.object({ garmentId: IdSchema, kind: ComplaintKind, description: Text(1000).min(1), otherGarmentId: IdSchema.nullable().optional(), declaredValue: MoneyIn.nullable().optional() }),
  summary: "Record a complaint about a garment",
  response: z.object({ complaint: ComplaintSchema, replayed: z.boolean() }),
});

export const laundryComplaintGetContract = defineRoute({ id: "laundry.complaints.get", method: "GET", path: "/api/v1/laundry/complaints/:id", ...read("jobs.view"), params: IdParams, summary: "One complaint", response: ComplaintSchema });

export const laundryComplaintSettleContract = defineRoute({
  id: "laundry.complaints.settle",
  method: "POST",
  path: "/api/v1/laundry/complaints/:id/settle",
  ...write("laundry.claims"),
  params: IdParams,
  body: z.object({
    liability: Liability,
    compensation: decimalIn("money", { min: 0 }),
    settlement: Settlement,
    categoryAccountId: IdSchema.nullable().optional().describe("A payout: the expense category."),
    paidAccountId: IdSchema.nullable().optional().describe("A payout: the cash or bank account (needs accounting.expenses)."),
    note: NullableText(500),
  }),
  summary: "Settle a complaint: who is liable and what is paid, in cash (an expense) or store credit",
  description: "The shop not liable (customer, none): nothing is paid. Paid once: a retry finds the expense or the credit by the complaint's key.",
  response: ComplaintSchema,
});

export const laundryComplaintRejectContract = defineRoute({ id: "laundry.complaints.reject", method: "POST", path: "/api/v1/laundry/complaints/:id/reject", ...write("laundry.claims"), params: IdParams, body: ReasonBody, summary: "Reject a complaint (nothing is paid)", response: ComplaintSchema });

// ------------------------------------------------------------------ wash batches (`laundry.batches`)

const ChemicalSchema = z.object({ id: IdSchema, productId: IdSchema, variantId: IdSchema.nullable(), name: z.string(), qty: Quantity, unitCost: Cost.nullable(), lineCost: Cost });

const BatchSchema = z.object({
  id: IdSchema,
  number: z.string().describe("WB-000001"),
  locationId: IdSchema,
  department: BatchDepartment,
  machine: z.string().nullable().describe("The machine's name as it was (Wave 1's batches: typed text)."),
  machineId: IdSchema.nullable().describe("BT L2: the machine of the register."),
  loadKg: Quantity.nullable().describe("BT L2: the load in kg (typed, else the garments' weights); null: not weighed."),
  program: z.string().nullable(),
  status: BatchStatus,
  startedAt: InstantSchema.nullable(),
  endedAt: InstantSchema.nullable(),
  chemicalCost: Cost,
  costPerGarment: Cost,
  costPerKg: Cost.nullable(),
  adjustmentId: IdSchema.nullable().describe("The applied stock adjustment that took the chemicals out."),
  failReason: z.string().nullable(),
  recoveryBatchId: IdSchema.nullable(),
  recoveryOfId: IdSchema.nullable(),
  note: z.string().nullable(),
  garmentCount: z.number().int(),
  bleedRisk: z.boolean(),
  garments: z.array(GarmentSchema),
  chemicals: z.array(ChemicalSchema),
  createdAt: InstantSchema,
});

const BatchListItemSchema = BatchSchema.omit({ garments: true, chemicals: true, adjustmentId: true, failReason: true, recoveryBatchId: true, recoveryOfId: true, note: true, bleedRisk: true });

export const laundryBatchesFindContract = defineRoute({
  id: "laundry.batches.find",
  method: "GET",
  path: "/api/v1/laundry/batches",
  ...read("jobs.view"),
  querystring: z.object({ status: BatchStatus.optional(), locationId: IdSchema.optional(), department: BatchDepartment.optional(), machineId: IdSchema.optional(), limit: Limit }),
  summary: "Wash batches with their garments and cost (newest first, at most 200)",
  response: z.object({ batches: z.array(BatchListItemSchema) }),
});

export const laundryBatchCreateContract = defineRoute({
  id: "laundry.batches.create",
  method: "POST",
  status: 201,
  path: "/api/v1/laundry/batches",
  ...write("jobs.update"),
  idempotency: "required",
  body: z.object({
    locationId: IdSchema,
    department: BatchDepartment,
    machine: NullableText(120),
    machineId: IdSchema.nullable().optional().describe("BT L2: the machine of the register (its branch and kind, its capacity, not down: else 400 or 409)."),
    loadKg: decimalIn("quantity", { gt: 0 }).nullable().optional().describe("The load in kg; default: the garments' weights when every one was weighed."),
    program: NullableText(120),
    garmentIds: z.array(IdSchema).min(1).max(300),
    note: NullableText(500),
    acceptBleedRisk: z.boolean().optional().describe("Mix a garment whose colour may bleed with others (409 without it)."),
  }),
  summary: "Make a wash batch from garments waiting in its department",
  response: z.object({ batch: BatchSchema, replayed: z.boolean() }),
});

export const laundryBatchGetContract = defineRoute({ id: "laundry.batches.get", method: "GET", path: "/api/v1/laundry/batches/:id", ...read("jobs.view"), params: IdParams, summary: "One wash batch: garments, chemicals and cost", response: BatchSchema });

export const laundryBatchUpdateContract = defineRoute({
  id: "laundry.batches.update",
  method: "PUT",
  path: "/api/v1/laundry/batches/:id",
  ...write("jobs.update"),
  params: IdParams,
  body: z.object({
    machine: NullableText(120),
    machineId: IdSchema.nullable().optional(),
    loadKg: decimalIn("quantity", { gt: 0 }).nullable().optional(),
    program: NullableText(120),
    note: NullableText(500),
    garmentIds: z.array(IdSchema).min(1).max(300).optional(),
    acceptBleedRisk: z.boolean().optional(),
  }),
  summary: "Change an open batch",
  response: BatchSchema,
});

export const laundryBatchStartContract = defineRoute({
  id: "laundry.batches.start",
  method: "POST",
  path: "/api/v1/laundry/batches/:id/start",
  ...write("jobs.update"),
  params: IdParams,
  body: z.object({ chemicals: z.array(z.object({ productId: IdSchema, variantId: IdSchema.nullable().optional(), qty: decimalIn("quantity", { gt: 0 }) })).max(30).optional() }),
  summary: "Start the machine: the chemicals used leave stock now and are the batch's cost",
  description:
    "One applied stock adjustment (internal use) through the single stock writer; its journal posts after the commit. Too little stock refuses (409) unless the shop sells below zero. BT L2: the machine is checked again (down, over capacity, or another batch running in it: refused).",
  response: BatchSchema,
});

export const laundryBatchFinishContract = defineRoute({ id: "laundry.batches.finish", method: "POST", path: "/api/v1/laundry/batches/:id/finish", ...write("jobs.update"), params: IdParams, summary: "The cycle finished: its garments move on", response: BatchSchema });
export const laundryBatchFailContract = defineRoute({ id: "laundry.batches.fail", method: "POST", path: "/api/v1/laundry/batches/:id/fail", ...write("jobs.update"), params: IdParams, body: ReasonBody, summary: "The cycle failed: its garments go back for another pass; the chemicals stay used", response: BatchSchema });
export const laundryBatchRecoverContract = defineRoute({
  id: "laundry.batches.recover",
  method: "POST",
  status: 201,
  path: "/api/v1/laundry/batches/:id/recover",
  ...write("jobs.update"),
  idempotency: "required",
  params: IdParams,
  body: z.object({ machine: NullableText(120), machineId: IdSchema.nullable().optional(), program: NullableText(120) }),
  summary: "Make the batch that re-runs a failed one (one per failed batch)",
  response: BatchSchema,
});
export const laundryBatchCancelContract = defineRoute({ id: "laundry.batches.cancel", method: "POST", path: "/api/v1/laundry/batches/:id/cancel", ...write("jobs.update"), params: IdParams, summary: "Cancel an open batch", response: BatchSchema });

// ------------------------------------------------------------------ BT L2 (D-783): garment tags

const ScanSchema = z.object({
  code: z.string(),
  garmentId: IdSchema,
  tagId: IdSchema.nullable().describe("The tag the code is; null: the garment's number was typed."),
  active: z.boolean().describe("False for a handed-over garment (its tag retired): the scan still names it."),
  tagStatus: z.enum(["active", "replaced", "lost", "retired"]).nullable(),
});

export const laundryGarmentScanContract = defineRoute({
  id: "laundry.garments.scan",
  method: "GET",
  path: "/api/v1/laundry/garments/scan",
  ...read("jobs.view"),
  querystring: z.object({ code: z.string().trim().min(1).max(64), locationId: IdSchema.optional().describe("The branch scanning: the scan is written in the tag's history.") }),
  summary: "A scanned or typed code to its garment (the tag registry, else the garment's number)",
  description: "Wherever a garment is asked for: intake, the queues, QC, a batch, the hand over. A code that is another kind of tag, or no garment, is 404.",
  response: z.object({ scan: ScanSchema, garment: GarmentSchema }),
});

const TagLabelSchema = z.object({ code: z.string(), barcode: z.string().nullable(), qr: z.string().nullable(), title: z.string(), subtitle: z.string().nullable(), kind: z.enum(["member_card", "garment", "room_key", "other"]) });

export const laundryGarmentLabelsContract = defineRoute({
  id: "laundry.garments.labels",
  method: "POST",
  path: "/api/v1/laundry/garments/labels",
  ...write("jobs.update"),
  body: z.object({
    garmentIds: z.array(IdSchema).max(200).optional(),
    jobId: IdSchema.nullable().optional().describe("Every garment of the job still in the shop."),
    format: z.enum(["barcode", "qr", "both"]).optional(),
    copies: z.number().int().min(1).max(10).optional(),
    locationId: IdSchema.nullable().optional().describe("Queue a label job at this branch's printers."),
    targetDeviceId: IdSchema.nullable().optional(),
  }),
  summary: "Print or reprint garment tags (barcode and QR; garments still untagged are tagged first)",
  description: "Lane S's label printer: one `label` print job at the branch or the printer; the labels are answered for the browser either way. 400 while Tags are off.",
  response: z.object({ labels: z.array(TagLabelSchema), format: z.enum(["barcode", "qr", "both"]), copies: z.number().int(), printJobId: IdSchema.nullable() }),
});

// ------------------------------------------------------------------ BT L2 (D-783): the machine register (`laundry.batches`)

const MachineType = z.enum(["wash", "dry", "dry_clean", "press", "iron"]);

const MachineSchema = z.object({
  id: IdSchema,
  assetId: IdSchema,
  assetNumber: z.string(),
  name: z.string(),
  machineType: MachineType,
  capacityKg: Quantity.nullable(),
  locationId: IdSchema,
  locationName: z.string().nullable(),
  note: z.string().nullable(),
  status: RowStatus,
  available: z.boolean().describe("Lane S: the asset is active and no downtime covers now."),
  downReason: z.string().nullable(),
  downSince: InstantSchema.nullable(),
  ticketNumber: z.string().nullable(),
  runningBatch: z.string().nullable(),
});

const MachineTicketSchema = z.object({
  id: IdSchema,
  number: z.string(),
  status: z.enum(["open", "closed", "cancelled"]),
  priority: z.enum(["low", "normal", "high", "urgent"]),
  title: z.string(),
  problem: z.string().nullable(),
  openedAt: InstantSchema,
  closedAt: InstantSchema.nullable(),
});

const MachineBody = z.object({
  assetId: IdSchema.describe("A fixed asset of accounting (Accounting › Fixed assets)."),
  name: NullableText(120).describe("Default: the asset's name."),
  machineType: MachineType,
  capacityKg: decimalIn("quantity", { gt: 0 }).nullable().optional(),
  locationId: IdSchema.nullable().optional().describe("Needed when the asset belongs to the whole business."),
  note: NullableText(500),
});

export const laundryMachinesFindContract = defineRoute({
  id: "laundry.batches.machines.find",
  method: "GET",
  path: "/api/v1/laundry/machines",
  ...read("jobs.view"),
  querystring: z.object({ locationId: IdSchema.optional(), machineType: MachineType.optional(), includeArchived: z.enum(["0", "1"]).optional() }),
  summary: "The machine register: each machine, up or down now, and the batch running in it (a branch's machines, answered whole)",
  response: z.object({ machines: z.array(MachineSchema) }),
});

export const laundryMachineAssetsContract = defineRoute({
  id: "laundry.batches.machines.assets",
  method: "GET",
  path: "/api/v1/laundry/machines/assets",
  ...read("jobs.manage"),
  summary: "The fixed assets that may become machines (active, not yet a machine)",
  response: z.object({ assets: z.array(z.object({ id: IdSchema, number: z.string(), name: z.string(), locationId: IdSchema.nullable(), locationName: z.string().nullable() })) }),
});

export const laundryMachineGetContract = defineRoute({
  id: "laundry.batches.machines.get",
  method: "GET",
  path: "/api/v1/laundry/machines/:id",
  ...read("jobs.view"),
  params: IdParams,
  summary: "One machine with its maintenance tickets",
  response: MachineSchema.extend({ tickets: z.array(MachineTicketSchema) }),
});

export const laundryMachineCreateContract = defineRoute({ id: "laundry.batches.machines.create", method: "POST", status: 201, path: "/api/v1/laundry/machines", ...write("jobs.manage"), body: MachineBody, summary: "Add a machine to the register", description: "One active machine per asset (409).", response: MachineSchema });
export const laundryMachineUpdateContract = defineRoute({ id: "laundry.batches.machines.update", method: "PUT", path: "/api/v1/laundry/machines/:id", ...write("jobs.manage"), params: IdParams, body: MachineBody, summary: "Change a machine (its asset stays)", response: MachineSchema });
export const laundryMachineStatusContract = defineRoute({ id: "laundry.batches.machines.status", method: "POST", path: "/api/v1/laundry/machines/:id/status", ...write("jobs.manage"), params: IdParams, body: StatusBody, summary: "Archive a machine or bring it back", response: MachineSchema });

export const laundryMachineBreakdownContract = defineRoute({
  id: "laundry.batches.machines.breakdown",
  method: "POST",
  status: 201,
  path: "/api/v1/laundry/machines/:id/breakdown",
  ...write(["jobs.update", "inventory.maintenance"]),
  idempotency: "required",
  params: IdParams,
  body: z.object({ problem: Text(2000).min(1), priority: z.enum(["low", "normal", "high", "urgent"]).optional(), technicianName: NullableText(200) }),
  summary: "Report a breakdown: a maintenance ticket that takes the machine down until it closes",
  description: "Lane S's asset maintenance (`openTicket` with takeDown); 400 while Asset maintenance is off (Settings → Inventory). A retry with the same Idempotency-Key answers the same ticket.",
  response: z.object({ machine: MachineSchema, ticket: MachineTicketSchema }),
});

// ------------------------------------------------------------------ BT L2 (D-783): riders, pickups and drop-offs

const RiderSchema = z.object({ id: IdSchema, staffId: IdSchema, name: z.string(), locationId: IdSchema.nullable(), locationName: z.string().nullable(), phone: z.string().nullable(), vehicle: z.string().nullable(), status: RowStatus });
const RiderBody = z.object({ staffId: IdSchema, locationId: IdSchema.nullable().optional().describe("The branch they ride for; empty: every branch."), phone: NullableText(40), vehicle: NullableText(120) });

export const laundryRidersFindContract = defineRoute({
  id: "laundry.riders.find",
  method: "GET",
  path: "/api/v1/laundry/riders",
  ...read(["jobs.view", "laundry.rider"]),
  querystring: z.object({ locationId: IdSchema.optional(), includeArchived: z.enum(["0", "1"]).optional() }),
  summary: "The riders (a shop's staff who ride, answered whole)",
  response: z.object({ riders: z.array(RiderSchema) }),
});
export const laundryRiderCreateContract = defineRoute({ id: "laundry.riders.create", method: "POST", status: 201, path: "/api/v1/laundry/riders", ...write("jobs.manage"), body: RiderBody, summary: "Make a staff member a rider", description: "One active rider per staff member (409).", response: RiderSchema });
export const laundryRiderUpdateContract = defineRoute({ id: "laundry.riders.update", method: "PUT", path: "/api/v1/laundry/riders/:id", ...write("jobs.manage"), params: IdParams, body: RiderBody, summary: "Change a rider", response: RiderSchema });
export const laundryRiderStatusContract = defineRoute({ id: "laundry.riders.status", method: "POST", path: "/api/v1/laundry/riders/:id/status", ...write("jobs.manage"), params: IdParams, body: StatusBody, summary: "Archive a rider or bring them back", response: RiderSchema });

const ErrandKind = z.enum(["pickup", "delivery"]);
const RunDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ErrandStatus = z.enum(["requested", "assigned", "out", "done", "failed", "cancelled"]);
const FailReason = z.enum(["not_home", "wrong_address", "refused", "unreachable", "not_ready", "weather", "other"]);

const ErrandSchema = z.object({
  id: IdSchema,
  number: z.string().describe("LD-000001"),
  kind: ErrandKind,
  jobId: IdSchema,
  jobNumber: z.string(),
  customerId: IdSchema,
  customerName: z.string(),
  locationId: IdSchema,
  addressId: IdSchema.nullable(),
  address: z.string().describe("The address as it was booked (copied from the customer's address book)."),
  phone: z.string().nullable(),
  windowStart: InstantSchema,
  windowEnd: InstantSchema,
  riderId: IdSchema.nullable(),
  riderName: z.string().nullable(),
  status: ErrandStatus,
  charge: Money,
  garmentIds: z.array(IdSchema).describe("A drop-off's garments; empty: every garment still in the shop (the job's hand over)."),
  garmentNumbers: z.array(z.string()),
  otpSet: z.boolean(),
  codeSentVia: CodeChannel.nullable().describe("BT L3: the channel the door code went out on; null: not sent (staff were shown it once)."),
  codeSentAt: InstantSchema.nullable(),
  codeResent: z.boolean().describe("BT L3: the one resend was used."),
  cashOnDelivery: z.boolean().describe("BT L3: the rider collects the job's balance in cash at the door."),
  cashCollected: Money.nullable().describe("BT L3: what the rider collected."),
  proof: z.enum(["otp", "signature"]).nullable(),
  receiverName: z.string().nullable(),
  garmentCount: z.number().int().nullable().describe("A pickup: the garments taken."),
  attempts: z.number().int().describe("Failed tries at the door."),
  failReason: FailReason.nullable(),
  deliveryId: IdSchema.nullable(),
  doneAt: InstantSchema.nullable(),
  note: z.string().nullable(),
  cancelReason: z.string().nullable(),
  late: z.boolean().describe("The window is over and the run not done."),
  history: z.array(z.object({ id: IdSchema, outcome: z.enum(["done", "failed"]), reason: FailReason.nullable(), note: z.string().nullable(), at: InstantSchema })),
  createdAt: InstantSchema,
});

export const laundryErrandsFindContract = defineRoute({
  id: "laundry.errands.find",
  method: "GET",
  path: "/api/v1/laundry/errands",
  ...read("jobs.view"),
  querystring: z.object({
    status: ErrandStatus.optional(),
    kind: ErrandKind.optional(),
    locationId: IdSchema.optional(),
    riderId: IdSchema.optional(),
    jobId: IdSchema.optional(),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("A business day: the runs whose window touches it."),
    open: z.enum(["0", "1"]).optional().describe("1: the runs still to do."),
    limit: Limit,
  }),
  summary: "Pickups and drop-offs, earliest window first (at most 200)",
  response: z.object({ errands: z.array(ErrandSchema) }),
});

export const laundryErrandCreateContract = defineRoute({
  id: "laundry.errands.create",
  method: "POST",
  status: 201,
  path: "/api/v1/laundry/errands",
  ...write("jobs.update"),
  idempotency: "required",
  body: z.object({
    kind: ErrandKind,
    jobId: IdSchema.nullable().optional().describe("A pickup without one opens a job card for the customer (needs jobs.create)."),
    customerId: IdSchema.nullable().optional(),
    locationId: IdSchema.nullable().optional(),
    addressId: IdSchema.describe("One of the customer's addresses."),
    windowStart: InstantSchema,
    windowEnd: InstantSchema,
    riderId: IdSchema.nullable().optional(),
    charge: MoneyIn.nullable().optional().describe("Default: the shop's pickup or delivery charge."),
    garmentIds: z.array(IdSchema).max(200).optional(),
    note: NullableText(500),
    cashOnDelivery: z.boolean().optional().describe("BT L3: a drop-off of the whole job whose rider collects the balance in cash."),
  }),
  summary: "Book a pickup or a drop-off",
  description:
    "The charge joins the job's pickup and delivery line (kept in step). BT L3: a drop-off's door code goes to the customer by WhatsApp or SMS (at booking, or when the rider leaves: Settings); it is answered here once (`otp`) only when no channel can carry it. A retry with the same Idempotency-Key is answered with the first answer.",
  response: z.object({ errand: ErrandSchema, otp: z.string().nullable(), codeSentVia: CodeChannel.nullable(), replayed: z.boolean() }),
});

const RiderCashSchema = z.object({
  riderId: IdSchema,
  riderName: z.string(),
  locationId: IdSchema.nullable(),
  held: Money.describe("Collected less handed in."),
  collected: Money,
  handedIn: Money,
  oldestAt: InstantSchema.nullable().describe("When the oldest cash still held was collected (hand-ins pay off the oldest first)."),
  ageHours: z.number().int(),
  warnings: z.array(CashWarning).describe("Past the shop's amount, or held longer than its hours."),
});

export const laundryErrandRunsContract = defineRoute({
  id: "laundry.errands.runs",
  method: "GET",
  path: "/api/v1/laundry/errands/runs",
  ...read(["jobs.view", "laundry.rider"]),
  querystring: z.object({ riderId: IdSchema.optional().describe("Default: the person's own runs."), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }),
  summary: "A rider's run list for a day, in order (a day's runs, answered whole)",
  description: "BT L3: in the day's saved order (move up or down), then the rest by window; with the cash the rider holds and the shop's warning.",
  response: z.object({
    riderId: IdSchema,
    riderName: z.string(),
    day: z.string(),
    errands: z.array(ErrandSchema),
    counts: z.object({ todo: z.number().int(), done: z.number().int(), failed: z.number().int() }),
    ordered: z.boolean(),
    cash: RiderCashSchema,
  }),
});

export const laundryErrandGetContract = defineRoute({ id: "laundry.errands.get", method: "GET", path: "/api/v1/laundry/errands/:id", ...read(["jobs.view", "laundry.rider"]), params: IdParams, summary: "One pickup or drop-off with its tries", response: ErrandSchema });

export const laundryErrandUpdateContract = defineRoute({
  id: "laundry.errands.update",
  method: "PUT",
  path: "/api/v1/laundry/errands/:id",
  ...write("jobs.update"),
  params: IdParams,
  body: z.object({ riderId: IdSchema.nullable().optional(), windowStart: InstantSchema.optional(), windowEnd: InstantSchema.optional(), charge: MoneyIn.nullable().optional(), note: NullableText(500) }),
  summary: "Give a run a rider, move its window, change its charge (a failed run tried again)",
  response: ErrandSchema,
});

export const laundryErrandOutContract = defineRoute({ id: "laundry.errands.out", method: "POST", path: "/api/v1/laundry/errands/:id/out", ...write(["jobs.update", "laundry.rider"]), params: IdParams, summary: "The rider is on the way", response: ErrandSchema });

export const laundryErrandCompleteContract = defineRoute({
  id: "laundry.errands.complete",
  method: "POST",
  path: "/api/v1/laundry/errands/:id/complete",
  ...write(["jobs.update", "laundry.rider"]),
  params: IdParams,
  body: z.object({
    otp: z.string().trim().regex(/^\d{4}$/).nullable().optional().describe("A drop-off: the customer's code."),
    signaturePng: z.string().max(400_000).nullable().optional().describe("Or the customer's signature."),
    receiverName: NullableText(160),
    garmentCount: z.number().int().min(1).max(1000).nullable().optional().describe("A pickup: the garments taken."),
    note: NullableText(500),
    collectCash: z.boolean().nullable().optional().describe("BT L3: a cash-on-delivery run: the rider took the job's balance in cash (required for such a run)."),
  }),
  summary: "Done at the door: a drop-off hands the garments over (the whole job through its hand over), a pickup notes the garments",
  description: "A wrong code is 400; a garment not ready or not passed is 409 (the hand-over guard). Done twice: the same run.",
  response: ErrandSchema,
});

export const laundryErrandFailContract = defineRoute({
  id: "laundry.errands.fail",
  method: "POST",
  path: "/api/v1/laundry/errands/:id/fail",
  ...write(["jobs.update", "laundry.rider"]),
  params: IdParams,
  body: z.object({ reason: FailReason, note: NullableText(500) }),
  summary: "A failed try at the door, with the reason",
  response: ErrandSchema,
});

export const laundryErrandCancelContract = defineRoute({ id: "laundry.errands.cancel", method: "POST", path: "/api/v1/laundry/errands/:id/cancel", ...write("jobs.update"), params: IdParams, body: ReasonBody, summary: "Cancel a run (its charge comes off the job)", response: ErrandSchema });

export const laundryErrandOtpContract = defineRoute({ id: "laundry.errands.otp", method: "POST", path: "/api/v1/laundry/errands/:id/otp", ...write("jobs.update"), params: IdParams, summary: "A new door code for a drop-off (the old one stops working)",
  description: "BT L3: once per run (409 the second time); sent to the customer by WhatsApp or SMS, answered here (`otp`) only when no channel can carry it.",
  response: z.object({ errand: ErrandSchema, otp: z.string().nullable(), codeSentVia: CodeChannel.nullable() }),
});

// ------------------------------------------------------------------ BT L3 (D-787): route order, a rider's cash

export const laundryRunMoveContract = defineRoute({
  id: "laundry.runs.move",
  method: "POST",
  path: "/api/v1/laundry/runs/move",
  ...write(["jobs.update", "laundry.rider"]),
  body: z.object({
    riderId: IdSchema.nullable().optional().describe("Default: the person's own runs."),
    day: RunDay.optional().describe("Default: today (the shop's business day)."),
    errandId: IdSchema,
    direction: z.enum(["up", "down"]),
  }),
  summary: "Move a run up or down a rider's list for the day (the order is saved for that day)",
  response: z.object({ riderId: IdSchema, day: RunDay, errandIds: z.array(IdSchema) }),
});

const RiderCashEntrySchema = z.object({
  id: IdSchema,
  kind: z.enum(["collected", "handed_in"]),
  amount: Money,
  errandId: IdSchema.nullable(),
  saleId: IdSchema.nullable(),
  receiptId: IdSchema.nullable(),
  registerSessionId: IdSchema.nullable(),
  note: z.string().nullable(),
  at: InstantSchema,
});

export const laundryRiderCashReportContract = defineRoute({
  id: "laundry.riderCash.report",
  method: "GET",
  path: "/api/v1/laundry/rider-cash",
  ...read(["jobs.update", "pos.cash_in_out"]),
  querystring: z.object({ locationId: IdSchema.optional(), includeEmpty: z.enum(["0", "1"]).optional().describe("1: riders holding nothing too.") }),
  summary: "Cash with each rider and its age, oldest first (the riders, answered whole)",
  response: z.object({ riders: z.array(RiderCashSchema), held: Money, warned: z.number().int() }),
});

export const laundryRiderCashDrawersContract = defineRoute({
  id: "laundry.riderCash.drawers",
  method: "GET",
  path: "/api/v1/laundry/rider-cash/drawers",
  ...read("pos.cash_in_out"),
  summary: "The open register sessions a rider's cash can be handed into (the person's branches, answered whole)",
  response: z.object({ drawers: z.array(z.object({ id: IdSchema, number: z.string(), registerId: IdSchema, registerName: z.string(), locationId: IdSchema, openedAt: InstantSchema })) }),
});

export const laundryRiderCashGetContract = defineRoute({
  id: "laundry.riderCash.get",
  method: "GET",
  path: "/api/v1/laundry/riders/:id/cash",
  ...read(["jobs.update", "pos.cash_in_out", "laundry.rider"]),
  params: IdParams,
  querystring: z.object({ limit: Limit }),
  summary: "A rider's cash: what they hold and their ledger, newest first",
  response: z.object({ rider: RiderCashSchema, entries: z.array(RiderCashEntrySchema) }),
});

export const laundryRiderCashHandInContract = defineRoute({
  id: "laundry.riderCash.handIn",
  method: "POST",
  status: 201,
  path: "/api/v1/laundry/riders/:id/cash/hand-in",
  ...write("pos.cash_in_out"),
  idempotency: "required",
  params: IdParams,
  body: z.object({ registerSessionId: IdSchema.describe("An open register session at the rider's branch."), amount: MoneyIn.describe("At most what the rider holds."), note: NullableText(300) }),
  summary: "Take a rider's cash into a register (a cash-in in that session, posted as the till's)",
  description: "More than the rider holds is 400 on `amount`; a closed drawer 409. A retry with the same Idempotency-Key is answered with the first answer.",
  response: z.object({ entry: RiderCashEntrySchema, rider: RiderCashSchema, replayed: z.boolean() }),
});

// ------------------------------------------------------------------ BT L2 (D-783): the operations report

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Counts = (keys: readonly string[]) => z.object(Object.fromEntries(keys.map((key) => [key, z.number().int()])) as Record<string, z.ZodNumber>);

export const laundryOperationsReportContract = defineRoute({
  id: "laundry.reports.operations",
  method: "GET",
  path: "/api/v1/laundry/reports/operations",
  ...read("jobs.manage"),
  querystring: z.object({ fromDay: Day.optional().describe("Default: 29 days before toDay."), toDay: Day.optional().describe("Default: today."), locationId: IdSchema.optional() }),
  summary: "A laundry's operations over a period: garments in and out, turnaround, time per department, rewash and QC fail rates, chemical cost, complaints, deliveries",
  description: "Business days in the shop's time zone, both counted, at most 366. One branch, or every branch the person works at.",
  response: z.object({
    fromDay: Day,
    toDay: Day,
    locationId: IdSchema.nullable(),
    garments: z.object({ received: z.number().int(), handedOver: z.number().int(), inProcessNow: z.number().int(), rewashed: z.number().int(), rewashRate: Rate.describe("Percent of the garments handed over.") }),
    turnaround: z.array(z.object({ service: z.string(), garments: z.number().int(), averageHours: z.number().nullable() })),
    departments: z.array(z.object({ department: Department, passes: z.number().int(), averageMinutes: z.number().nullable(), totalMinutes: z.number().int() })),
    qc: z.object({ checks: z.number().int(), failed: z.number().int(), failRate: Rate.describe("Percent of the checks.") }),
    batches: z.object({ batches: z.number().int(), failed: z.number().int(), garments: z.number().int(), kg: Quantity, cost: Cost, costPerGarment: Cost.nullable(), costPerKg: Cost.nullable() }),
    complaints: z.object({ opened: z.number().int(), byKind: Counts(LAUNDRY_COMPLAINT_KIND_VALUES), settled: z.number().int(), compensationPaid: Money, payout: Money, storeCredit: Money }),
    deliveries: z.object({ deliveriesDone: z.number().int(), pickupsDone: z.number().int(), failedAttempts: z.number().int(), failedByReason: Counts(["not_home", "wrong_address", "refused", "unreachable", "not_ready", "weather", "other"]), charges: Money }),
  }),
});

export const LAUNDRY_CONTRACTS = [
  laundrySettingsGetContract,
  laundrySettingsSaveContract,
  laundryRoutesFindContract,
  laundryRouteCreateContract,
  laundryRouteUpdateContract,
  laundryRouteStatusContract,
  laundryJobGarmentsGetContract,
  laundryGarmentsIntakeContract,
  laundryJobProfileSaveContract,
  laundryDeliveryCreateContract,
  laundryDeliveriesFindContract,
  laundryGarmentsFindContract,
  laundryGarmentByNumberContract,
  laundryGarmentGetContract,
  laundryGarmentUpdateContract,
  laundryGarmentVoidContract,
  laundryMarkAddContract,
  laundryMarkVoidContract,
  laundryGarmentsMoveContract,
  laundryQcRecordContract,
  laundryQueueGetContract,
  laundryPackagesFindContract,
  laundryPackageCreateContract,
  laundryPackageUpdateContract,
  laundryPackageStatusContract,
  laundryCustomerGetContract,
  laundryCustomerSaveContract,
  laundryAddressCreateContract,
  laundryAddressUpdateContract,
  laundryAddressStatusContract,
  laundryComplaintsFindContract,
  laundryComplaintCreateContract,
  laundryComplaintGetContract,
  laundryComplaintSettleContract,
  laundryComplaintRejectContract,
  laundryBatchesFindContract,
  laundryBatchCreateContract,
  laundryBatchGetContract,
  laundryBatchUpdateContract,
  laundryBatchStartContract,
  laundryBatchFinishContract,
  laundryBatchFailContract,
  laundryBatchRecoverContract,
  laundryBatchCancelContract,
  // BT L2 (D-783).
  laundryGarmentScanContract,
  laundryGarmentLabelsContract,
  laundryMachinesFindContract,
  laundryMachineAssetsContract,
  laundryMachineGetContract,
  laundryMachineCreateContract,
  laundryMachineUpdateContract,
  laundryMachineStatusContract,
  laundryMachineBreakdownContract,
  laundryRidersFindContract,
  laundryRiderCreateContract,
  laundryRiderUpdateContract,
  laundryRiderStatusContract,
  laundryErrandsFindContract,
  laundryErrandCreateContract,
  laundryErrandRunsContract,
  laundryErrandGetContract,
  laundryErrandUpdateContract,
  laundryErrandOutContract,
  laundryErrandCompleteContract,
  laundryErrandFailContract,
  laundryErrandCancelContract,
  laundryErrandOtpContract,
  laundryOperationsReportContract,
  laundryRunMoveContract,
  laundryRiderCashReportContract,
  laundryRiderCashDrawersContract,
  laundryRiderCashGetContract,
  laundryRiderCashHandInContract,
] as const;
