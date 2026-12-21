import * as z from "zod";
import { defineRoute } from "./route";
import { decimalIn, IdSchema, InstantSchema, Money, Quantity } from "./common";

/**
 * BT T1 Electronics (D-769; docs/business-types/03-electronics.md, 13-electronics-installments.md).
 *
 * - `electronics.devices.*` (`/api/v1/electronics/devices/:productId`): a stock item as a device and its IMEIs per unit
 *   (0, 1, 2). The type-only feature `electronics.devices` (CONTRACT_FEATURES `electronics.`): an electronics shop's
 *   alone; another type's is 403 MODULE_DISABLED.
 * - `serials.*` (`/api/v1/serials/*`): a unit's trace by its serial or either IMEI (where it is, every step, its sale and
 *   customer, its warranty today), a customer's units, and the units of an item a till may pick at its branch. Any shop's.
 * - `warranty.cards.*` (`/api/v1/warranty/cards*`): a sale's warranty cards, issued once (`WCD-…`) while Settings → POS
 *   "Warranty cards" is on (400 otherwise) and printed as A4 as the claim slip is (202, poll the render), each print
 *   counted. Any shop's.
 *
 * BT T3 Electronics (D-771): `electronics.units.*` (`/api/v1/electronics/units/:serialId*`): a unit's first activation and
 * its used grade with the condition behind it; `electronics.gradePrices.*` (`/api/v1/electronics/devices/:productId/grade-prices`):
 * a product's price for a unit of each grade, which prices a sale line of units of that grade. Type-only, as the profile.
 *
 * Another branch's sale or unit is 404; another business's is never seen.
 */

const MEMBER = ["member"] as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const SEE_UNITS = ["inventory.view", "inventory.warranty", "sales.view"] as const;
const SEE_CARDS = ["pos.access", "sales.view", "inventory.warranty", "inventory.view"] as const;

export const WARRANTY_BASES = ["sale", "activation"] as const;
export const ACTIVATION_SOURCES = ["store", "customer", "manufacturer", "warranty_claim", "other"] as const;
export const UNIT_GRADES = ["A", "B", "C"] as const;
export const SCREEN_CONDITIONS = ["perfect", "light_marks", "scratched", "cracked"] as const;
export const BODY_CONDITIONS = ["perfect", "light_marks", "scratched", "dented"] as const;

export const DEVICE_SUBTYPES = ["mobile", "tablet", "laptop", "desktop", "tv", "audio", "camera", "wearable", "appliance", "accessory", "other"] as const;

const DeviceProfileSchema = z.object({
  productId: IdSchema,
  productName: z.string(),
  subtype: z.enum(DEVICE_SUBTYPES).nullable().describe("Null: not described as a device yet."),
  imeiSlots: z.union([z.literal(0), z.literal(1), z.literal(2)]).describe("IMEIs per unit: 0 none, 1, or 2 (a dual-SIM phone)."),
  trackSerials: z.boolean().describe("The product tracks serial numbers (IMEIs need it)."),
  warrantyBasis: z.enum(WARRANTY_BASES).describe("BT T3 Electronics (D-771): a unit's warranty runs from the sale, or from its first activation when one is recorded."),
  updatedAt: InstantSchema.nullable(),
});

const ProductParams = z.object({ productId: IdSchema });

export const deviceProfileGetContract = defineRoute({
  id: "electronics.devices.get",
  method: "GET",
  path: "/api/v1/electronics/devices/:productId",
  auth: MEMBER,
  permission: "products.view",
  rateLimit: { action: "electronics:read", preset: "browse" },
  tags: ["electronics"],
  params: ProductParams,
  summary: "A product as a device: its kind and IMEIs per unit",
  response: DeviceProfileSchema,
});

