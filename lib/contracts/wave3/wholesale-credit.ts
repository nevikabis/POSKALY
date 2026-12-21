import * as z from "zod";
import { defineRoute } from "@/lib/contracts/wave2/route";
import { decimalIn, IdSchema, InstantSchema, Money } from "./common";

/**
 * BT W2 Wholesale (D-764; docs/business-types/04-wholesale.md "Credit hold", "Blacklist", "Credit note / Debit note"). One
 * API module (`wholesale-credit`):
 *
 * - `wholesaleCredit.policy.*`: Settings → POS "Credit hold" (on/off, the days overdue that hold credit) and "Credit and
 *   debit notes", saved by who holds `settings.pos`.
 * - `wholesaleCredit.customer`: a customer's credit standing as the till and the order form show it before pay or confirm
 *   (held, why, days overdue, cash only).
 * - `wholesaleCredit.blocks.*`: the credit blacklist: listed, a customer blacklisted or lifted (`customers.manage_credit`).
 * - `wholesaleCredit.overrides`: every credit document let through a hold, with its reason.
 * - `wholesaleCredit.customerNotes.*`, `wholesaleCredit.supplierNotes.*`: credit and debit notes against a sale or a
 *   supplier bill; money only (no stock), numbered in their transaction, voided never deleted. 400 while the notes are off.
 *
 * The hold itself is applied by the till's sale (`pos.sales.create` `creditOverride`), a sales order's confirm
 * (`salesOrders.confirm` `creditOverride`) and the B2B portal (a held order stays a draft): 409 CONFLICT with
 * `details.creditHold` ({ kind, daysOverdue, problem }).
 */

