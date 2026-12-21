import * as z from "zod";
import { defineRoute } from "./route";
import { decimalIn, IdSchema, InstantSchema, Money, Quantity } from "./common";
import { TillTradeSchema } from "./trade-terms";

/**
 * BT P Auto Parts (D-777; docs/business-types/10-auto-parts.md). Three type-only features (F1, D-751), an auto parts shop's
 * alone; another type's shop is 403 MODULE_DISABLED (CONTRACT_FEATURES):
 *
 * - `autoParts.*` → `autoparts.vehicles`: the vehicle master (`/api/v1/auto-parts/vehicle-models`), a part's fitment and
 *   the till's cascade and offline snapshot (`/fitments`), customers' vehicles with their odometer, service and history
 *   (`/customer-vehicles`), the vehicle on a sale's, a return's and a job's lines (`/sales/:id/vehicle`, `/returns/:id/
 *   vehicle`, `/jobs/:id/vehicle`), the wrong-fit demand (`/reports/wrong-fit`), the reminders and the settings, exploded
 *   diagrams (`/diagrams`) and shelf labels (`/shelf-labels`).
 * - `autoParts.cores.*` → `autoparts.cores`: core rules, the deposit charged after a sale, the core's return (refund), the
 *   forfeit and the outstanding list (`/api/v1/auto-parts/cores*`).
 * - `autoParts.fleets.*` → `autoparts.fleets`: fleets, their maintenance plans and logs, cost per vehicle.
 *
 * Another branch's sale, return or deposit is 404; another business's is never seen.
 */

const MEMBER = ["member"] as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const Km = z.number().int().min(0).max(10_000_000);
const Text = (max: number) => z.string().trim().max(max);
const NullableText = (max: number) => z.string().trim().max(max).nullable().optional();
const Status = z.enum(["active", "archived"]);
const StatusBody = z.object({ status: Status });
const IdParams = z.object({ id: IdSchema });
const ProductParams = z.object({ productId: IdSchema });

export const VEHICLE_TYPES = ["motorcycle", "scooter", "car", "suv", "microbus", "pickup", "truck", "bus", "cng", "tractor", "other"] as const;
export const VEHICLE_FUELS = ["petrol", "octane", "diesel", "cng", "lpg", "hybrid", "electric", "other"] as const;
export const FITMENT_SOURCES = ["manual", "catalogue", "supplier", "oem", "feedback"] as const;
export const VEHICLE_RETURN_REASONS = ["wrong_fit", "defective", "not_needed", "other"] as const;
/** BT HP2 (D-750): the auto parts template's part conditions (core `specs/spec-templates.ts` PART_CONDITIONS). */
export const PART_CONDITION_VALUES = ["Genuine", "Aftermarket", "Used", "Reconditioned"] as const;

const READ_CATALOGUE = ["products.view", "pos.access"] as const;
const READ_VEHICLES = ["customers.view", "pos.access"] as const;
const WRITE_VEHICLES = ["customers.edit", "customers.create", "pos.access"] as const;