export const deviceProfileSaveContract = defineRoute({
  id: "electronics.devices.save",
  method: "PUT",
  path: "/api/v1/electronics/devices/:productId",
  auth: MEMBER,
  permission: "products.edit",
  rateLimit: { action: "electronics:write", preset: "moderate" },
  tags: ["electronics"],
  params: ProductParams,
  body: z.object({
    subtype: z.enum(DEVICE_SUBTYPES),
    imeiSlots: z.union([z.literal(0), z.literal(1), z.literal(2)]),
    warrantyBasis: z.enum(WARRANTY_BASES).optional().describe("BT T3 Electronics (D-771): left out: kept (a new profile's: sale)."),
  }),
  summary: "Save a product's device profile whole",
  description: "With 1 or 2 IMEIs the product must track serial numbers (400 otherwise): receiving then checks each unit's IMEIs (15 digits, the Luhn check digit), a dual-SIM unit's both.",
  response: DeviceProfileSchema,
});

const TraceEventSchema = z.object({
  kind: z.string(),
  refType: z.string(),
  refId: IdSchema.nullable(),
  refNumber: z.string().nullable(),
  receiptDay: z.string().nullable().optional(),
  at: InstantSchema,
  fromLocation: z.string().nullable(),
  toLocation: z.string().nullable(),
  note: z.string().nullable(),
});

const ActivationSchema = z.object({
  activatedOn: Day,
  source: z.enum(ACTIVATION_SOURCES),
  note: z.string().nullable(),
  beforeSale: z.boolean().describe("Activated while in stock, or on a day before the sale's."),
  recordedAt: InstantSchema,
});

const GradeSchema = z.object({
  grade: z.enum(UNIT_GRADES),
  batteryHealth: z.number().int().nullable(),
  screen: z.enum(SCREEN_CONDITIONS).nullable(),
  body: z.enum(BODY_CONDITIONS).nullable(),
  boxIncluded: z.boolean(),
  chargerIncluded: z.boolean(),
  note: z.string().nullable(),
  gradedAt: InstantSchema,
});

const SerialUnitSchema = z.object({
  id: IdSchema,
  serial: z.string(),
  serial2: z.string().nullable(),
  productId: IdSchema,
  name: z.string(),
  status: z.enum(["in_stock", "in_transit", "sold", "returned_to_supplier", "written_off", "faulty"]),
  location: z.object({ id: IdSchema, name: z.string() }).nullable(),
  soldAt: InstantSchema.nullable(),
  warrantyUntil: Day.nullable(),
  inWarranty: z.boolean(),
  daysLeft: z.number().int().nullable(),
  sale: z
    .object({ id: IdSchema, number: z.string(), soldAt: InstantSchema, customer: z.object({ id: IdSchema.nullable(), name: z.string().nullable(), phone: z.string().nullable() }) })
    .nullable()
    .describe("The sale that holds it now; null when it is not sold, or sold at a branch the viewer cannot see."),
  activation: ActivationSchema.nullable().describe("BT T3 Electronics (D-771): its first activation; null: none recorded."),
  grade: GradeSchema.nullable().describe("BT T3 Electronics (D-771): its used grade; null: not graded."),
  events: z.array(TraceEventSchema),
});

export const serialTraceContract = defineRoute({
  id: "serials.trace",
  method: "GET",
  path: "/api/v1/serials/trace",
  auth: MEMBER,
  permission: [...SEE_UNITS],
  rateLimit: { action: "serials:read", preset: "browse" },
  tags: ["serials"],
  querystring: z.object({ q: z.string().trim().min(1).max(80).describe("A serial or either IMEI, as printed (spaces and hyphens fall away).") }),
  summary: "Trace a unit by its serial or IMEI",
  response: z.object({ units: z.array(SerialUnitSchema) }),
});

export const serialCustomerUnitsContract = defineRoute({
  id: "serials.customer",
  method: "GET",
  path: "/api/v1/serials/customers/:id",
  auth: MEMBER,
  permission: [...SEE_UNITS],
  rateLimit: { action: "serials:read", preset: "browse" },
  tags: ["serials"],
  params: z.object({ id: IdSchema }),
  summary: "The units a customer bought and holds",
  response: z.object({ units: z.array(SerialUnitSchema) }),
});

