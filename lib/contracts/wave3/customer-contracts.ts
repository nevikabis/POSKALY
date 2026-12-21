import * as z from "zod";
import { component } from "./components";
import { defineRoute } from "@/lib/contracts/wave2/route";
import { decimalIn, IdSchema, InstantSchema, listPage, listQuery, Money, Quantity, Rate } from "./common";

/**
 * CG-43 (D-496): customer contract prices (packages/core/src/customers/contracts/*), the client's PDF §6 (wholesale).
 *
 * A contract is a named agreement: lines that each price a product, a variant or a pack of the item at a price or a
 * percent off the list price, from an optional minimum quantity, between two business days; and the customers it
 * prices. Draft → active → expired (and active again), or archived (final, never deleted). While active, a line in force
 * on a sale's business day wins over the customer group's, the branch's and the pack's own price, in the till (online
 * and offline), the back office, the quote, quotations and restaurant tabs (till-core `contractPriceOf`). Read with
 * `customers.view`; every write with `customers.contracts`, pinned to the `version` read (412) and audited.
 */

const MEMBER = ["member"] as const;
const READ = { auth: MEMBER, permission: "customers.view", rateLimit: { action: "customer-contracts:read", preset: "browse" }, tags: ["customers"] } as const;
const WRITE = { auth: MEMBER, permission: "customers.contracts", rateLimit: { action: "customer-contracts:write", preset: "moderate" }, tags: ["customers"] } as const;
const IdParams = z.object({ id: IdSchema });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const Status = z.enum(["draft", "active", "expired", "archived"]);
const Version = z.number().int().min(1).nullable().optional().describe("The `version` read: a write since answers 412.");

export const CustomerContractLineSchema = component(
  "CustomerContractLine",
  z.object({
    id: IdSchema,
    productId: IdSchema,
    productName: z.string(),
    variantId: IdSchema.nullable().describe("Null: the product, every variant without a line of its own."),
    variantName: z.string().nullable(),
    packUnitId: IdSchema.nullable().describe("A pack of the item: its line prices one pack, as is; null: the item's own unit."),
    pack: z.object({ name: z.string(), symbol: z.string(), factor: Quantity }).nullable().describe("The pack as it stands; null without a pack or when it is gone."),
    price: Money.nullable().describe("The agreed price (one pack's for a pack's line); null: `percentOff` prices it."),
    percentOff: Rate.nullable().describe("Percent off the list price at the branch, before any group price; null: `price` prices it."),
    minQty: Quantity.nullable().describe("The least quantity of the sale line it prices (packs for a pack's line); null: any."),
    validFrom: Day,
    validTo: Day.nullable().describe("The last business day it prices; null: no end."),
  }),
  "One line of a customer contract (CG-43, D-496).",
);

export const CustomerContractSchema = component(
  "CustomerContract",
  z.object({
    id: IdSchema,
    name: z.string(),
    notes: z.string().nullable(),
    status: Status,
    version: z.number().int(),
    activatedAt: InstantSchema.nullable(),
    expiredAt: InstantSchema.nullable(),
    archivedAt: InstantSchema.nullable(),
    createdAt: InstantSchema,
    updatedAt: InstantSchema,
    lines: z.array(CustomerContractLineSchema),
    customers: z.array(z.object({ customerId: IdSchema, name: z.string(), phone: z.string().nullable(), isActive: z.boolean(), assignedAt: InstantSchema })),
  }),
  "A customer contract with its lines and the customers it prices (CG-43, D-496).",
);

const ContractLineInput = z.object({
  id: IdSchema.nullable().optional().describe("A line the contract has, kept under its id; none: a new one."),
  productId: IdSchema,
  variantId: IdSchema.nullable().optional(),
  packUnitId: IdSchema.nullable().optional(),
  price: decimalIn("money", { min: 0 }).nullable().optional(),
  percentOff: decimalIn("rate", { gt: 0, max: 100 }).nullable().optional(),
  minQty: decimalIn("quantity", { gt: 0 }).nullable().optional(),
  validFrom: Day,
  validTo: Day.nullable().optional(),
});

const ContractBody = z.object({
  name: z.string().trim().min(1).max(120),
  notes: z.string().trim().max(1000).nullable().optional(),
  lines: z.array(ContractLineInput).max(500).describe("Every line the contract keeps (at most 500)."),
});

const REFUSALS =
  "Refused: a product that is a gift card or a combo, a variant or a pack that is not the item's (a pack must be sold in; a variant's pack names its variant), a line with both or neither of a price and a percent off, a last day before the first, the same item, minimum and first day twice (400). 409 `CONFLICT` with `details.contractRefusal`: `not_editable` (an expired or archived contract's lines), `status` (a move its status does not allow), `customer_line_limit` (a customer's active contracts would hold more than 1,000 lines between them: the till carries them).";

export const customerContractListContract = defineRoute({
  id: "customerContracts.list",
  method: "GET",
  path: "/api/v1/customer-contracts",
  ...READ,
  querystring: listQuery({
    status: z.enum(["draft", "active", "expired", "archived", "all", "live"]).default("live").describe("`live`: all but the archived."),
    search: z.string().trim().max(200).optional(),
    customerId: IdSchema.optional().describe("Only the contracts this customer is on."),
  }),
  summary: "The business's customer contracts, the latest changed first",
  description: "Each with its lines and customers counted and the first and last day its lines price.",
  response: listPage(
    z.object({
      id: IdSchema,
      name: z.string(),
      status: Status,
      lines: z.number().int(),
      customers: z.number().int(),
      validFrom: Day.nullable(),
      validTo: Day.nullable().describe("Null: a line has no end, or it has no lines."),
      updatedAt: InstantSchema,
    }),
  ),
});

