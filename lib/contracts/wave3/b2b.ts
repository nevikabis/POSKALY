import * as z from "zod";
import { component } from "./components";
import { CREATED_OR_REPLAYED, defineRoute } from "@/lib/contracts/wave2/route";
import { decimalIn, IdSchema, InstantSchema, Money, Quantity } from "./common";

/**
 * CG3 W3-T10 (G6.4, G13.3, G2.3; COM-B1 to COM-B10): company accounts and the B2B portal. Services:
 * packages/core/src/b2b/*.
 *
 * - **The business's side** (`/api/v1/b2b/…`, members): a company account's profile, contacts and portal users, its
 *   requests and orders, and answering a quote request with a quotation. Reads need `customers.view`, contacts and
 *   the profile `customers.edit`, portal users `b2b.manage`. Plan feature `b2b_portal` (the join maps `b2b.`).
 * - **The company's side** (`/api/v1/public/b2b/…`, a business's `/{handle}/b2b` pages; the business by
 *   `X-Tenant-Handle`): signing in with a code sent to a contact's email or phone, then the catalogue at the company's
 *   prices, quick order, the cart, orders, approvals, quotes, the statement and paying. The session is the business's
 *   http-only cookie (12 hours, `Path` `/api/v1/public/b2b`), never a staff session. A viewer cannot order (403
 *   B2B_ROLE_REFUSED); only an approver sees approvals; a buyer's order over their limit becomes a request that
 *   waits for an approver (the answer says so). Every answer is `no-store`.
 */

const TAGS = ["b2b"] as const;
const MEMBER = ["member"] as const;
const IdParams = z.object({ id: IdSchema });

const STAFF_VIEW = { auth: MEMBER, permission: "customers.view", rateLimit: { action: "b2b:read", preset: "browse" }, tags: TAGS } as const;
const STAFF_EDIT = { auth: MEMBER, permission: "customers.edit", rateLimit: { action: "b2b:write", preset: "moderate" }, tags: TAGS } as const;
const STAFF_MANAGE = { auth: MEMBER, permission: "b2b.manage", rateLimit: { action: "b2b:manage", preset: "moderate" }, tags: TAGS } as const;

const PUBLIC = { auth: ["customer", "anonymous"] as const, exposure: "public" as const, tags: ["b2b-portal"] as const };
const PUBLIC_READ = { ...PUBLIC, rateLimit: { action: "b2b-portal:read", preset: "lenient" as const } };
const PUBLIC_WRITE = { ...PUBLIC, rateLimit: { action: "b2b-portal:write", preset: "moderate" as const } };
const HANDLE = [{ name: "X-Tenant-Handle", required: true, description: "The business whose ordering page this is." }];

const Role = z.enum(["buyer", "approver", "viewer"]);
const PortalUserStatus = z.enum(["invited", "active", "off"]);
const AccountType = z.enum(["person", "company"]);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const RequestKey = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/).nullable().optional();

// ── The business's side: the company ─────────────────────────────────────────

const AddressSchema = z.object({ id: IdSchema, label: z.string(), text: z.string() });

export const B2bCompanyProfileSchema = component(
  "B2bCompanyProfile",
  z.object({
    customerId: IdSchema,
    accountType: AccountType,
    name: z.string(),
    legalName: z.string().nullable(),
    registrationNumber: z.string().nullable(),
    tin: z.string().nullable(),
    orderApprovalOver: Money.nullable(),
    deliveryAddresses: z.array(AddressSchema),
    creditLimit: Money,
    balanceDue: Money,
    creditAvailable: Money,
    paymentTermsDays: z.number().int(),
    contactCount: z.number().int(),
    ordersThisYear: z.number().int(),
    lastOrderAt: InstantSchema.nullable(),
  }),
  "CG3 W3-T10: a company account's profile card and stat strip.",
);