export const serialAvailableContract = defineRoute({
  id: "serials.available",
  method: "GET",
  path: "/api/v1/serials/available",
  auth: MEMBER,
  permission: ["pos.access", ...SEE_UNITS],
  rateLimit: { action: "serials:read", preset: "browse" },
  tags: ["serials"],
  querystring: z.object({ productId: IdSchema, variantId: IdSchema.optional(), locationId: IdSchema }),
  summary: "The units of an item in stock at a branch (the till's pick)",
  response: z.object({
    serials: z.array(
      z.object({
        serial: z.string(),
        serial2: z.string().nullable(),
        grade: z.enum(UNIT_GRADES).nullable().describe("BT T3 Electronics (D-771): the unit's grade; null: not graded."),
        batteryHealth: z.number().int().nullable(),
        activated: z.boolean().describe("Activated before this sale (an opened box)."),
        gradePrice: Money.nullable().describe("The grade's price of this item; the sale prices a line of units of one grade at it."),
        photos: z.array(IdSchema).describe("BT E (D-775): the unit's condition photos, uploaded file ids in order (`GET /api/v1/files/:id`)."),
      }),
    ),
  }),
});

const WarrantyCardSchema = z.object({
  id: IdSchema,
  number: z.string(),
  saleId: IdSchema,
  saleNumber: z.string(),
  saleLineId: IdSchema,
  productId: IdSchema,
  variantId: IdSchema.nullable(),
  itemName: z.string(),
  qty: Quantity,
  serial: z.string().nullable(),
  serial2: z.string().nullable(),
  customer: z.object({ id: IdSchema.nullable(), name: z.string().nullable() }),
  purchaseDay: Day,
  warrantyMonths: z.number().int(),
  warrantyFrom: Day.nullable().describe("BT T3 Electronics (D-771): the unit's activation day the warranty runs from; null: the purchase day."),
  expiresOn: Day,
  inWarranty: z.boolean(),
  daysLeft: z.number().int().nullable(),
  state: z.enum(["active", "returned", "void"]).describe("`returned`: the unit came back since; `void`: the sale was voided."),
  printCount: z.number().int(),
  lastPrintedAt: InstantSchema.nullable(),
  issuedAt: InstantSchema,
});

export const warrantyCardListContract = defineRoute({
  id: "warranty.cards.find",
  method: "GET",
  path: "/api/v1/warranty/cards",
  auth: MEMBER,
  permission: [...SEE_CARDS],
  rateLimit: { action: "warranty:read", preset: "browse" },
  tags: ["warranty"],
  querystring: z.object({
    saleId: IdSchema.optional(),
    serial: z.string().trim().min(1).max(80).optional(),
    number: z.string().trim().min(1).max(40).optional(),
  }),
  summary: "A sale's warranty cards, a serial's, or one by its number",
  response: z.object({ cards: z.array(WarrantyCardSchema) }),
});

export const warrantyCardIssueContract = defineRoute({
  id: "warranty.cards.issue",
  method: "POST",
  path: "/api/v1/warranty/cards",
  auth: MEMBER,
  permission: [...SEE_CARDS],
  rateLimit: { action: "warranty:write", preset: "moderate" },
  tags: ["warranty"],
  body: z.object({ saleId: IdSchema }),
  summary: "Issue a sale's warranty cards (once: a retry answers the same cards, `issued` 0)",
  description: "400 while Settings → POS `warrantyCards` is off, for a voided sale, and when nothing on the sale carries a warranty.",
  response: z.object({ cards: z.array(WarrantyCardSchema), issued: z.number().int().describe("Cards made by this call (0 on a retry).") }),
});