export const customerContractGetContract = defineRoute({
  id: "customerContracts.get",
  method: "GET",
  path: "/api/v1/customer-contracts/:id",
  ...READ,
  params: IdParams,
  summary: "A customer contract",
  description: "Its lines (each item, pack, price, minimum and dates) and the customers it prices.",
  response: CustomerContractSchema,
});

export const customerContractCreateContract = defineRoute({
  id: "customerContracts.create",
  method: "POST",
  path: "/api/v1/customer-contracts",
  ...WRITE,
  status: 201,
  body: ContractBody,
  summary: "Write a new contract (a draft)",
  description: `It prices nothing until it is made active. ${REFUSALS}`,
  response: CustomerContractSchema,
});

export const customerContractUpdateContract = defineRoute({
  id: "customerContracts.update",
  method: "PUT",
  path: "/api/v1/customer-contracts/:id",
  ...WRITE,
  params: IdParams,
  body: ContractBody.extend({ version: Version }),
  summary: "Save a contract's name, notes and lines whole (a draft or an active one)",
  description: `An active contract's new prices apply to sales from now on; one keeps at least one line. ${REFUSALS}`,
  response: CustomerContractSchema,
});

export const customerContractStatusContract = defineRoute({
  id: "customerContracts.status",
  method: "POST",
  path: "/api/v1/customer-contracts/:id/status",
  ...WRITE,
  params: IdParams,
  body: z.object({ status: z.enum(["active", "expired", "archived"]), version: Version }),
  summary: "Make a contract active, expire it or archive it",
  description: `Active from a draft or an expired contract (it needs a line); expired from active; archived from any other (final). ${REFUSALS}`,
  response: CustomerContractSchema,
});

export const customerContractAssignContract = defineRoute({
  id: "customerContracts.assign",
  method: "POST",
  path: "/api/v1/customer-contracts/:id/customers",
  ...WRITE,
  params: IdParams,
  body: z.object({ customerIds: z.array(IdSchema).min(1).max(200), version: Version }),
  summary: "Put customers on a contract",
  description: `Many customers may share one contract (a chain's branches as customers). An archived customer or contract is refused; one already on it stays as is. ${REFUSALS}`,
  response: CustomerContractSchema,
});

export const customerContractUnassignContract = defineRoute({
  id: "customerContracts.unassign",
  method: "POST",
  path: "/api/v1/customer-contracts/:id/customers/:customerId/remove",
  ...WRITE,
  params: z.object({ id: IdSchema, customerId: IdSchema }),
  body: z.object({ version: Version }),
  summary: "Take a customer off a contract",
  description: "Their assignment is stamped as ended, not deleted; their sales from now on are priced without it.",
  response: CustomerContractSchema,
});

export const customerContractItemsContract = defineRoute({
  id: "customerContracts.items",
  method: "GET",
  path: "/api/v1/customer-contracts/items",
  ...WRITE,
  // CG3 (W3-T6 #5): the membership plan editor's item search reads it too.
  permission: "customers.contracts",
  rateLimit: { action: "customer-contracts:read", preset: "browse" },
  querystring: z.object({ q: z.string().trim().max(100).optional() }),
  summary: "Items a contract's line may name",
  description: "Active products (not gift cards or combos) by name or SKU, 20 at most, each with its variants and the packs it is sold in.",
  response: z.object({
    products: z.array(
      z.object({
        id: IdSchema,
        name: z.string(),
        sku: z.string().nullable(),
        kind: z.string(),
        price: Money,
        variants: z.array(z.object({ id: IdSchema, name: z.string(), price: Money })),
        packs: z.array(z.object({ id: IdSchema, variantId: IdSchema.nullable(), name: z.string(), symbol: z.string(), factor: Quantity, price: Money.nullable() })),
      }),
    ),
  }),
});

export const customerContractsOfCustomerContract = defineRoute({
  id: "customerContracts.ofCustomer",
  method: "GET",
  path: "/api/v1/customers/:id/contracts",
  ...READ,
  params: IdParams,
  summary: "The contracts a customer is on",
  description: "Not archived ones, the active first, each with how many of its lines price the customer's sales today.",
  response: z.object({
    contracts: z.array(
      z.object({
        id: IdSchema,
        name: z.string(),
        status: Status,
        lines: z.number().int(),
        linesInForce: z.number().int().describe("Lines pricing their sales today (an active contract's lines in their dates)."),
        validFrom: Day.nullable(),
        validTo: Day.nullable(),
      }),
    ),
  }),
});

export const CUSTOMER_CONTRACTS_CONTRACTS = [
  customerContractListContract,
  customerContractItemsContract,
  customerContractGetContract,
  customerContractCreateContract,
  customerContractUpdateContract,
  customerContractStatusContract,
  customerContractAssignContract,
  customerContractUnassignContract,
  customerContractsOfCustomerContract,
] as const;