const read = (action: string) => ({ action: `autoParts:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `autoParts:${action}:write`, preset: "moderate" as const });

// ------------------------------------------------------------------ vehicle master

const VehicleModelSchema = z.object({
  id: IdSchema,
  vehicleType: z.enum(VEHICLE_TYPES),
  make: z.string(),
  model: z.string(),
  yearFrom: z.number().int(),
  yearTo: z.number().int().nullable().describe("Null: still made."),
  engine: z.string().nullable(),
  engineCc: z.number().int().nullable(),
  fuel: z.enum(VEHICLE_FUELS).nullable(),
  note: z.string().nullable(),
  status: Status,
  label: z.string().describe("\"Yamaha FZ V3 2019–2023 · 149 cc petrol\""),
  updatedAt: InstantSchema,
});

const VehicleModelBody = z.object({
  vehicleType: z.enum(VEHICLE_TYPES),
  make: Text(80).min(1),
  model: Text(120).min(1),
  yearFrom: z.number().int(),
  yearTo: z.number().int().nullable().optional(),
  engine: NullableText(80),
  engineCc: z.number().int().nullable().optional(),
  fuel: z.enum(VEHICLE_FUELS).nullable().optional(),
  note: NullableText(500),
});

export const vehicleModelsFindContract = defineRoute({
  id: "autoParts.vehicleModels.find",
  method: "GET",
  path: "/api/v1/auto-parts/vehicle-models",
  auth: MEMBER,
  permission: [...READ_CATALOGUE],
  rateLimit: read("vehicles"),
  tags: ["auto-parts"],
  querystring: z.object({
    q: z.string().trim().max(80).optional(),
    make: z.string().trim().max(80).optional(),
    model: z.string().trim().max(120).optional(),
    year: z.coerce.number().int().min(1900).max(2100).optional(),
    vehicleType: z.enum(VEHICLE_TYPES).optional(),
    status: Status.optional(),
  }),
  summary: "The vehicle master, by a word, make, model, year or type",
  response: z.object({ models: z.array(VehicleModelSchema) }),
});

export const vehicleModelCreateContract = defineRoute({
  id: "autoParts.vehicleModels.create",
  method: "POST",
  status: 201,
  path: "/api/v1/auto-parts/vehicle-models",
  auth: MEMBER,
  permission: "products.edit",
  rateLimit: write("vehicles"),
  tags: ["auto-parts"],
  body: VehicleModelBody,
  summary: "Add a vehicle model",
  description: "One active model per make, model, first year and engine (any case): 400 for a second.",
  response: VehicleModelSchema,
});

export const vehicleModelUpdateContract = defineRoute({
  id: "autoParts.vehicleModels.update",
  method: "PUT",
  path: "/api/v1/auto-parts/vehicle-models/:id",
  auth: MEMBER,
  permission: "products.edit",
  rateLimit: write("vehicles"),
  tags: ["auto-parts"],
  params: IdParams,
  body: VehicleModelBody,
  summary: "Change a vehicle model",
  response: VehicleModelSchema,
});

export const vehicleModelStatusContract = defineRoute({
  id: "autoParts.vehicleModels.status",
  method: "POST",
  path: "/api/v1/auto-parts/vehicle-models/:id/status",
  auth: MEMBER,
  permission: "products.edit",
  rateLimit: write("vehicles"),
  tags: ["auto-parts"],
  params: IdParams,
  body: StatusBody,
  summary: "Archive a vehicle model or bring it back",
  response: VehicleModelSchema,
});

// ------------------------------------------------------------------ fitment

const FitmentSchema = z.object({
  id: IdSchema,
  productId: IdSchema,
  vehicleModel: VehicleModelSchema,
  source: z.enum(FITMENT_SOURCES),
  verified: z.boolean(),
  verifiedAt: InstantSchema.nullable(),
  position: z.string().nullable(),
  note: z.string().nullable(),
});

const ProductFitmentsSchema = z.object({ productId: IdSchema, productName: z.string(), fitments: z.array(FitmentSchema) });

export const fitmentsGetContract = defineRoute({
  id: "autoParts.fitments.get",
  method: "GET",
  path: "/api/v1/auto-parts/fitments/products/:productId",
  auth: MEMBER,
  permission: [...READ_CATALOGUE],
  rateLimit: read("fitments"),
  tags: ["auto-parts"],
  params: ProductParams,
  summary: "The vehicles a part fits",
  response: ProductFitmentsSchema,
});

export const fitmentsSaveContract = defineRoute({
  id: "autoParts.fitments.save",
  method: "PUT",
  path: "/api/v1/auto-parts/fitments/products/:productId",
  auth: MEMBER,
  permission: "products.edit",
  rateLimit: write("fitments"),
  tags: ["auto-parts"],
  params: ProductParams,
  body: z.object({
    fitments: z
      .array(
        z.object({
          vehicleModelId: IdSchema,
          source: z.enum(FITMENT_SOURCES).optional(),
          verified: z.boolean().optional(),
          position: NullableText(60),
          note: NullableText(300),
        }),
      )
      .max(500),
  }),
  summary: "Save a part's fitments whole",
  description: "A vehicle left out is removed (kept as void); verifying stamps who and when.",
  response: ProductFitmentsSchema,
});

export const fitmentCascadeContract = defineRoute({
  id: "autoParts.fitments.cascade",
  method: "GET",
  path: "/api/v1/auto-parts/fitments/cascade",
  auth: MEMBER,
  permission: [...READ_CATALOGUE],
  rateLimit: read("fitments"),
  tags: ["auto-parts"],
  querystring: z.object({
    make: z.string().trim().max(80).optional(),
    model: z.string().trim().max(120).optional(),
    year: z.coerce.number().int().min(1900).max(2100).optional(),
    categoryId: z.string().trim().max(24).optional().describe("A category's id; '' for the parts with none."),
    locationId: IdSchema.optional(),
    condition: z.enum(PART_CONDITION_VALUES).optional().describe("BT HP2 (D-750): only the parts whose specification says this condition."),
  }),
  summary: "The till's search by vehicle: make → model → year → category → part",
  description: "Each step's choices; once the model is chosen, the parts that fit, verified first, with the branch's stock and bin when `locationId` is given.",
  response: z.object({
    makes: z.array(z.string()),
    models: z.array(z.string()),
    years: z.array(z.number().int()),
    categories: z.array(z.object({ id: IdSchema.nullable(), name: z.string(), count: z.number().int() })),
    parts: z.array(
      z.object({
        productId: IdSchema,
        name: z.string(),
        sku: z.string().nullable(),
        categoryId: IdSchema.nullable(),
        price: Money,
        verified: z.boolean(),
        available: Quantity.nullable(),
        bin: z.string().nullable(),
        fits: z.array(z.string()),
        condition: z.enum(PART_CONDITION_VALUES).nullable().describe("BT HP2 (D-750): Genuine, Aftermarket, Used or Reconditioned, from the specification."),
        spec: z.string().describe("BT HP2 (D-750): the spec line (\"10W-40 · API SN\", \"90/90-17 · 49P\", \"12 Ah · 200 A\"); '' when none."),
      }),
    ),
  }),
});

export const fitmentSnapshotContract = defineRoute({
  id: "autoParts.fitments.snapshot",
  method: "GET",
  path: "/api/v1/auto-parts/fitments/snapshot",
  auth: MEMBER,
  permission: [...READ_CATALOGUE],
  rateLimit: read("fitments"),
  tags: ["auto-parts"],
  summary: "The till's offline fitment snapshot (models and fitments)",
  response: z.object({
    version: z.string().describe("Changes with any model or fitment change: the till refreshes its copy when it differs."),
    models: z.array(
      z.object({
        id: IdSchema,
        vehicleType: z.string(),
        make: z.string(),
        model: z.string(),
        yearFrom: z.number().int(),
        yearTo: z.number().int().nullable(),
        engine: z.string().nullable(),
        engineCc: z.number().int().nullable(),
        fuel: z.string().nullable(),
      }),
    ),
    fitments: z.record(z.string(), z.array(z.tuple([IdSchema, z.boolean()]))).describe("Product id → [vehicle model id, verified]."),
  }),
});

// ------------------------------------------------------------------ customer vehicles

const CustomerVehicleSchema = z.object({
  id: IdSchema,
  customer: z.object({ id: IdSchema, name: z.string(), phone: z.string().nullable() }),
  vehicleModel: z.object({ id: IdSchema, label: z.string(), make: z.string(), model: z.string(), yearFrom: z.number().int(), yearTo: z.number().int().nullable() }).nullable(),
  registration: z.string().nullable(),
  vin: z.string().nullable(),
  engineNo: z.string().nullable(),
  modelYear: z.number().int().nullable(),
  colour: z.string().nullable(),
  label: z.string().nullable(),
  title: z.string(),
  fleet: z.object({ id: IdSchema, name: z.string() }).nullable(),
  fleetUnitNo: z.string().nullable(),
  lastOdometerKm: z.number().int().nullable(),
  lastOdometerOn: Day.nullable(),
  serviceEveryKm: z.number().int().nullable(),
  serviceEveryDays: z.number().int().nullable(),
  lastServiceOn: Day.nullable(),
  lastServiceKm: z.number().int().nullable(),
  nextServiceOn: Day.nullable(),
  nextServiceKm: z.number().int().nullable(),
  remindersOn: z.boolean(),
  note: z.string().nullable(),
  status: Status,
  updatedAt: InstantSchema,
});

const CustomerVehicleBody = z.object({
  customerId: IdSchema,
  vehicleModelId: IdSchema.nullable().optional(),
  registration: NullableText(40),
  vin: NullableText(40),
  engineNo: NullableText(40),
  modelYear: z.number().int().nullable().optional(),
  colour: NullableText(40),
  label: NullableText(80),
  fleetId: IdSchema.nullable().optional(),
  fleetUnitNo: NullableText(40),
  serviceEveryKm: z.number().int().nullable().optional(),
  serviceEveryDays: z.number().int().nullable().optional(),
  remindersOn: z.boolean().optional(),
  note: NullableText(500),
});

export const customerVehiclesFindContract = defineRoute({
  id: "autoParts.customerVehicles.find",
  method: "GET",
  path: "/api/v1/auto-parts/customer-vehicles",
  auth: MEMBER,
  permission: [...READ_VEHICLES],
  rateLimit: read("customer-vehicles"),
  tags: ["auto-parts"],
  querystring: z.object({ customerId: IdSchema.optional(), fleetId: IdSchema.optional(), q: z.string().trim().max(80).optional(), status: Status.optional() }),
  summary: "Customers' vehicles, by customer, fleet, registration, VIN, engine number or name",
  response: z.object({ vehicles: z.array(CustomerVehicleSchema) }),
});

export const customerVehicleCreateContract = defineRoute({
  id: "autoParts.customerVehicles.create",
  method: "POST",
  status: 201,
  path: "/api/v1/auto-parts/customer-vehicles",
  auth: MEMBER,
  permission: [...WRITE_VEHICLES],
  rateLimit: write("customer-vehicles"),
  tags: ["auto-parts"],
  body: CustomerVehicleBody,
  summary: "Add a customer's vehicle",
  description: "One active vehicle per registration and per VIN, however typed: 400 for a second.",
  response: CustomerVehicleSchema,
});

export const customerVehicleGetContract = defineRoute({
  id: "autoParts.customerVehicles.get",
  method: "GET",
  path: "/api/v1/auto-parts/customer-vehicles/:id",
  auth: MEMBER,
  permission: [...READ_VEHICLES],
  rateLimit: read("customer-vehicles"),
  tags: ["auto-parts"],
  params: IdParams,
  summary: "A customer's vehicle",
  response: CustomerVehicleSchema,
});

export const customerVehicleUpdateContract = defineRoute({
  id: "autoParts.customerVehicles.update",
  method: "PUT",
  path: "/api/v1/auto-parts/customer-vehicles/:id",
  auth: MEMBER,
  permission: [...WRITE_VEHICLES],
  rateLimit: write("customer-vehicles"),
  tags: ["auto-parts"],
  params: IdParams,
  body: CustomerVehicleBody,
  summary: "Change a customer's vehicle",
  response: CustomerVehicleSchema,
});

export const customerVehicleStatusContract = defineRoute({
  id: "autoParts.customerVehicles.status",
  method: "POST",
  path: "/api/v1/auto-parts/customer-vehicles/:id/status",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: write("customer-vehicles"),
  tags: ["auto-parts"],
  params: IdParams,
  body: StatusBody,
  summary: "Archive a vehicle (sold, scrapped) or bring it back",
  response: CustomerVehicleSchema,
});

export const customerVehicleOdometerContract = defineRoute({
  id: "autoParts.customerVehicles.odometer",
  method: "POST",
  path: "/api/v1/auto-parts/customer-vehicles/:id/odometer",
  auth: MEMBER,
  permission: [...WRITE_VEHICLES],
  rateLimit: write("customer-vehicles"),
  tags: ["auto-parts"],
  params: IdParams,
  body: z.object({ readingKm: Km, readOn: Day.optional(), note: NullableText(300) }),
  summary: "Record an odometer reading",
  description: "Not a day in the future, not below an earlier day's reading: 400. Only this vehicle's next due moves.",
  response: CustomerVehicleSchema,
});

export const customerVehicleServiceContract = defineRoute({
  id: "autoParts.customerVehicles.service",
  method: "POST",
  path: "/api/v1/auto-parts/customer-vehicles/:id/service",
  auth: MEMBER,
  permission: [...WRITE_VEHICLES],
  rateLimit: write("customer-vehicles"),
  tags: ["auto-parts"],
  params: IdParams,
  body: z.object({ doneOn: Day.optional(), km: Km.nullable().optional(), note: NullableText(300) }),
  summary: "Record a service: the plan starts again from this day and km",
  response: CustomerVehicleSchema,
});

export const customerVehicleHistoryContract = defineRoute({
  id: "autoParts.customerVehicles.history",
  method: "GET",
  path: "/api/v1/auto-parts/customer-vehicles/:id/history",
  auth: MEMBER,
  permission: ["customers.view", "sales.view"],
  rateLimit: read("customer-vehicles"),
  tags: ["auto-parts"],
  params: IdParams,
  summary: "A vehicle's purchases, returns, jobs, readings, reminders and maintenance",
  response: z.object({
    vehicle: CustomerVehicleSchema,
    readings: z.array(z.object({ id: IdSchema, readingKm: z.number().int(), readOn: Day, source: z.string(), note: z.string().nullable() })),
    pace: z.number().nullable().describe("Km a day from its readings."),
    projectedKmToday: z.number().int().nullable(),
    lines: z.array(
      z.object({
        kind: z.enum(["sale", "return", "service_job"]),
        documentId: IdSchema,
        documentNumber: z.string().nullable(),
        itemName: z.string().nullable(),
        qty: Quantity.nullable(),
        amount: Money.nullable(),
        returnReason: z.enum(VEHICLE_RETURN_REASONS).nullable(),
        odometerKm: z.number().int().nullable(),
        at: InstantSchema,
      }),
    ),
    reminders: z.array(z.object({ id: IdSchema, dueOn: Day.nullable(), dueKm: z.number().int().nullable(), trigger: z.enum(["date", "km"]), status: z.enum(["queued", "sent", "skipped", "failed"]), sentAt: InstantSchema.nullable(), skipReason: z.string().nullable() })),
    maintenance: z.array(z.object({ id: IdSchema, doneOn: Day, odometerKm: z.number().int().nullable(), cost: Money.nullable(), note: z.string().nullable() })),
    spentTotal: Money.describe("Parts bought for it less returns, plus maintenance recorded."),
  }),
});

// ------------------------------------------------------------------ lines

const Pick = { customerVehicleId: IdSchema.nullable().optional(), vehicleModelId: IdSchema.nullable().optional() };

export const saleVehicleLinkContract = defineRoute({
  id: "autoParts.lines.sale",
  method: "POST",
  path: "/api/v1/auto-parts/sales/:saleId/vehicle",
  auth: MEMBER,
  permission: ["pos.access", "sales.create", "sales.edit"],
  rateLimit: write("lines"),
  tags: ["auto-parts"],
  params: z.object({ saleId: IdSchema }),
  body: z.object({ ...Pick, odometerKm: Km.nullable().optional(), lines: z.array(z.object({ saleLineId: IdSchema, ...Pick })).max(500).optional() }),
  summary: "The vehicle a sale's lines are for (once per line)",
  description: "Absent `lines`: every product line. A retry links nothing more (`linked` 0). The vehicle must be the sale's customer's.",
  response: z.object({ linked: z.number().int() }),
});

export const saleVehicleGetContract = defineRoute({
  id: "autoParts.lines.saleGet",
  method: "GET",
  path: "/api/v1/auto-parts/sales/:saleId/vehicle",
  auth: MEMBER,
  permission: ["sales.view", "pos.access", "pos.return"],
  rateLimit: read("lines"),
  tags: ["auto-parts"],
  params: z.object({ saleId: IdSchema }),
  summary: "The vehicles a sale's lines were sold for",
  response: z.object({ lines: z.array(z.object({ saleLineId: IdSchema, customerVehicleId: IdSchema.nullable(), vehicleModelId: IdSchema.nullable(), label: z.string().nullable(), odometerKm: Km.nullable() })) }),
});

export const returnVehicleLinkContract = defineRoute({
  id: "autoParts.lines.return",
  method: "POST",
  path: "/api/v1/auto-parts/returns/:returnId/vehicle",
  auth: MEMBER,
  permission: ["pos.return", "sales.edit"],
  rateLimit: write("lines"),
  tags: ["auto-parts"],
  params: z.object({ returnId: IdSchema }),
  body: z.object({ reason: z.enum(VEHICLE_RETURN_REASONS), ...Pick, lines: z.array(z.object({ returnLineId: IdSchema, ...Pick })).max(500).optional() }),
  summary: "A return's reason and the vehicle (once per line)",
  description: "A wrong fit needs the vehicle's model: the one named, the customer vehicle's, or the one the line was sold for.",
  response: z.object({ linked: z.number().int() }),
});

export const jobVehicleLinkContract = defineRoute({
  id: "autoParts.lines.job",
  method: "POST",
  path: "/api/v1/auto-parts/jobs/:jobId/vehicle",
  auth: MEMBER,
  permission: ["jobs.update", "jobs.create", "jobs.manage"],
  rateLimit: write("lines"),
  tags: ["auto-parts"],
  params: z.object({ jobId: IdSchema }),
  body: z.object({ customerVehicleId: IdSchema, odometerKm: Km.nullable().optional() }),
  summary: "The vehicle a service job is for",
  response: z.object({ linked: z.number().int() }),
});

export const jobVehicleGetContract = defineRoute({
  id: "autoParts.lines.jobGet",
  method: "GET",
  path: "/api/v1/auto-parts/jobs/:jobId/vehicle",
  auth: MEMBER,
  permission: ["jobs.view", "jobs.update", "jobs.create", "jobs.manage"],
  rateLimit: read("lines"),
  tags: ["auto-parts"],
  params: z.object({ jobId: IdSchema }),
  summary: "The vehicle a service job is for (null when none was linked)",
  response: z.object({ vehicle: z.object({ customerVehicleId: IdSchema.nullable(), label: z.string().nullable(), odometerKm: Km.nullable() }).nullable() }),
});

export const wrongFitReportContract = defineRoute({
  id: "autoParts.reports.wrongFit",
  method: "GET",
  path: "/api/v1/auto-parts/reports/wrong-fit",
  auth: MEMBER,
  permission: ["reports.sales", "sales.view", "products.view"],
  rateLimit: read("reports"),
  tags: ["auto-parts"],
  querystring: z.object({ fromDay: Day, toDay: Day.describe("Exclusive."), make: z.string().trim().max(80).optional() }),
  summary: "Wrong-fit returns by make, model and year",
  response: z.object({
    rows: z.array(
      z.object({
        make: z.string(),
        model: z.string(),
        year: z.string(),
        vehicleModelId: IdSchema,
        returns: z.number().int(),
        qty: Quantity,
        amount: Money,
        products: z.array(z.object({ productId: IdSchema.nullable(), name: z.string(), qty: Quantity })),
      }),
    ),
  }),
});

// ------------------------------------------------------------------ reminders and settings

const SettingsSchema = z.object({
  coreReturnDays: z.number().int(),
  remindersOn: z.boolean(),
  reminderLeadDays: z.number().int(),
  reminderLeadKm: z.number().int(),
  serviceEveryKm: z.number().int(),
  serviceEveryDays: z.number().int(),
  kmPerDay: z.number().int(),
  reminderTemplate: z.string().nullable(),
});

export const remindersFindContract = defineRoute({
  id: "autoParts.reminders.find",
  method: "GET",
  path: "/api/v1/auto-parts/reminders",
  auth: MEMBER,
  permission: "customers.view",
  rateLimit: read("reminders"),
  tags: ["auto-parts"],
  summary: "The latest service reminders and the vehicles due within the lead days",
  response: z.object({
    dueSoon: z.array(z.object({ id: IdSchema, label: z.string().nullable(), registration: z.string().nullable(), customerName: z.string().nullable(), nextServiceOn: Day.nullable() })),
    reminders: z.array(
      z.object({
        id: IdSchema,
        customerVehicleId: IdSchema,
        vehicle: z.string(),
        customer: z.object({ id: IdSchema, name: z.string() }),
        dueOn: Day.nullable(),
        dueKm: z.number().int().nullable(),
        trigger: z.enum(["date", "km"]),
        status: z.enum(["queued", "sent", "skipped", "failed"]),
        skipReason: z.string().nullable(),
        sentAt: InstantSchema.nullable(),
        createdAt: InstantSchema,
      }),
    ),
  }),
});

export const autoPartsSettingsGetContract = defineRoute({
  id: "autoParts.settings.get",
  method: "GET",
  path: "/api/v1/auto-parts/settings",
  auth: MEMBER,
  permission: ["settings.inventory", "products.view", "customers.view"],
  rateLimit: read("settings"),
  tags: ["auto-parts"],
  summary: "The shop's auto parts settings (core return days, service plan, reminders)",
  response: SettingsSchema,
});

export const autoPartsSettingsSaveContract = defineRoute({
  id: "autoParts.settings.save",
  method: "PUT",
  path: "/api/v1/auto-parts/settings",
  auth: MEMBER,
  permission: "settings.inventory",
  rateLimit: write("settings"),
  tags: ["auto-parts"],
  body: SettingsSchema.partial().extend({ reminderTemplate: z.string().trim().max(500).nullable().optional() }),
  summary: "Change the shop's auto parts settings (what is sent; the rest stays)",
  response: SettingsSchema,
});

// ------------------------------------------------------------------ diagrams and labels

const HotspotBody = z.object({ callout: Text(20).min(1), x: z.number().min(0).max(100), y: z.number().min(0).max(100), productId: IdSchema, note: NullableText(200) });
const DiagramBody = z.object({ title: Text(200).min(1), vehicleModelId: IdSchema.nullable().optional(), imageUrl: Text(2048).min(1), note: NullableText(500), hotspots: z.array(HotspotBody).max(300) });

const DiagramSchema = z.object({
  id: IdSchema,
  title: z.string(),
  vehicleModel: z.object({ id: IdSchema, label: z.string() }).nullable(),
  imageUrl: z.string(),
  note: z.string().nullable(),
  status: Status,
  hotspots: z.array(
    z.object({
      id: IdSchema,
      callout: z.string(),
      x: z.number().describe("Percent of the image's width."),
      y: z.number().describe("Percent of the image's height."),
      productId: IdSchema,
      productName: z.string(),
      sku: z.string().nullable(),
      price: Money,
      available: Quantity.nullable(),
      note: z.string().nullable(),
    }),
  ),
  updatedAt: InstantSchema,
});

export const diagramsFindContract = defineRoute({
  id: "autoParts.diagrams.find",
  method: "GET",
  path: "/api/v1/auto-parts/diagrams",
  auth: MEMBER,
  permission: [...READ_CATALOGUE],
  rateLimit: read("diagrams"),
  tags: ["auto-parts"],
  querystring: z.object({ vehicleModelId: IdSchema.optional(), productId: IdSchema.optional(), status: Status.optional() }),
  summary: "Exploded diagrams, by vehicle model or by a part on them",
  response: z.object({ diagrams: z.array(z.object({ id: IdSchema, title: z.string(), imageUrl: z.string(), vehicleModel: z.object({ id: IdSchema, label: z.string() }).nullable(), status: Status })) }),
});

export const diagramCreateContract = defineRoute({
  id: "autoParts.diagrams.create",
  method: "POST",
  status: 201,
  path: "/api/v1/auto-parts/diagrams",
  auth: MEMBER,
  permission: "products.edit",
  rateLimit: write("diagrams"),
  tags: ["auto-parts"],
  body: DiagramBody,
  summary: "Add an exploded diagram with its hotspots",
  response: DiagramSchema,
});

export const diagramGetContract = defineRoute({
  id: "autoParts.diagrams.get",
  method: "GET",
  path: "/api/v1/auto-parts/diagrams/:id",
  auth: MEMBER,
  permission: [...READ_CATALOGUE],
  rateLimit: read("diagrams"),
  tags: ["auto-parts"],
  params: IdParams,
  querystring: z.object({ locationId: IdSchema.optional() }),
  summary: "A diagram, its hotspots and each part's price (and the branch's stock)",
  response: DiagramSchema,
});

export const diagramUpdateContract = defineRoute({
  id: "autoParts.diagrams.update",
  method: "PUT",
  path: "/api/v1/auto-parts/diagrams/:id",
  auth: MEMBER,
  permission: "products.edit",
  rateLimit: write("diagrams"),
  tags: ["auto-parts"],
  params: IdParams,
  body: DiagramBody,
  summary: "Change a diagram, its hotspots saved whole",
  response: DiagramSchema,
});

export const diagramStatusContract = defineRoute({
  id: "autoParts.diagrams.status",
  method: "POST",
  path: "/api/v1/auto-parts/diagrams/:id/status",
  auth: MEMBER,
  permission: "products.edit",
  rateLimit: write("diagrams"),
  tags: ["auto-parts"],
  params: IdParams,
  body: StatusBody,
  summary: "Archive a diagram or bring it back",
  response: DiagramSchema,
});

export const shelfLabelsContract = defineRoute({
  id: "autoParts.labels.shelf",
  method: "POST",
  path: "/api/v1/auto-parts/shelf-labels",
  auth: MEMBER,
  permission: ["products.view", "inventory.view"],
  rateLimit: read("labels"),
  tags: ["auto-parts"],
  body: z.object({ productIds: z.array(IdSchema).min(1).max(200), locationId: IdSchema }),
  summary: "Shelf/bin labels of some parts at a branch (a read sent as POST: the list is long)",
  response: z.object({
    labels: z.array(z.object({ productId: IdSchema, name: z.string(), sku: z.string().nullable(), barcode: z.string().nullable(), price: Money, bin: z.string().nullable(), fits: z.string(), condition: z.enum(PART_CONDITION_VALUES).nullable(), spec: z.string() })),
  }),
});

// ------------------------------------------------------------------ core deposits

const CoreRuleSchema = z.object({ productId: IdSchema, productName: z.string(), amount: Money.nullable(), returnDays: z.number().int().nullable(), active: z.boolean() });

const CoreDepositSchema = z.object({
  id: IdSchema,
  saleId: IdSchema,
  saleNumber: z.string(),
  saleLineId: IdSchema,
  productId: IdSchema,
  itemName: z.string(),
  customer: z.object({ id: IdSchema.nullable(), name: z.string().nullable() }),
  customerVehicleId: IdSchema.nullable(),
  locationId: IdSchema,
  qty: Quantity,
  unitAmount: Money,
  amount: Money,
  method: z.string(),
  dueOn: Day,
  status: z.enum(["outstanding", "returned", "forfeited", "void"]),
  returnedQty: Quantity,
  refundedAmount: Money,
  forfeitedAmount: Money,
  heldAmount: Money.describe("Still held: the amount less refunded and forfeited."),
  daysLeft: z.number().int().nullable().describe("Days to the due day (negative: overdue); null once settled."),
  settledAt: InstantSchema.nullable(),
  createdAt: InstantSchema,
});

export const coreRulesListContract = defineRoute({
  id: "autoParts.cores.rules",
  method: "GET",
  path: "/api/v1/auto-parts/cores/rules",
  auth: MEMBER,
  permission: ["products.view", "pos.access"],
  rateLimit: read("cores"),
  tags: ["auto-parts"],
  summary: "Every item sold with a core deposit (the till's list)",
  response: z.object({ rules: z.array(z.object({ productId: IdSchema, amount: Money, returnDays: z.number().int() })) }),
});

export const coreRuleGetContract = defineRoute({
  id: "autoParts.cores.ruleGet",
  method: "GET",
  path: "/api/v1/auto-parts/cores/rules/:productId",
  auth: MEMBER,
  permission: ["products.view", "pos.access"],
  rateLimit: read("cores"),
  tags: ["auto-parts"],
  params: ProductParams,
  summary: "A part's core deposit",
  response: CoreRuleSchema,
});

export const coreRuleSaveContract = defineRoute({
  id: "autoParts.cores.ruleSave",
  method: "PUT",
  path: "/api/v1/auto-parts/cores/rules/:productId",
  auth: MEMBER,
  permission: "products.edit",
  rateLimit: write("cores"),
  tags: ["auto-parts"],
  params: ProductParams,
  body: z.object({ amount: decimalIn("money", { gt: 0 }).nullable(), returnDays: z.number().int().min(1).max(365).nullable().optional(), active: z.boolean().optional() }),
  summary: "Set a part's core deposit (null or inactive: sold without a core from now on)",
  response: CoreRuleSchema,
});

export const coreChargeContract = defineRoute({
  id: "autoParts.cores.charge",
  method: "POST",
  path: "/api/v1/auto-parts/cores/charge",
  auth: MEMBER,
  permission: ["pos.access", "sales.create"],
  rateLimit: write("cores"),
  tags: ["auto-parts"],
  body: z.object({
    saleId: IdSchema,
    method: z.string().trim().min(1).max(30).describe("The way the deposit is paid: cash, card, bkash, …"),
    registerSessionId: IdSchema.nullable().optional(),
    lines: z.array(z.object({ saleLineId: IdSchema, qty: decimalIn("quantity", { gt: 0 }).optional() })).max(200).optional(),
  }),
  summary: "Charge the core deposits of a sale's parts (once per line)",
  description: "Absent `lines`: every line of an item with a core rule. A retry answers the deposits already made (`charged` 0). The deposit is not on the sale: it is a liability until the core comes back.",
  response: z.object({ deposits: z.array(CoreDepositSchema), charged: z.number().int(), total: Money }),
});

export const coreDepositsFindContract = defineRoute({
  id: "autoParts.cores.find",
  method: "GET",
  path: "/api/v1/auto-parts/cores",
  auth: MEMBER,
  permission: ["sales.view", "pos.access"],
  rateLimit: read("cores"),
  tags: ["auto-parts"],
  querystring: z.object({
    status: z.enum(["outstanding", "returned", "forfeited", "all"]).optional(),
    overdue: z.enum(["true", "false"]).optional().transform((value) => value === "true"),
    customerId: IdSchema.optional(),
    saleId: IdSchema.optional(),
    q: z.string().trim().max(80).optional(),
  }),
  summary: "The core deposits outstanding (overdue first), or settled",
  response: z.object({ deposits: z.array(CoreDepositSchema), heldTotal: Money, overdue: z.number().int() }),
});

export const coreDepositEventsContract = defineRoute({
  id: "autoParts.cores.events",
  method: "GET",
  path: "/api/v1/auto-parts/cores/:id/events",
  auth: MEMBER,
  permission: ["sales.view", "pos.access"],
  rateLimit: read("cores"),
  tags: ["auto-parts"],
  params: IdParams,
  summary: "A deposit's charge, refunds and forfeit",
  response: z.object({ events: z.array(z.object({ id: IdSchema, kind: z.enum(["charge", "refund", "forfeit"]), qty: Quantity, amount: Money, method: z.string().nullable(), note: z.string().nullable(), posted: z.boolean(), at: InstantSchema })) }),
});

export const coreReturnContract = defineRoute({
  id: "autoParts.cores.return",
  method: "POST",
  path: "/api/v1/auto-parts/cores/:id/return",
  auth: MEMBER,
  permission: ["pos.return", "sales.edit"],
  rateLimit: write("cores"),
  tags: ["auto-parts"],
  params: IdParams,
  body: z.object({ qty: decimalIn("quantity", { gt: 0 }), method: z.string().trim().max(30).nullable().optional(), registerSessionId: IdSchema.nullable().optional(), note: NullableText(300) }),
  summary: "The old part came back: refund its units' share",
  description: "Refunded the way it was taken unless `method` says otherwise. 400 once settled or forfeited.",
  response: CoreDepositSchema,
});

export const coreForfeitContract = defineRoute({
  id: "autoParts.cores.forfeit",
  method: "POST",
  path: "/api/v1/auto-parts/cores/:id/forfeit",
  auth: MEMBER,
  permission: ["pos.return", "sales.edit"],
  rateLimit: write("cores"),
  tags: ["auto-parts"],
  params: IdParams,
  body: z.object({ note: NullableText(300) }),
  summary: "The customer keeps the old part: keep what is left of the deposit",
  response: CoreDepositSchema,
});

// ------------------------------------------------------------------ fleets

const FleetSchema = z.object({
  id: IdSchema,
  customer: z.object({ id: IdSchema, name: z.string() }),
  name: z.string(),
  contactName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  note: z.string().nullable(),
  status: Status,
  vehicleCount: z.number().int(),
  updatedAt: InstantSchema,
  tradeType: z.string().nullable().describe("BT HP2 (D-750): the company's trade type (`fleet`, `taxi`, `insurance`…)."),
  tradeTypeLabel: z.string().nullable(),
});

const FleetDetailSchema = z.object({
  trade: TillTradeSchema.nullable().describe("BT HP2 (D-750): what the company's trade gives the fleet (price list, credit, floor policy); null: no trade."),
  fleet: FleetSchema,
  vehicles: z.array(z.object({ id: IdSchema, title: z.string(), registration: z.string().nullable(), fleetUnitNo: z.string().nullable(), lastOdometerKm: z.number().int().nullable(), lastOdometerOn: Day.nullable() })),
  plans: z.array(z.object({ id: IdSchema, task: z.string(), customerVehicleId: IdSchema.nullable(), everyKm: z.number().int().nullable(), everyDays: z.number().int().nullable(), note: z.string().nullable(), status: Status })),
  schedule: z.array(
    z.object({
      planId: IdSchema,
      task: z.string(),
      customerVehicleId: IdSchema,
      vehicle: z.string(),
      everyKm: z.number().int().nullable(),
      everyDays: z.number().int().nullable(),
      lastDoneOn: Day.nullable(),
      lastDoneKm: z.number().int().nullable(),
      nextDueOn: Day.nullable(),
      nextDueKm: z.number().int().nullable(),
      state: z.enum(["overdue", "soon", "ok"]),
    }),
  ),
});

const FleetBody = z.object({ customerId: IdSchema, name: Text(200).min(1), contactName: NullableText(200), contactPhone: NullableText(40), note: NullableText(500) });
const PlanBody = z.object({ customerVehicleId: IdSchema.nullable().optional(), task: Text(200).min(1), everyKm: z.number().int().nullable().optional(), everyDays: z.number().int().nullable().optional(), note: NullableText(500) });
const PlanParams = z.object({ planId: IdSchema });

export const fleetsFindContract = defineRoute({
  id: "autoParts.fleets.find",
  method: "GET",
  path: "/api/v1/auto-parts/fleets",
  auth: MEMBER,
  permission: "customers.view",
  rateLimit: read("fleets"),
  tags: ["auto-parts"],
  querystring: z.object({ status: Status.optional() }),
  summary: "The fleets (company customers) and their vehicle counts",
  response: z.object({ fleets: z.array(FleetSchema) }),
});

export const fleetCreateContract = defineRoute({
  id: "autoParts.fleets.create",
  method: "POST",
  status: 201,
  path: "/api/v1/auto-parts/fleets",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: write("fleets"),
  tags: ["auto-parts"],
  body: FleetBody,
  summary: "Make a company customer a fleet",
  description: "One fleet per customer: 400 for a second.",
  response: FleetSchema,
});

export const fleetGetContract = defineRoute({
  id: "autoParts.fleets.get",
  method: "GET",
  path: "/api/v1/auto-parts/fleets/:id",
  auth: MEMBER,
  permission: "customers.view",
  rateLimit: read("fleets"),
  tags: ["auto-parts"],
  params: IdParams,
  summary: "A fleet, its vehicles, plans and maintenance schedule",
  response: FleetDetailSchema,
});

export const fleetUpdateContract = defineRoute({
  id: "autoParts.fleets.update",
  method: "PUT",
  path: "/api/v1/auto-parts/fleets/:id",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: write("fleets"),
  tags: ["auto-parts"],
  params: IdParams,
  body: FleetBody,
  summary: "Change a fleet",
  response: FleetSchema,
});

export const fleetStatusContract = defineRoute({
  id: "autoParts.fleets.status",
  method: "POST",
  path: "/api/v1/auto-parts/fleets/:id/status",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: write("fleets"),
  tags: ["auto-parts"],
  params: IdParams,
  body: StatusBody,
  summary: "Archive a fleet or bring it back",
  response: FleetSchema,
});

export const fleetPlanCreateContract = defineRoute({
  id: "autoParts.fleets.planCreate",
  method: "POST",
  path: "/api/v1/auto-parts/fleets/:id/plans",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: write("fleets"),
  tags: ["auto-parts"],
  params: IdParams,
  body: PlanBody,
  summary: "Add a maintenance plan (a task every km and/or days, one vehicle or all)",
  response: FleetDetailSchema,
});

export const fleetPlanUpdateContract = defineRoute({
  id: "autoParts.fleets.planUpdate",
  method: "PUT",
  path: "/api/v1/auto-parts/fleets/plans/:planId",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: write("fleets"),
  tags: ["auto-parts"],
  params: PlanParams,
  body: PlanBody.extend({ fleetId: IdSchema }),
  summary: "Change a maintenance plan",
  response: FleetDetailSchema,
});

export const fleetPlanStatusContract = defineRoute({
  id: "autoParts.fleets.planStatus",
  method: "POST",
  path: "/api/v1/auto-parts/fleets/plans/:planId/status",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: write("fleets"),
  tags: ["auto-parts"],
  params: PlanParams,
  body: StatusBody,
  summary: "Stop a maintenance plan or start it again",
  response: FleetDetailSchema,
});

export const fleetMaintenanceContract = defineRoute({
  id: "autoParts.fleets.maintenance",
  method: "POST",
  path: "/api/v1/auto-parts/fleets/plans/:planId/done",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: write("fleets"),
  tags: ["auto-parts"],
  params: PlanParams,
  body: z.object({ customerVehicleId: IdSchema, doneOn: Day.optional(), odometerKm: Km.nullable().optional(), cost: decimalIn("money", { min: 0 }).nullable().optional(), saleId: IdSchema.nullable().optional(), note: NullableText(300) }),
  summary: "Record a task done on a fleet vehicle (its cost, the odometer)",
  response: FleetDetailSchema,
});

export const fleetCostContract = defineRoute({
  id: "autoParts.fleets.cost",
  method: "GET",
  path: "/api/v1/auto-parts/fleets/:id/cost",
  auth: MEMBER,
  permission: ["customers.view", "sales.view"],
  rateLimit: read("fleets"),
  tags: ["auto-parts"],
  params: IdParams,
  querystring: z.object({ fromDay: Day, toDay: Day.describe("Exclusive.") }),
  summary: "Cost per vehicle of a fleet in a period: parts less returns, plus maintenance",
  response: z.object({
    rows: z.array(
      z.object({ customerVehicleId: IdSchema, vehicle: z.string(), partsAmount: Money, returnsAmount: Money, maintenanceCost: Money, total: Money, lines: z.number().int(), tasks: z.number().int() }),
    ),
    total: Money,
  }),
});

export const returnFindContract = defineRoute({
  id: "autoParts.lines.returnFind",
  method: "GET",
  path: "/api/v1/auto-parts/returns/find",
  auth: MEMBER,
  permission: ["pos.return", "sales.edit"],
  rateLimit: read("lines"),
  tags: ["auto-parts"],
  querystring: z.object({ number: z.string().trim().min(1).max(40) }),
  summary: "A return by its number, its lines and the vehicle each was sold for (to record a wrong fit)",
  response: z.object({
    id: IdSchema,
    number: z.string(),
    saleId: IdSchema,
    saleNumber: z.string(),
    customerId: IdSchema.nullable(),
    lines: z.array(z.object({ id: IdSchema, name: z.string(), qty: Quantity, amount: Money, soldForModelId: IdSchema.nullable(), soldForVehicleId: IdSchema.nullable(), reason: z.enum(VEHICLE_RETURN_REASONS).nullable() })),
  }),
});

// ------------------------------------------------------------------ part numbers (BT HP2, D-750)

const LookupItem = z.object({
  id: IdSchema,
  name: z.string(),
  sku: z.string().nullable(),
  price: Money,
  status: z.string(),
  stockHere: Quantity.nullable(),
  condition: z.enum(PART_CONDITION_VALUES).nullable(),
  spec: z.string(),
});
const PartNumber = z.object({ id: IdSchema, kind: z.string(), number: z.string(), maker: z.string().nullable() });

export const partNumberLookupContract = defineRoute({
  id: "autoParts.numbers.lookup",
  method: "GET",
  path: "/api/v1/auto-parts/numbers/lookup",
  auth: MEMBER,
  permission: [...READ_CATALOGUE],
  rateLimit: read("numbers"),
  tags: ["auto-parts"],
  querystring: z.object({ number: z.string().trim().min(2).max(60), locationId: IdSchema.optional() }),
  summary: "The till's Part number dialog: an SKU, barcode or OEM/aftermarket/old number → the current part, its chain and alternates",
  description: "D-774's lookup with each part's condition and spec line. One result per part the number leads to now.",
  response: z.object({
    number: z.string(),
    normalized: z.string(),
    results: z.array(
      z.object({
        matched: LookupItem.extend({ via: z.enum(["sku", "barcode", "part_number"]), partNumber: PartNumber.nullable() }),
        chain: z.array(LookupItem),
        current: LookupItem,
        alternates: z.array(LookupItem),
        compatible: z.array(LookupItem),
        partNumbers: z.array(PartNumber),
      }),
    ),
  }),
});

export const partNumberImportContract = defineRoute({
  id: "autoParts.numbers.import",
  method: "POST",
  path: "/api/v1/auto-parts/numbers/import",
  auth: MEMBER,
  permission: "products.edit",
  rateLimit: write("numbers"),
  tags: ["auto-parts"],
  body: z.object({
    text: z.string().min(1).max(400_000).describe("One fact a line: `SKU,kind,value[,maker]`; kind oem, aftermarket, old, maker, supersedes, alternate or chain (`OLD1 > OLD2`, oldest first)."),
    dryRun: z.boolean().optional().describe("True (the default): check only, nothing written."),
  }),
  summary: "Bulk import of part numbers and supersession chains",
  description: "Written through the shared writers: a step that closes a circle or gives an old part a second replacement is refused (that line alone). One BULK_ACTION audit row.",
  response: z.object({
    dryRun: z.boolean(),
    lines: z.number().int(),
    numbers: z.number().int(),
    supersessions: z.number().int(),
    alternates: z.number().int(),
    unchanged: z.number().int(),
    problems: z.array(z.object({ line: z.number().int(), message: z.string() })),
  }),
});

/** BT P Auto Parts' contracts. */
export const AUTO_PARTS_CONTRACTS = [
  partNumberLookupContract,
  partNumberImportContract,
  vehicleModelsFindContract,
  vehicleModelCreateContract,
  vehicleModelUpdateContract,
  vehicleModelStatusContract,
  fitmentsGetContract,
  fitmentsSaveContract,
  fitmentCascadeContract,
  fitmentSnapshotContract,
  customerVehiclesFindContract,
  customerVehicleCreateContract,
  customerVehicleGetContract,
  customerVehicleUpdateContract,
  customerVehicleStatusContract,
  customerVehicleOdometerContract,
  customerVehicleServiceContract,
  customerVehicleHistoryContract,
  saleVehicleLinkContract,
  saleVehicleGetContract,
  returnVehicleLinkContract,
  returnFindContract,
  jobVehicleLinkContract,
  jobVehicleGetContract,
  wrongFitReportContract,
  remindersFindContract,
  autoPartsSettingsGetContract,
  autoPartsSettingsSaveContract,
  diagramsFindContract,
  diagramCreateContract,
  diagramGetContract,
  diagramUpdateContract,
  diagramStatusContract,
  shelfLabelsContract,
  coreRulesListContract,
  coreRuleGetContract,
  coreRuleSaveContract,
  coreChargeContract,
  coreDepositsFindContract,
  coreDepositEventsContract,
  coreReturnContract,
  coreForfeitContract,
  fleetsFindContract,
  fleetCreateContract,
  fleetGetContract,
  fleetUpdateContract,
  fleetStatusContract,
  fleetPlanCreateContract,
  fleetPlanUpdateContract,
  fleetPlanStatusContract,
  fleetMaintenanceContract,
  fleetCostContract,
] as const;