const MEMBER = ["member"] as const;
const read = (action: string) => ({ action: `wholesaleCredit:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `wholesaleCredit:${action}:write`, preset: "moderate" as const });
const TAGS = ["wholesale-credit"] as const;

const Reason = z.string().min(3).max(500);
export const WHOLESALE_NOTE_REASON_VALUES = ["wrong_price", "short_supply", "allowance", "price_difference", "damaged", "other"] as const;
const HoldKind = z.enum(["overdue", "blacklist"]);

const PolicySchema = z.object({ creditHold: z.boolean(), creditHoldDays: z.number().int(), creditNotes: z.boolean() });

export const wholesaleCreditPolicyContract = defineRoute({
  id: "wholesaleCredit.policy.read",
  method: "GET",
  path: "/api/v1/wholesale-credit/policy",
  auth: MEMBER,
  permission: ["customers.view", "settings.pos"],
  rateLimit: read("policy"),
  tags: TAGS,
  summary: "The credit hold's switch and days, and the notes' switch",
  response: PolicySchema,
});

export const wholesaleCreditPolicySaveContract = defineRoute({
  id: "wholesaleCredit.policy.save",
  method: "PUT",
  path: "/api/v1/wholesale-credit/policy",
  auth: MEMBER,
  permission: "settings.pos",
  rateLimit: write("policy"),
  tags: TAGS,
  body: z.object({ creditHold: z.boolean().optional(), creditHoldDays: z.number().int().min(1).max(3650).optional(), creditNotes: z.boolean().optional() }),
  summary: "Turn the credit hold and the notes on or off, and set the days overdue that hold credit",
  description: "Saved in Settings → POS (`creditHold`, `creditHoldDays`, `creditNotes`). Audited.",
  response: PolicySchema,
});

export const TillCreditSchema = z.object({
  customerId: IdSchema,
  held: z.boolean(),
  kind: HoldKind.nullable(),
  daysOverdue: z.number().int(),
  oldestDueDay: z.string().nullable(),
  holdDays: z.number().int(),
  message: z.string().nullable(),
  cashOnly: z.boolean().describe("Blacklisted for credit: cash still sells; the till warns."),
});

export const wholesaleCreditCustomerContract = defineRoute({
  id: "wholesaleCredit.customer",
  method: "GET",
  path: "/api/v1/wholesale-credit/customers/:customerId",
  auth: MEMBER,
  permission: ["pos.access", "customers.view"],
  rateLimit: read("customer"),
  tags: TAGS,
  params: z.object({ customerId: IdSchema }),
  summary: "A customer's credit standing: held or not, why, the days overdue (the till's warning before pay)",
  response: TillCreditSchema,
});

const BlockSchema = z.object({
  id: IdSchema,
  customerId: IdSchema,
  customerName: z.string(),
  status: z.enum(["active", "lifted"]),
  reason: z.string(),
  blockedAt: InstantSchema,
  liftedAt: InstantSchema.nullable(),
  liftReason: z.string().nullable(),
});

export const wholesaleCreditBlocksContract = defineRoute({
  id: "wholesaleCredit.blocks.list",
  method: "GET",
  path: "/api/v1/wholesale-credit/blocks",
  auth: MEMBER,
  permission: "customers.view",
  rateLimit: read("blocks"),
  tags: TAGS,
  querystring: z.object({ includeLifted: z.enum(["true", "false"]).optional() }),
  summary: "The credit blacklist (active first)",
  response: z.object({ items: z.array(BlockSchema) }),
});

export const wholesaleCreditBlockContract = defineRoute({
  id: "wholesaleCredit.blocks.block",
  method: "POST",
  path: "/api/v1/wholesale-credit/customers/:customerId/block",
  auth: MEMBER,
  permission: "customers.manage_credit",
  rateLimit: write("blocks"),
  tags: TAGS,
  params: z.object({ customerId: IdSchema }),
  body: z.object({ reason: Reason }),
  summary: "Blacklist a customer for credit (cash still sells)",
  description: "409 when they are blacklisted already. Audited.",
  response: BlockSchema,
});

export const wholesaleCreditLiftContract = defineRoute({
  id: "wholesaleCredit.blocks.lift",
  method: "POST",
  path: "/api/v1/wholesale-credit/customers/:customerId/lift",
  auth: MEMBER,
  permission: "customers.manage_credit",
  rateLimit: write("blocks"),
  tags: TAGS,
  params: z.object({ customerId: IdSchema }),
  body: z.object({ reason: Reason }),
  summary: "Take a customer off the credit blacklist (kept as history)",
  description: "409 when they are not blacklisted. Audited.",
  response: BlockSchema,
});

export const wholesaleCreditOverridesContract = defineRoute({
  id: "wholesaleCredit.overrides",
  method: "GET",
  path: "/api/v1/wholesale-credit/overrides",
  auth: MEMBER,
  permission: "customers.view",
  rateLimit: read("overrides"),
  tags: TAGS,
  querystring: z.object({ customerId: IdSchema.optional() }),
  summary: "Credit documents let through a hold, newest first, with the reason",
  response: z.object({
    items: z.array(
      z.object({
        id: IdSchema,
        customerId: IdSchema,
        holdKind: HoldKind,
        document: z.enum(["sale", "sales_order", "b2b_order"]),
        documentRef: z.string().nullable(),
        daysOverdue: z.number().int().nullable(),
        amount: Money,
        reason: z.string(),
        overriddenAt: InstantSchema,
      }),
    ),
  }),
});

export const WholesaleNoteSchema = z.object({
  id: IdSchema,
  number: z.string(),
  party: z.enum(["customer", "supplier"]),
  kind: z.enum(["credit", "debit"]),
  partyId: IdSchema,
  partyName: z.string(),
  invoiceId: IdSchema,
  invoiceNumber: z.string(),
  reason: z.enum(WHOLESALE_NOTE_REASON_VALUES),
  note: z.string().nullable(),
  amount: Money,
  currency: z.string(),
  day: z.string(),
  issuedAt: InstantSchema,
  status: z.enum(["issued", "void"]),
  voidedAt: InstantSchema.nullable(),
  voidReason: z.string().nullable(),
});

const NoteBody = z.object({
  kind: z.enum(["credit", "debit"]),
  invoiceId: IdSchema,
  amount: decimalIn("money", { gt: 0 }),
  reason: z.enum(WHOLESALE_NOTE_REASON_VALUES),
  note: z.string().max(500).nullable().optional(),
  requestKey: z.string().min(8).max(200).nullable().optional().describe("A retry with the same key answers the first note and moves nothing again."),
});

const NotesQuery = z.object({ partyId: IdSchema.optional(), invoiceId: IdSchema.optional() });

function notesRoutes(party: "customer" | "supplier", rights: { view: string; write: string }) {
  const segment = party === "customer" ? "customer-notes" : "supplier-notes";
  const key = party === "customer" ? "customerNotes" : "supplierNotes";
  const who = party === "customer" ? "a customer (against a sale)" : "a supplier (against a supplier bill)";
  return {
    list: defineRoute({
      id: `wholesaleCredit.${key}.list`,
      method: "GET",
      path: `/api/v1/wholesale-credit/${segment}`,
      auth: MEMBER,
      permission: rights.view,
      rateLimit: read(key),
      tags: TAGS,
      querystring: NotesQuery,
      summary: `The credit and debit notes of ${who}, newest first`,
      response: z.object({ items: z.array(WholesaleNoteSchema) }),
    }),
    read: defineRoute({
      id: `wholesaleCredit.${key}.read`,
      method: "GET",
      path: `/api/v1/wholesale-credit/${segment}/:id`,
      auth: MEMBER,
      permission: rights.view,
      rateLimit: read(key),
      tags: TAGS,
      params: z.object({ id: IdSchema }),
      summary: `One note of ${who}`,
      response: WholesaleNoteSchema,
    }),
    issue: defineRoute({
      id: `wholesaleCredit.${key}.issue`,
      method: "POST",
      path: `/api/v1/wholesale-credit/${segment}`,
      auth: MEMBER,
      permission: rights.write,
      rateLimit: write(key),
      tags: TAGS,
      body: NoteBody,
      summary: `Issue a credit or debit note to ${who}`,
      description:
        party === "customer"
          ? "Credit: the sale's open due comes down (at most what it owes); debit: it goes up (at most its total). The customer's balance moves with it; no stock moves. Posted after the commit (Dr Sales returns / Cr AR, or Dr AR / Cr Sales). 400 while Settings → POS `creditNotes` is off."
          : "Debit (the business's claim) or credit (the supplier's own note): the bill's due comes down as a return's credit does, and the payable with it. Posted after the commit (Dr AP / Cr Purchase price variance). 400 while Settings → POS `creditNotes` is off.",
      response: WholesaleNoteSchema,
    }),
    void: defineRoute({
      id: `wholesaleCredit.${key}.void`,
      method: "POST",
      path: `/api/v1/wholesale-credit/${segment}/:id/void`,
      auth: MEMBER,
      permission: rights.write,
      rateLimit: write(key),
      tags: TAGS,
      params: z.object({ id: IdSchema }),
      body: z.object({ reason: Reason }),
      summary: `Void a note of ${who}: the due goes back, the books get the mirror`,
      description: "409 when voided already, or (a customer's debit note) when its amount was paid.",
      response: WholesaleNoteSchema,
    }),
  };
}

const customerNotes = notesRoutes("customer", { view: "customers.view", write: "customers.manage_credit" });
const supplierNotes = notesRoutes("supplier", { view: "purchasing.view", write: "purchasing.bill" });

export const wholesaleCustomerNotesListContract = customerNotes.list;
export const wholesaleCustomerNoteReadContract = customerNotes.read;
export const wholesaleCustomerNoteIssueContract = customerNotes.issue;
export const wholesaleCustomerNoteVoidContract = customerNotes.void;
export const wholesaleSupplierNotesListContract = supplierNotes.list;
export const wholesaleSupplierNoteReadContract = supplierNotes.read;
export const wholesaleSupplierNoteIssueContract = supplierNotes.issue;
export const wholesaleSupplierNoteVoidContract = supplierNotes.void;

export const WHOLESALE_CREDIT_CONTRACTS = [
  wholesaleCreditPolicyContract,
  wholesaleCreditPolicySaveContract,
  wholesaleCreditCustomerContract,
  wholesaleCreditBlocksContract,
  wholesaleCreditBlockContract,
  wholesaleCreditLiftContract,
  wholesaleCreditOverridesContract,
  wholesaleCustomerNotesListContract,
  wholesaleCustomerNoteReadContract,
  wholesaleCustomerNoteIssueContract,
  wholesaleCustomerNoteVoidContract,
  wholesaleSupplierNotesListContract,
  wholesaleSupplierNoteReadContract,
  wholesaleSupplierNoteIssueContract,
  wholesaleSupplierNoteVoidContract,
] as const;
