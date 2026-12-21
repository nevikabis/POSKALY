import * as z from "zod";
import { component } from "./components";
import { defineRoute } from "./route";
import { decimalIn, IdSchema, InstantSchema, Quantity } from "./common";

/**
 * BT T1 Pharmacy (D-757; docs/business-types/01-pharmacy.md): the medicine master, the `pharmacy` API module.
 *
 * - The generic index: each active ingredient once ("Paracetamol"), renamed or archived, never deleted.
 * - A product's medicine (the product page's Medicine card): its dosage form and its ingredients in order, each a generic
 *   and its strength; a combination medicine has several. Read and saved whole.
 *
 * Plan feature `pharmacy.medicines` (CONTRACT_FEATURES `pharmacy.`), type-only: a pharmacy's shop and no other (403
 * MODULE_DISABLED elsewhere). A core route (no module). `products.view` reads, `products.edit` writes. The product list's
 * and the till's searches find a medicine by its generic; the tills carry its line (`PosProduct.medicine`).
 */

// Copied from @posify/db's vocab (contracts depend on nothing); core's test holds the two lists equal.
export const DOSAGE_FORMS = [
  "tablet",
  "capsule",
  "syrup",
  "suspension",
  "solution",
  "drops",
  "injection",
  "infusion",
  "inhaler",
  "nasal_spray",
  "cream",
  "ointment",
  "gel",
  "lotion",
  "powder",
  "sachet",
  "suppository",
  "patch",
  "other",
] as const;
export const STRENGTH_UNITS = ["mg", "g", "mcg", "ml", "mg/ml", "mg/5ml", "iu", "%", "mmol"] as const;
export const MEDICINE_GENERIC_STATUSES = ["active", "archived"] as const;
export const STORAGE_CONDITIONS = ["room", "refrigerated", "frozen"] as const;
const COLD_STORAGE = ["refrigerated", "frozen"] as const;

const MEMBER = ["member"] as const;
const READ = { auth: MEMBER, permission: "products.view", rateLimit: { action: "pharmacy:read", preset: "browse" }, tags: ["pharmacy"] } as const;
const WRITE = { auth: MEMBER, permission: "products.edit", rateLimit: { action: "pharmacy:write", preset: "moderate" }, tags: ["pharmacy"] } as const;

const IdParams = z.object({ id: IdSchema });
const GenericName = z.string().trim().min(1).max(120);

export const MedicineGenericSchema = component(
  "MedicineGeneric",
  z.object({
    id: IdSchema,
    name: z.string(),
    status: z.enum(MEDICINE_GENERIC_STATUSES).describe("An archived generic stays on the medicines that name it and is offered for no new one."),
    productCount: z.number().int().describe("The products whose medicine names it."),
    updatedAt: InstantSchema,
  }),
  "A generic of the shop's index (BT T1 Pharmacy, D-757).",
);

export const MedicineProfileSchema = component(
  "MedicineProfile",
  z.object({
    productId: IdSchema,
    productName: z.string(),
    dosageForm: z.enum(DOSAGE_FORMS).nullable().describe("Null: not said."),
    ingredients: z.array(
      z.object({
        genericId: IdSchema,
        name: z.string(),
        genericStatus: z.enum(MEDICINE_GENERIC_STATUSES),
        strength: Quantity.nullable().describe("The amount, with its unit; null with it when no strength is given."),
        strengthUnit: z.enum(STRENGTH_UNITS).nullable(),
      }),
    ),
    label: z.string().describe('The ingredients as one line: "Paracetamol 500 mg + Caffeine 65 mg"; empty for none.'),
    prescriptionRequired: z.boolean().describe("BT T2 (D-758): sold against a prescription (Rx)."),
    controlled: z.boolean().describe("BT T2 (D-758): a controlled drug."),
    highRisk: z.boolean().describe("BT T2 (D-758): a high-alert medicine, checked twice."),
    lookAlikes: z
      .array(z.object({ productId: IdSchema, name: z.string(), sku: z.string().nullable(), label: z.string().describe("Its own medicine line; empty for none.") }))
      .describe("BT T2 (D-758): the products it looks or sounds like (LASA), by name; a pair reads from either side."),
    storage: z.enum(STORAGE_CONDITIONS).nullable().describe("BT T3 (D-759): where it is kept: room, refrigerated (2–8 °C) or frozen; null: not said."),
    updatedAt: InstantSchema.nullable().describe("Null: never saved."),
  }),
  "What a product is as a medicine (BT T1 Pharmacy, D-757; its marks and look-alikes, BT T2, D-758).",
);

const BranchStock = z.object({ locationId: IdSchema, name: z.string(), stock: Quantity });