export const warrantyCardPrintContract = defineRoute({
  id: "warranty.cards.print",
  method: "POST",
  path: "/api/v1/warranty/cards/print",
  auth: MEMBER,
  permission: [...SEE_CARDS],
  rateLimit: { action: "warranty:write", preset: "moderate" },
  tags: ["warranty"],
  body: z.object({ saleId: IdSchema, serialId: IdSchema.optional(), cardIds: z.array(IdSchema).max(200).optional().describe("Absent: all of the sale's."), locale: z.string().trim().max(10).optional() }),
  summary: "Prepare a sale's warranty cards for printing and count each print",
  response: z.object({ cards: z.array(WarrantyCardSchema) }),
});

const UnitFactsSchema = z.object({ serialId: IdSchema, activation: ActivationSchema.nullable(), grade: GradeSchema.nullable() });
const UnitParams = z.object({ serialId: IdSchema });
const UNIT_WRITE_ACTIVATION = ["inventory.warranty", "inventory.adjust", "products.edit"] as const;
const UNIT_WRITE_GRADE = ["inventory.adjust", "products.edit"] as const;

export const unitFactsGetContract = defineRoute({
  id: "electronics.units.get",
  method: "GET",
  path: "/api/v1/electronics/units/:serialId",
  auth: MEMBER,
  permission: [...SEE_UNITS],
  rateLimit: { action: "electronics:read", preset: "browse" },
  tags: ["electronics"],
  params: UnitParams,
  summary: "A unit's activation and grade",
  response: UnitFactsSchema,
});

export const unitActivationSaveContract = defineRoute({
  id: "electronics.units.activation",
  method: "PUT",
  path: "/api/v1/electronics/units/:serialId/activation",
  auth: MEMBER,
  permission: [...UNIT_WRITE_ACTIVATION],
  rateLimit: { action: "electronics:write", preset: "moderate" },
  tags: ["electronics"],
  params: UnitParams,
  body: z.object({
    activatedOn: Day,
    source: z.enum(ACTIVATION_SOURCES),
    note: z.string().trim().max(300).nullable().optional(),
  }),
  summary: "Record (or correct) a unit's first activation",
  description:
    "Not later than the shop's today (400). Each save leaves an edited event on the unit's trace. A sold unit of a product whose warranty runs from activation has its last covered day, and its issued warranty cards, moved to the activation day plus the months (never before the purchase day).",
  response: UnitFactsSchema,
});

export const unitGradeSaveContract = defineRoute({
  id: "electronics.units.grade",
  method: "PUT",
  path: "/api/v1/electronics/units/:serialId/grade",
  auth: MEMBER,
  permission: [...UNIT_WRITE_GRADE],
  rateLimit: { action: "electronics:write", preset: "moderate" },
  tags: ["electronics"],
  params: UnitParams,
  body: z.object({
    grade: z.enum(UNIT_GRADES),
    batteryHealth: z.number().int().min(0).max(100).nullable().optional(),
    screen: z.enum(SCREEN_CONDITIONS).nullable().optional(),
    body: z.enum(BODY_CONDITIONS).nullable().optional(),
    boxIncluded: z.boolean().optional(),
    chargerIncluded: z.boolean().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  }),
  summary: "Grade (or regrade) a used unit that is not sold",
  description: "400 for a sold unit (it keeps the grade it was sold at). Each save leaves an edited event on the unit's trace.",
  response: UnitFactsSchema,
});

const GradePriceRowSchema = z.object({ variantId: IdSchema.nullable(), grade: z.enum(UNIT_GRADES), price: Money });
const GradePriceRowIn = z.object({ variantId: IdSchema.nullable(), grade: z.enum(UNIT_GRADES), price: decimalIn("money", { min: 0 }) });
const GradePricesSchema = z.object({
  productId: IdSchema,
  productName: z.string(),
  price: Money.describe("The product's own price."),
  variants: z.array(z.object({ id: IdSchema, name: z.string() })),
  prices: z.array(GradePriceRowSchema),
});