const ProfileBody = z.object({
  legalName: z.string().trim().max(200).nullable().optional(),
  registrationNumber: z.string().trim().max(80).nullable().optional(),
  orderApprovalOver: decimalIn("money", { min: 0 }).nullable().optional().describe("The company default for buyers; null: buyers never need an approver."),
  deliveryAddresses: z.array(z.object({ id: IdSchema.nullable().optional(), label: z.string().trim().min(1).max(80), text: z.string().trim().min(1).max(500) })).max(30).optional(),
});

export const b2bCompanyGetContract = defineRoute({
  id: "b2b.company.get",
  method: "GET",
  path: "/api/v1/b2b/companies/:id",
  ...STAFF_VIEW,
  params: IdParams,
  summary: "A company account's profile",
  response: B2bCompanyProfileSchema,
});

export const b2bCompanyUpdateContract = defineRoute({
  id: "b2b.company.update",
  method: "PUT",
  path: "/api/v1/b2b/companies/:id",
  ...STAFF_EDIT,
  params: IdParams,
  body: ProfileBody,
  summary: "Change a company's legal details, approval default and delivery addresses",
  description: "409 NOT_A_COMPANY for a customer that is a person.",
  response: B2bCompanyProfileSchema,
});

export const b2bAccountTypeContract = defineRoute({
  id: "b2b.company.accountType",
  method: "PUT",
  path: "/api/v1/b2b/companies/:id/account-type",
  ...STAFF_EDIT,
  params: IdParams,
  body: z.object({ accountType: AccountType, profile: ProfileBody.optional() }),
  summary: "Make a customer a company, or a person again",
  description: "Back to a person only while none of its contacts is active (409).",
  response: B2bCompanyProfileSchema,
});

// ── The business's side: contacts ────────────────────────────────────────────