export const MedicineAlternativesSchema = component(
  "MedicineAlternatives",
  z.object({
    productId: IdSchema,
    productName: z.string(),
    label: z.string().describe("The asked product's medicine line; empty: it has no ingredients, so no alternatives."),
    alternatives: z.array(
      z.object({
        productId: IdSchema,
        name: z.string(),
        sku: z.string().nullable(),
        price: Quantity.describe("The product's own selling price (a branch's or a customer's price may differ at the till)."),
        dosageForm: z.enum(DOSAGE_FORMS).nullable(),
        label: z.string(),
        sameStrength: z.boolean().describe("Every generic at the asked product's strength and unit."),
        sameForm: z.boolean().describe("The asked product's dosage form."),
        prescriptionRequired: z.boolean(),
        controlled: z.boolean(),
        highRisk: z.boolean(),
        stockHere: Quantity.nullable().describe("Available at `locationId`; null when none was asked."),
        branches: z.array(BranchStock).describe("The active stock-holding branches that have some, most first."),
      }),
    ),
  }),
  "The other brands of a medicine, with every branch's stock (BT T2 Pharmacy, D-758).",
);

export const pharmacyGenericsListContract = defineRoute({
  id: "pharmacy.generics.list",
  method: "GET",
  path: "/api/v1/pharmacy/generics",
  ...READ,
  querystring: z.object({
    search: z.string().trim().max(120).optional().describe("Part of the name, any case."),
    status: z.enum(["active", "archived", "all"]).optional().describe("Default active."),
    limit: z.coerce.number().int().min(1).max(500).optional().describe("Default 200."),
  }),
  summary: "The generic index",
  description: "By name, with how many products each one's medicines name.",
  response: z.object({ items: z.array(MedicineGenericSchema) }),
});

export const pharmacyGenericsCreateContract = defineRoute({
  id: "pharmacy.generics.create",
  method: "POST",
  path: "/api/v1/pharmacy/generics",
  ...WRITE,
  body: z.object({ name: GenericName }),
  summary: "Add a generic",
  description: "Refused (409) when the index has one of the name already, in any case and spacing.",
  status: 201,
  response: MedicineGenericSchema,
});

export const pharmacyGenericsUpdateContract = defineRoute({
  id: "pharmacy.generics.update",
  method: "PATCH",
  path: "/api/v1/pharmacy/generics/:id",
  ...WRITE,
  params: IdParams,
  body: z.object({ name: GenericName.optional(), status: z.enum(MEDICINE_GENERIC_STATUSES).optional() }),
  summary: "Rename, archive or restore a generic",
  description: "A new name another generic has is refused (409). Every medicine that names it reads the new name.",
  response: MedicineGenericSchema,
});

export const pharmacyMedicineGetContract = defineRoute({
  id: "pharmacy.medicines.get",
  method: "GET",
  path: "/api/v1/pharmacy/medicines/:id",
  ...READ,
  params: IdParams.describe("The product's id."),
  summary: "A product's medicine",
  description: "Its dosage form and ingredients; none of either for a product never saved as one.",
  response: MedicineProfileSchema,
});

export const pharmacyMedicineSetContract = defineRoute({
  id: "pharmacy.medicines.set",
  method: "PUT",
  path: "/api/v1/pharmacy/medicines/:id",
  ...WRITE,
  params: IdParams.describe("The product's id."),
  body: z.object({
    dosageForm: z.enum(DOSAGE_FORMS).nullable().optional(),
    ingredients: z
      .array(
        z.object({
          genericId: IdSchema.nullable().optional().describe("A generic of the index."),
          genericName: GenericName.nullable().optional().describe("Instead of the id: a name, added to the index when it has none."),
          strength: decimalIn("quantity", { gt: 0, max: 1_000_000_000 }).nullable().optional(),
          strengthUnit: z.enum(STRENGTH_UNITS).nullable().optional(),
        }),
      )
      .max(8)
      .describe("In order; an empty list and no form clear the medicine."),
    prescriptionRequired: z.boolean().optional().describe("BT T2 (D-758): absent keeps it."),
    controlled: z.boolean().optional().describe("BT T2 (D-758): absent keeps it."),
    highRisk: z.boolean().optional().describe("BT T2 (D-758): absent keeps it."),
    storage: z.enum(STORAGE_CONDITIONS).nullable().optional().describe("BT T3 (D-759): absent keeps it; null clears it."),
    lookAlikeIds: z.array(IdSchema).max(10).optional().describe("BT T2 (D-758): the look-alike products, replaced whole (every pair this product is in); absent keeps them."),
  }),
  summary: "Replace a product's medicine",
  description:
    "Only a stock item is a medicine. Refused: a generic twice, an archived generic the medicine did not have, a strength without its unit or a unit without its strength; a look-alike that is the product itself, twice, unknown or not a stock item. The tills hear of the change (each look-alike gained or lost too); the product's own edit version does not move.",
  response: MedicineProfileSchema,
});