export const gradePricesGetContract = defineRoute({
  id: "electronics.gradePrices.get",
  method: "GET",
  path: "/api/v1/electronics/devices/:productId/grade-prices",
  auth: MEMBER,
  permission: "products.view",
  rateLimit: { action: "electronics:read", preset: "browse" },
  tags: ["electronics"],
  params: ProductParams,
  summary: "A product's price for a unit of each grade",
  response: GradePricesSchema,
});

export const gradePricesSaveContract = defineRoute({
  id: "electronics.gradePrices.save",
  method: "PUT",
  path: "/api/v1/electronics/devices/:productId/grade-prices",
  auth: MEMBER,
  permission: "products.edit",
  rateLimit: { action: "electronics:write", preset: "moderate" },
  tags: ["electronics"],
  params: ProductParams,
  body: z.object({ prices: z.array(GradePriceRowIn).max(300) }),
  summary: "Save a product's grade prices whole",
  description: "One price per grade (per variant; a variant's over the product's). The product must track serial numbers (400). A sale line whose units are all of one grade sells at that grade's price; units of two grades go on two lines.",
  response: GradePricesSchema,
});

const UnitPhotosSchema = z.object({
  serialId: IdSchema,
  photos: z.array(z.object({ id: IdSchema, fileId: IdSchema, caption: z.string().nullable(), addedAt: InstantSchema })),
});
const UnitPhotoParams = z.object({ serialId: IdSchema, photoId: IdSchema });

export const unitPhotosListContract = defineRoute({
  id: "electronics.units.photos.find",
  method: "GET",
  path: "/api/v1/electronics/units/:serialId/photos",
  auth: MEMBER,
  permission: ["pos.access", ...SEE_UNITS],
  rateLimit: { action: "electronics:read", preset: "browse" },
  tags: ["electronics"],
  params: UnitParams,
  summary: "A unit's condition photos (BT E, D-775)",
  response: UnitPhotosSchema,
});

export const unitPhotoAddContract = defineRoute({
  id: "electronics.units.photos.add",
  method: "POST",
  path: "/api/v1/electronics/units/:serialId/photos",
  auth: MEMBER,
  permission: [...UNIT_WRITE_GRADE],
  rateLimit: { action: "electronics:write", preset: "moderate" },
  tags: ["electronics"],
  params: UnitParams,
  body: z.object({ fileId: IdSchema, caption: z.string().trim().max(120).nullable().optional() }),
  summary: "Add an uploaded image to a unit's condition photos",
  description: "At most eight live per unit (400). The file must be an uploaded image (400). The same file twice answers the photos as they are. Each add leaves an edited event on the unit's trace.",
  response: UnitPhotosSchema,
});

export const unitPhotoVoidContract = defineRoute({
  id: "electronics.units.photos.void",
  method: "POST",
  path: "/api/v1/electronics/units/:serialId/photos/:photoId/void",
  auth: MEMBER,
  permission: [...UNIT_WRITE_GRADE],
  rateLimit: { action: "electronics:write", preset: "moderate" },
  tags: ["electronics"],
  params: UnitPhotoParams,
  summary: "Take a photo off a unit (voided, kept; a retry answers the photos as they are)",
  response: UnitPhotosSchema,
});

/** BT T1 Electronics' contracts (and BT T3's units and grade prices, BT E's unit photos). */
export const ELECTRONICS_CONTRACTS = [
  deviceProfileGetContract,
  deviceProfileSaveContract,
  serialTraceContract,
  serialCustomerUnitsContract,
  serialAvailableContract,
  warrantyCardListContract,
  warrantyCardIssueContract,
  warrantyCardPrintContract,
  unitFactsGetContract,
  unitActivationSaveContract,
  unitGradeSaveContract,
  gradePricesGetContract,
  gradePricesSaveContract,
  unitPhotosListContract,
  unitPhotoAddContract,
  unitPhotoVoidContract,
] as const;