export const B2bContactSchema = component(
  "B2bContact",
  z.object({
    id: IdSchema,
    customerId: IdSchema,
    name: z.string(),
    jobTitle: z.string().nullable(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    isMain: z.boolean(),
    getsInvoices: z.boolean(),
    getsDeliveries: z.boolean(),
    isActive: z.boolean(),
    portalUserId: IdSchema.nullable(),
  }),
  "CG3 W3-T10: a person at a company account.",
);

const ContactBody = z.object({
  name: z.string().trim().min(1).max(200),
  jobTitle: z.string().trim().max(120).nullable().optional(),
  email: z.string().trim().max(254).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  isMain: z.boolean().optional(),
  getsInvoices: z.boolean().optional(),
  getsDeliveries: z.boolean().optional(),
});

export const b2bContactsListContract = defineRoute({
  id: "b2b.contacts.list",
  method: "GET",
  path: "/api/v1/b2b/companies/:id/contacts",
  ...STAFF_VIEW,
  params: IdParams,
  summary: "A company's contacts, the main one first",
  response: z.object({ items: z.array(B2bContactSchema) }),
});

export const b2bContactCreateContract = defineRoute({
  id: "b2b.contacts.create",
  method: "POST",
  path: "/api/v1/b2b/companies/:id/contacts",
  ...STAFF_EDIT,
  params: IdParams,
  status: 201,
  body: ContactBody,
  summary: "Add a contact",
  description: "An email address or a mobile number is needed: they sign in with it. The first contact is the main one.",
  response: B2bContactSchema,
});

export const b2bContactUpdateContract = defineRoute({
  id: "b2b.contacts.update",
  method: "PUT",
  path: "/api/v1/b2b/contacts/:id",
  ...STAFF_EDIT,
  params: IdParams,
  body: ContactBody,
  summary: "Change a contact",
  response: B2bContactSchema,
});

export const b2bContactActiveContract = defineRoute({
  id: "b2b.contacts.active",
  method: "PUT",
  path: "/api/v1/b2b/contacts/:id/active",
  ...STAFF_EDIT,
  params: IdParams,
  body: z.object({ active: z.boolean() }),
  summary: "Turn a contact off or on",
  description: "Turning off ends their portal access. The main contact cannot be turned off.",
  response: B2bContactSchema,
});

// ── The business's side: portal users ────────────────────────────────────────

export const B2bPortalUserSchema = component(
  "B2bPortalUser",
  z.object({
    id: IdSchema,
    customerId: IdSchema,
    contactId: IdSchema,
    contactName: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    role: Role,
    status: PortalUserStatus,
    approvalOver: Money.nullable().describe("A buyer's own limit; null: the company default."),
    lastSignInAt: InstantSchema.nullable(),
    invitedAt: InstantSchema,
  }),
  "CG3 W3-T10: a contact's access to the B2B portal.",
);

export const b2bPortalUsersListContract = defineRoute({
  id: "b2b.portalUsers.list",
  method: "GET",
  path: "/api/v1/b2b/companies/:id/portal-users",
  ...STAFF_VIEW,
  params: IdParams,
  summary: "Who at a company may sign in to order",
  description: "`noApprover` is true when buyers could have orders waiting and no approver is active (the page's warning).",
  response: z.object({ items: z.array(B2bPortalUserSchema), companyApprovalOver: Money.nullable(), noApprover: z.boolean() }),
});

export const b2bPortalUserInviteContract = defineRoute({
  id: "b2b.portalUsers.invite",
  method: "POST",
  path: "/api/v1/b2b/companies/:id/portal-users",
  ...STAFF_MANAGE,
  params: IdParams,
  status: 201,
  body: z.object({ contactId: IdSchema, role: Role, approvalOver: decimalIn("money", { min: 0 }).nullable().optional(), channel: z.enum(["email", "sms"]).optional() }),
  summary: "Invite a contact to the B2B portal",
  description: "Sends the invitation by email or SMS after saving; a send that fails leaves the access (use resend). Only buyers have a limit.",
  response: B2bPortalUserSchema,
});

export const b2bPortalUserChangeContract = defineRoute({
  id: "b2b.portalUsers.change",
  method: "PUT",
  path: "/api/v1/b2b/portal-users/:id",
  ...STAFF_MANAGE,
  params: IdParams,
  body: z.object({ role: Role.optional(), approvalOver: decimalIn("money", { min: 0 }).nullable().optional() }),
  summary: "Change a portal user's role or limit",
  description: "Ends their sessions: they sign in again with the new rights.",
  response: B2bPortalUserSchema,
});

export const b2bPortalUserActiveContract = defineRoute({
  id: "b2b.portalUsers.active",
  method: "PUT",
  path: "/api/v1/b2b/portal-users/:id/active",
  ...STAFF_MANAGE,
  params: IdParams,
  body: z.object({ active: z.boolean() }),
  summary: "Turn a portal user off or on",
  response: B2bPortalUserSchema,
});

export const b2bPortalUserResendContract = defineRoute({
  id: "b2b.portalUsers.resend",
  method: "POST",
  path: "/api/v1/b2b/portal-users/:id/resend",
  ...STAFF_MANAGE,
  params: IdParams,
  body: z.object({ channel: z.enum(["email", "sms"]).optional() }),
  summary: "Send the invitation again",
  response: z.object({ sent: z.boolean() }),
});

// ── The business's side: requests and orders ─────────────────────────────────

export const b2bCompanyRequestsContract = defineRoute({
  id: "b2b.requests.list",
  method: "GET",
  path: "/api/v1/b2b/companies/:id/requests",
  ...STAFF_VIEW,
  params: IdParams,
  summary: "A company's order requests and quote requests",
  response: z.object({
    items: z.array(z.object({
      id: IdSchema,
      number: z.string(),
      kind: z.enum(["order", "quote"]),
      status: z.enum(["awaiting_approval", "quote_requested", "approved", "rejected"]),
      placedBy: z.string(),
      createdAt: InstantSchema,
      total: Money,
      overBy: Money,
      currency: z.string(),
      lineCount: z.number().int(),
      quotationId: IdSchema.nullable(),
      quotationNumber: z.string().nullable(),
      orderId: IdSchema.nullable(),
    })),
  }),
});

export const b2bCompanyOrdersContract = defineRoute({
  id: "b2b.orders.list",
  method: "GET",
  path: "/api/v1/b2b/companies/:id/orders",
  auth: MEMBER,
  permission: "sales_orders.view",
  rateLimit: { action: "b2b:read", preset: "browse" },
  tags: TAGS,
  params: IdParams,
  summary: "A company's sales orders, newest first",
  response: z.object({
    items: z.array(z.object({
      id: IdSchema,
      number: z.string(),
      status: z.enum(["draft", "confirmed", "partly_delivered", "delivered", "closed", "cancelled"]),
      createdAt: InstantSchema,
      customerPo: z.string().nullable(),
      placedBy: z.string().nullable(),
      total: Money,
      currency: z.string(),
      ordered: Quantity,
      delivered: Quantity,
    })),
  }),
});

export const b2bQuoteRequestAnswerContract = defineRoute({
  id: "b2b.requests.quotation",
  method: "POST",
  path: "/api/v1/b2b/requests/:id/quotation",
  auth: MEMBER,
  permission: "quotations.create",
  rateLimit: { action: "b2b:write", preset: "moderate" },
  tags: TAGS,
  params: IdParams,
  body: z.object({ validUntil: Day.nullable().optional() }),
  summary: "Answer a quote request with a quotation",
  description: "Makes a quotation at the company's prices from the request's lines, sends it and links it; the company accepts it under Quotes. 409 when the request already has one.",
  response: z.object({ quotationId: IdSchema, number: z.string() }),
});

// ── The company's side: signing in ───────────────────────────────────────────

const Address = z.string().trim().min(3).max(254).describe("The contact's mobile number (read in the business's country unless it starts with +) or email address.");
const Account = z.object({ portalUserId: IdSchema, customerId: IdSchema, companyName: z.string(), contactName: z.string(), role: Role });

export const b2bCodeContract = defineRoute({
  ...PUBLIC,
  id: "b2bPortal.signIn.code",
  method: "POST",
  path: "/api/v1/public/b2b/session/code",
  headers: HANDLE,
  rateLimit: { action: "b2b-portal:code", preset: "moderate" },
  body: z.object({ address: Address }),
  summary: "Ask for a sign-in code to the ordering page",
  description: "The same answer whether or not the number or address is a contact's; only a contact with portal access gets the code. One code a minute and three an hour per address (429).",
  response: z.object({ channel: z.enum(["sms", "email"]), resendAfterSeconds: z.number().int(), expiresInSeconds: z.number().int() }),
});

export const b2bSignInContract = defineRoute({
  ...PUBLIC,
  id: "b2bPortal.signIn",
  method: "POST",
  path: "/api/v1/public/b2b/session/sign-in",
  headers: HANDLE,
  rateLimit: { action: "b2b-portal:sign-in", preset: "moderate" },
  body: z.object({ address: Address, code: z.string().trim().min(1).max(32) }),
  summary: "Sign in to the ordering page with a code",
  description: "Right: the session is set as an http-only cookie of this business (12 hours). A contact of two or more companies gets `needsChoice` and picks an account with `b2bPortal.account`. Anything else is 400 PORTAL_CODE_INVALID.",
  response: z.object({ signedIn: z.literal(true), expiresAt: InstantSchema, needsChoice: z.boolean(), accounts: z.array(Account) }),
});

export const b2bSignOutContract = defineRoute({
  ...PUBLIC,
  id: "b2bPortal.signOut",
  method: "POST",
  path: "/api/v1/public/b2b/session/sign-out",
  headers: HANDLE,
  rateLimit: { action: "b2b-portal:write", preset: "moderate" },
  summary: "Sign out of the ordering page",
  response: z.object({ signedOut: z.literal(true) }),
});

export const b2bSessionContract = defineRoute({
  ...PUBLIC_READ,
  id: "b2bPortal.session",
  method: "GET",
  path: "/api/v1/public/b2b/session",
  headers: HANDLE,
  summary: "Who is signed in, and the accounts they may use",
  description: "`signedIn: false` with no cookie or an ended session. `current` is the account in use (null while choosing).",
  response: z.union([
    z.object({ signedIn: z.literal(false) }),
    z.object({
      signedIn: z.literal(true),
      current: z.object({ portalUserId: IdSchema, customerId: IdSchema, companyName: z.string(), contactName: z.string(), role: Role, approvalOver: Money.nullable(), companyApprovalOver: Money.nullable() }).nullable(),
      accounts: z.array(Account),
    }),
  ]),
});

export const b2bChooseAccountContract = defineRoute({
  ...PUBLIC_WRITE,
  id: "b2bPortal.account",
  method: "POST",
  path: "/api/v1/public/b2b/session/account",
  headers: HANDLE,
  body: z.object({ portalUserId: IdSchema }),
  summary: "Choose the account to order for (also \"Switch account\")",
  response: z.object({ expiresAt: InstantSchema, portalUserId: IdSchema }),
});

// ── The company's side: reads ────────────────────────────────────────────────

const loose = z.looseObject({});

export const b2bHomeContract = defineRoute({
  ...PUBLIC_READ,
  id: "b2bPortal.home",
  method: "GET",
  path: "/api/v1/public/b2b/home",
  headers: HANDLE,
  summary: "The home page: what needs attention, the balance, recent orders",
  response: loose,
});

export const b2bCatalogueContract = defineRoute({
  ...PUBLIC_READ,
  id: "b2bPortal.catalogue",
  method: "GET",
  path: "/api/v1/public/b2b/catalogue",
  headers: HANDLE,
  querystring: z.object({
    search: z.string().trim().max(120).optional(),
    categoryId: IdSchema.optional(),
    orderedBefore: z.enum(["true", "false"]).optional(),
    after: IdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(60).optional(),
  }),
  summary: "The catalogue at the company's prices",
  description: "24 a page. `price` is the company's for one unit; `listPrice` is set when the shelf price is higher. A viewer reads prices too.",
  response: loose,
});

export const b2bProductTiersContract = defineRoute({
  ...PUBLIC_READ,
  id: "b2bPortal.tiers",
  method: "GET",
  path: "/api/v1/public/b2b/catalogue/:id/tiers",
  headers: HANDLE,
  params: IdParams,
  summary: "A product's price at 1, 5, 10, 25, 50 and 100 units",
  response: loose,
});

export const b2bQuickOrderCheckContract = defineRoute({
  ...PUBLIC_WRITE,
  id: "b2bPortal.quickOrder.check",
  method: "POST",
  path: "/api/v1/public/b2b/quick-order/check",
  headers: HANDLE,
  body: z.object({ text: z.string().max(60_000) }),
  summary: "Check pasted SKUs and quantities",
  description: "Nothing is added: each line says ready, not found or short of stock, with the company's price. Lines that need a look come first.",
  response: loose,
});

// ── The company's side: cart and orders ──────────────────────────────────────

const CartLine = z.object({ productId: IdSchema, variantId: IdSchema.nullable().optional(), qty: decimalIn("quantity", { gt: 0 }) });
const CartSet = z.object({ productId: IdSchema, variantId: IdSchema.nullable().optional(), qty: decimalIn("quantity", { min: 0 }) });

export const b2bCartGetContract = defineRoute({
  ...PUBLIC_READ,
  id: "b2bPortal.cart.get",
  method: "GET",
  path: "/api/v1/public/b2b/cart",
  headers: HANDLE,
  summary: "The cart, priced now",
  description: "Totals, credit and the approval verdict come from the server: `approval.needed` says the order will wait for an approver.",
  response: loose,
});

export const b2bCartAddContract = defineRoute({
  ...PUBLIC_WRITE,
  id: "b2bPortal.cart.add",
  method: "POST",
  path: "/api/v1/public/b2b/cart/items",
  headers: HANDLE,
  body: z.object({ lines: z.array(CartLine).min(1).max(300) }),
  summary: "Add items to the cart",
  description: "403 B2B_ROLE_REFUSED for a viewer.",
  response: loose,
});

export const b2bCartSetContract = defineRoute({
  ...PUBLIC_WRITE,
  id: "b2bPortal.cart.set",
  method: "PUT",
  path: "/api/v1/public/b2b/cart",
  headers: HANDLE,
  body: z.object({ lines: z.array(CartSet).max(300) }),
  summary: "Replace the cart's lines (quantity 0 removes)",
  response: loose,
});

export const b2bCartDetailsContract = defineRoute({
  ...PUBLIC_WRITE,
  id: "b2bPortal.cart.details",
  method: "PUT",
  path: "/api/v1/public/b2b/cart/details",
  headers: HANDLE,
  body: z.object({ customerPo: z.string().trim().max(40).nullable().optional(), requestedOn: Day.nullable().optional(), note: z.string().trim().max(2000).nullable().optional(), deliveryAddressId: IdSchema.nullable().optional() }),
  summary: "The PO number, the day wanted, a note and the delivery address",
  response: loose,
});

export const b2bPlaceOrderContract = defineRoute({
  ...PUBLIC_WRITE,
  id: "b2bPortal.orders.place",
  method: "POST",
  path: "/api/v1/public/b2b/orders",
  headers: HANDLE,
  status: CREATED_OR_REPLAYED,
  body: z.object({ requestKey: RequestKey }),
  summary: "Place the cart as an order, or send it for approval",
  description: "An order at or under the buyer's limit is made and confirmed (`kind: order`; `confirmed: false` while the company is over its credit limit and the business must confirm). Over the limit: `kind: approval`, nothing is held, the company's approvers are emailed. A viewer: 403.",
  response: z.union([
    z.object({ kind: z.literal("order"), orderId: IdSchema, number: z.string(), confirmed: z.boolean() }),
    z.object({ kind: z.literal("approval"), requestId: IdSchema, number: z.string(), approvers: z.array(z.string()) }),
  ]),
});

export const b2bQuoteRequestContract = defineRoute({
  ...PUBLIC_WRITE,
  id: "b2bPortal.quoteRequests.create",
  method: "POST",
  path: "/api/v1/public/b2b/quote-requests",
  headers: HANDLE,
  status: CREATED_OR_REPLAYED,
  body: z.object({ requestKey: RequestKey }),
  summary: "Send the cart as a quote request",
  response: z.object({ requestId: IdSchema, number: z.string() }),
});

export const b2bOrdersListContract = defineRoute({
  ...PUBLIC_READ,
  id: "b2bPortal.orders.list",
  method: "GET",
  path: "/api/v1/public/b2b/orders",
  headers: HANDLE,
  querystring: z.object({ status: z.enum(["confirmed", "partly_delivered", "delivered", "closed", "cancelled"]).optional(), placedBy: IdSchema.optional() }),
  summary: "The company's orders, newest first",
  response: loose,
});

export const b2bOrderGetContract = defineRoute({
  ...PUBLIC_READ,
  id: "b2bPortal.orders.get",
  method: "GET",
  path: "/api/v1/public/b2b/orders/:id",
  headers: HANDLE,
  params: IdParams,
  summary: "One order: tracker, lines, deliveries and invoices",
  response: loose,
});

// ── The company's side: approvals, quotes, statement ─────────────────────────

export const b2bApprovalsListContract = defineRoute({
  ...PUBLIC_READ,
  id: "b2bPortal.approvals.list",
  method: "GET",
  path: "/api/v1/public/b2b/approvals",
  headers: HANDLE,
  querystring: z.object({ which: z.enum(["waiting", "done"]).default("waiting") }),
  summary: "Order requests waiting for an approver (or done)",
  description: "Approvers only: 403 B2B_ROLE_REFUSED for anyone else.",
  response: loose,
});

export const b2bApprovalDecideContract = defineRoute({
  ...PUBLIC_WRITE,
  id: "b2bPortal.approvals.decide",
  method: "POST",
  path: "/api/v1/public/b2b/approvals/:id/decision",
  headers: HANDLE,
  params: IdParams,
  body: z.discriminatedUnion("approve", [z.object({ approve: z.literal(true) }), z.object({ approve: z.literal(false), reason: z.string().trim().min(1).max(1000) })]),
  summary: "Approve and order, or reject with a reason",
  description: "Approving makes the order at today's prices. 409 when the request was already answered or the approver is the buyer.",
  response: z.object({ status: z.enum(["approved", "rejected"]), orderNumber: z.string().nullable(), orderConfirmed: z.boolean().nullable() }),
});

export const b2bQuotesListContract = defineRoute({
  ...PUBLIC_READ,
  id: "b2bPortal.quotes.list",
  method: "GET",
  path: "/api/v1/public/b2b/quotes",
  headers: HANDLE,
  summary: "Quotes sent to the company, and quote requests not yet answered",
  response: loose,
});

export const b2bQuoteGetContract = defineRoute({
  ...PUBLIC_READ,
  id: "b2bPortal.quotes.get",
  method: "GET",
  path: "/api/v1/public/b2b/quotes/:id",
  headers: HANDLE,
  params: IdParams,
  summary: "One quote with its lines",
  response: loose,
});

export const b2bQuoteAcceptContract = defineRoute({
  ...PUBLIC_WRITE,
  id: "b2bPortal.quotes.accept",
  method: "POST",
  path: "/api/v1/public/b2b/quotes/:id/accept",
  headers: HANDLE,
  params: IdParams,
  summary: "Accept a quote and order",
  description: "The approval rules of placing an order apply. 409 QUOTATION_EXPIRED after its last day.",
  response: z.union([
    z.object({ kind: z.literal("order"), number: z.string(), confirmed: z.boolean() }),
    z.object({ kind: z.literal("approval"), number: z.string(), approvers: z.array(z.string()) }),
  ]),
});

export const b2bStatementContract = defineRoute({
  ...PUBLIC_READ,
  id: "b2bPortal.statement",
  method: "GET",
  path: "/api/v1/public/b2b/statement",
  headers: HANDLE,
  summary: "Balance due, aging, invoices, credit notes and payments",
  response: loose,
});

export const b2bPayContract = defineRoute({
  ...PUBLIC_WRITE,
  id: "b2bPortal.statement.pay",
  method: "POST",
  path: "/api/v1/public/b2b/statement/pay",
  headers: HANDLE,
  body: z.object({ saleIds: z.array(IdSchema).min(1).max(100) }),
  summary: "A pay link for the invoices ticked",
  description: "One invoice pays that sale; several pay their sum on the company's dues. 409 ONLINE_PAYMENTS_OFF when the business takes no online payments.",
  response: z.object({ payUrl: z.string(), amount: Money, currency: z.string() }),
});

export const B2B_CONTRACTS = [
  b2bCompanyGetContract,
  b2bCompanyUpdateContract,
  b2bAccountTypeContract,
  b2bContactsListContract,
  b2bContactCreateContract,
  b2bContactUpdateContract,
  b2bContactActiveContract,
  b2bPortalUsersListContract,
  b2bPortalUserInviteContract,
  b2bPortalUserChangeContract,
  b2bPortalUserActiveContract,
  b2bPortalUserResendContract,
  b2bCompanyRequestsContract,
  b2bCompanyOrdersContract,
  b2bQuoteRequestAnswerContract,
  b2bCodeContract,
  b2bSignInContract,
  b2bSignOutContract,
  b2bSessionContract,
  b2bChooseAccountContract,
  b2bHomeContract,
  b2bCatalogueContract,
  b2bProductTiersContract,
  b2bQuickOrderCheckContract,
  b2bCartGetContract,
  b2bCartAddContract,
  b2bCartSetContract,
  b2bCartDetailsContract,
  b2bPlaceOrderContract,
  b2bQuoteRequestContract,
  b2bOrdersListContract,
  b2bOrderGetContract,
  b2bApprovalsListContract,
  b2bApprovalDecideContract,
  b2bQuotesListContract,
  b2bQuoteGetContract,
  b2bQuoteAcceptContract,
  b2bStatementContract,
  b2bPayContract,
] as const;