export const pharmacyMedicineAlternativesContract = defineRoute({
  id: "pharmacy.medicines.alternatives",
  method: "GET",
  path: "/api/v1/pharmacy/medicines/:id/alternatives",
  ...READ,
  params: IdParams.describe("The product's id."),
  querystring: z.object({ locationId: IdSchema.optional().describe("The branch whose stock is `stockHere` (the till's).") }),
  summary: "A medicine's alternative brands",
  description:
    "Active stock products with exactly its generics (a combination's hold the same combination): the same strength and form first, then those in stock at `locationId`, then by name; at most 50. Each with its marks and every branch's stock.",
  response: MedicineAlternativesSchema,
});

const RECEIVE = {
  auth: MEMBER,
  permission: ["products.view", "purchasing.receive"],
  rateLimit: { action: "pharmacy:read", preset: "browse" },
  tags: ["pharmacy"],
} as const;

export const MedicineMarksSchema = component(
  "MedicineMarks",
  z.object({
    medicines: z.array(
      z.object({
        productId: IdSchema,
        dosageForm: z.enum(DOSAGE_FORMS).nullable(),
        label: z.string(),
        generics: z.array(z.string()),
        prescriptionRequired: z.literal(true).optional(),
        controlled: z.literal(true).optional(),
        highRisk: z.literal(true).optional(),
        lookAlikes: z.array(z.string()).optional(),
        storage: z.enum(COLD_STORAGE).optional().describe("Kept cold; absent: a shelf item."),
      }),
    ),
  }),
  "The medicine line and marks of some products, as the till carries them (BT T3 Pharmacy, D-759): what receiving shows beside a line.",
);

export const pharmacyMedicineMarksContract = defineRoute({
  id: "pharmacy.medicines.marks",
  method: "GET",
  path: "/api/v1/pharmacy/medicine-marks",
  ...RECEIVE,
  querystring: z.object({ ids: z.string().min(1).max(5200).describe("Comma-separated product ids (at most 200).") }),
  summary: "Medicine marks of some products",
  description: "For each product that is a medicine: its line, marks, look-alikes and cold storage; the others are left out. Receiving (`products.view` or `purchasing.receive`) shows them beside its lines.",
  response: MedicineMarksSchema,
});

export const FridgeListSchema = component(
  "FridgeList",
  z.object({
    location: z.object({ id: IdSchema, name: z.string() }),
    today: z.string().describe("The business's day (YYYY-MM-DD) the list is for."),
    products: z.array(
      z.object({
        productId: IdSchema,
        name: z.string(),
        sku: z.string().nullable(),
        label: z.string(),
        dosageForm: z.enum(DOSAGE_FORMS).nullable(),
        storage: z.enum(COLD_STORAGE),
        prescriptionRequired: z.boolean(),
        controlled: z.boolean(),
        highRisk: z.boolean(),
        onHand: Quantity.describe("At the branch, all its variants."),
        batches: z.array(
          z.object({
            number: z.string().describe("Blank for a batch known only by its expiry."),
            expiry: z.string().nullable(),
            onHand: Quantity,
            expired: z.boolean(),
          }),
        ),
        withoutBatch: Quantity.describe("Units on hand no batch holds."),
      }),
    ),
  }),
  "What must be kept cold at a branch (BT T3 Pharmacy, D-759).",
);

export const pharmacyFridgeListContract = defineRoute({
  id: "pharmacy.fridge.read",
  method: "GET",
  path: "/api/v1/pharmacy/fridge-list",
  auth: MEMBER,
  permission: ["products.view", "inventory.view"],
  rateLimit: { action: "pharmacy:read", preset: "browse" },
  tags: ["pharmacy"],
  querystring: z.object({ locationId: IdSchema.describe("An active branch that holds stock.") }),
  summary: "A branch's fridge list",
  description:
    "Every active stock product kept refrigerated or frozen, the fridge's first, then by name: its units on hand at the branch and each batch there with some, soonest expiry first, expired ones said. A product with none on hand stays on the list. 404 for an unknown, closed or stockless branch.",
  response: FridgeListSchema,
});

export const PHARMACY_CONTRACTS = [
  pharmacyGenericsListContract,
  pharmacyGenericsCreateContract,
  pharmacyGenericsUpdateContract,
  pharmacyMedicineGetContract,
  pharmacyMedicineSetContract,
  pharmacyMedicineAlternativesContract,
  pharmacyMedicineMarksContract,
  pharmacyFridgeListContract,
] as const;
