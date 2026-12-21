import { and, asc, count, desc, eq, gte, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { withTransaction } from "@/lib/pg/transaction";
import {
  customerCompanyProfiles,
  customerContacts,
  customers,
  MAX_COMPANY_CONTACTS,
  MAX_DELIVERY_ADDRESSES,
  portalUsers,
  salesOrders,
  type CustomerAccountType,
  type DeliveryAddressJson,
} from "@/lib/pg/schema";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { audit, type AuditContext } from "../audit";
import { isValidId } from "../ids";
import { partyDefaultsFrom } from "../parties/party-settings";
import { getSettingsLean } from "../settings/settings-store";
import { normalizePhoneNumber } from "../sms/phone";

/**
 * CG3 W3-T10 (COM-B1; G6.4, G13.3): a company account's people and profile, written by the business's staff
 * (`customers.edit`; the plan feature `b2b_portal`).
 *
 * - **Account type.** `customers.account_type` is `person` or `company`. A company is a customer in every other way
 *   (sales, balance, credit, price list); only a company has contacts, portal users and the profile card.
 * - **Contacts.** The people the business deals with. One main contact at most; email lower case, phone as E.164;
 *   one active contact per address per company. Turned off, never deleted.
 * - **Profile.** Legal name, registration number, the default "orders need approval over", delivery addresses.
 */

export interface B2bActor {
  audit: AuditContext;
  /** The staff member; null for the owner without a staff row. */
  userId: string | null;
  permissions: readonly string[];
}

export interface ContactInput {
  name: string;
  jobTitle?: string | null;
  email?: string | null;
  phone?: string | null;
  isMain?: boolean;
  getsInvoices?: boolean;
  getsDeliveries?: boolean;
}

export interface ContactView {
  id: string;
  customerId: string;
  name: string;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  isMain: boolean;
  getsInvoices: boolean;
  getsDeliveries: boolean;
  isActive: boolean;
  portalUserId: string | null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function problem(field: string, message: string): never {
  throw new ValidationError({ [field]: [message] });
}

function text(value: unknown, max: number): string | null {
  if (value === null || value === undefined) return null;
  const clean = String(value).trim().slice(0, max);
  return clean ? clean : null;
}

function idOf(value: unknown, what: string): string {
  if (typeof value !== "string" || !isValidId(value)) throw new NotFoundError(what);
  return value.toLowerCase();
}

async function cleanContact(input: ContactInput): Promise<{ name: string; jobTitle: string | null; email: string | null; phone: string | null; isMain: boolean; getsInvoices: boolean; getsDeliveries: boolean }> {
  const name = text(input?.name, 200);
  if (!name) problem("name", "Type the contact's name");
  const emailTyped = text(input.email, 254)?.toLowerCase() ?? null;
  if (emailTyped && !EMAIL.test(emailTyped)) problem("email", "Type a valid email address");
  let phone: string | null = null;
  const phoneTyped = text(input.phone, 40);
  if (phoneTyped) {
    const defaults = partyDefaultsFrom(await getSettingsLean());
    phone = normalizePhoneNumber(phoneTyped, { defaultCountry: defaults.defaultCountry }) ?? null;
    if (!phone) problem("phone", "Type the number with its country code");
  }
  if (!emailTyped && !phone) problem("email", "Give an email address or a mobile number: they sign in with it");
  return { name, jobTitle: text(input.jobTitle, 120), email: emailTyped, phone, isMain: Boolean(input.isMain), getsInvoices: Boolean(input.getsInvoices), getsDeliveries: Boolean(input.getsDeliveries) };
}

/** The customer, which must be a company account (a contact belongs to nothing else). */
async function companyOf(customerId: string, executor: Pick<ReturnType<typeof getDb>, "select"> = getDb()): Promise<{ id: string; name: string }> {
  const [row] = await executor.select({ id: customers._id, name: customers.name, accountType: customers.accountType }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!row) throw new NotFoundError("Customer");
  if (row.accountType !== "company") throw new ConflictError("This customer is a person: make it a company account first", { code: "NOT_A_COMPANY" });
  return { id: row.id, name: row.name };
}

export async function listContacts(customerIdRaw: string): Promise<ContactView[]> {
  const customerId = idOf(customerIdRaw, "Customer");
  const rows = await getDb()
    .select({ contact: customerContacts, portalUserId: portalUsers._id })
    .from(customerContacts)
    .leftJoin(portalUsers, eq(portalUsers.contactId, customerContacts._id))
    .where(eq(customerContacts.customerId, customerId))
    .orderBy(desc(customerContacts.isMain), asc(customerContacts.name), asc(customerContacts._id));
  return rows.map(({ contact, portalUserId }) => ({
    id: contact._id,
    customerId: contact.customerId,
    name: contact.name,
    jobTitle: contact.jobTitle,
    email: contact.email,
    phone: contact.phone,
    isMain: contact.isMain,
    getsInvoices: contact.getsInvoices,
    getsDeliveries: contact.getsDeliveries,
    isActive: contact.isActive,
    portalUserId: portalUserId ?? null,
  }));
}

async function assertAddressFree(tx: Pick<ReturnType<typeof getDb>, "select">, customerId: string, email: string | null, exceptId: string | null): Promise<void> {
  if (!email) return;
  const clash = await tx
    .select({ id: customerContacts._id })
    .from(customerContacts)
    .where(and(eq(customerContacts.customerId, customerId), eq(customerContacts.email, email), eq(customerContacts.isActive, true), exceptId ? ne(customerContacts._id, exceptId) : sql`true`))
    .limit(1);
  if (clash.length > 0) problem("email", "Another contact of this company has that email address");
}

export async function createContact(customerIdRaw: string, input: ContactInput, actor: B2bActor): Promise<ContactView> {
  const customerId = idOf(customerIdRaw, "Customer");
  const clean = await cleanContact(input);
  return withTransaction("b2b.contact.create", async (tx) => {
    const company = await companyOf(customerId, tx);
    const [{ total }] = await tx.select({ total: count() }).from(customerContacts).where(eq(customerContacts.customerId, customerId));
    if (Number(total) >= MAX_COMPANY_CONTACTS) throw new ConflictError(`At most ${MAX_COMPANY_CONTACTS} contacts for one company`);
    await assertAddressFree(tx, customerId, clean.email, null);
    // The first contact is the main one; naming another main takes the place from the one before.
    const firstOne = Number(total) === 0;
    const isMain = clean.isMain || firstOne;
    if (isMain) await tx.update(customerContacts).set({ isMain: false, updatedAt: new Date() }).where(and(eq(customerContacts.customerId, customerId), eq(customerContacts.isMain, true)));
    const [row] = await tx.insert(customerContacts).values({ customerId, ...clean, isMain }).returning();
    await audit(actor.audit, { action: "UPDATE", resource: "customer", resourceId: customerId, resourceName: company.name, changes: { summary: `Contact ${clean.name} added to ${company.name}` } }, { tx });
    return view(row!, null);
  });
}

function view(row: typeof customerContacts.$inferSelect, portalUserId: string | null): ContactView {
  return {
    id: row._id,
    customerId: row.customerId,
    name: row.name,
    jobTitle: row.jobTitle,
    email: row.email,
    phone: row.phone,
    isMain: row.isMain,
    getsInvoices: row.getsInvoices,
    getsDeliveries: row.getsDeliveries,
    isActive: row.isActive,
    portalUserId,
  };
}

export async function updateContact(contactIdRaw: string, input: ContactInput, actor: B2bActor): Promise<ContactView> {
  const id = idOf(contactIdRaw, "Contact");
  const clean = await cleanContact(input);
  return withTransaction("b2b.contact.update", async (tx) => {
    const [before] = await tx.select().from(customerContacts).where(eq(customerContacts._id, id)).limit(1).for("update");
    if (!before) throw new NotFoundError("Contact");
    const company = await companyOf(before.customerId, tx);
    await assertAddressFree(tx, before.customerId, clean.email, id);
    if (clean.isMain && !before.isMain) await tx.update(customerContacts).set({ isMain: false, updatedAt: new Date() }).where(and(eq(customerContacts.customerId, before.customerId), eq(customerContacts.isMain, true)));
    // The main contact stays main until another takes the place.
    const isMain = before.isMain ? true : clean.isMain;
    const [row] = await tx.update(customerContacts).set({ ...clean, isMain, updatedAt: new Date() }).where(eq(customerContacts._id, id)).returning();
    // A changed address ends the sessions that signed in with the old one (they no longer match the contact).
    await audit(actor.audit, { action: "UPDATE", resource: "customer", resourceId: before.customerId, resourceName: company.name, changes: { summary: `Contact ${clean.name} of ${company.name} changed` } }, { tx });
    const [user] = await tx.select({ id: portalUsers._id }).from(portalUsers).where(eq(portalUsers.contactId, id)).limit(1);
    return view(row!, user?.id ?? null);
  });
}

/** Turns a contact off (or on again). The main contact cannot be turned off before another is main; a portal user goes off with it. */
export async function setContactActive(contactIdRaw: string, active: boolean, actor: B2bActor): Promise<ContactView> {
  const id = idOf(contactIdRaw, "Contact");
  return withTransaction("b2b.contact.active", async (tx) => {
    const [before] = await tx.select().from(customerContacts).where(eq(customerContacts._id, id)).limit(1).for("update");
    if (!before) throw new NotFoundError("Contact");
    const company = await companyOf(before.customerId, tx);
    if (!active && before.isMain) throw new ConflictError("Choose another main contact first");
    if (active && before.email) await assertAddressFree(tx, before.customerId, before.email, id);
    const now = new Date();
    const [row] = await tx.update(customerContacts).set({ isActive: active, updatedAt: now }).where(eq(customerContacts._id, id)).returning();
    if (!active) await tx.update(portalUsers).set({ status: "off", tokenVersion: sql`${portalUsers.tokenVersion} + 1`, updatedAt: now }).where(and(eq(portalUsers.contactId, id), ne(portalUsers.status, "off")));
    await audit(actor.audit, { action: "UPDATE", resource: "customer", resourceId: before.customerId, resourceName: company.name, changes: { summary: `Contact ${before.name} of ${company.name} turned ${active ? "on" : "off"}` } }, { tx });
    const [user] = await tx.select({ id: portalUsers._id }).from(portalUsers).where(eq(portalUsers.contactId, id)).limit(1);
    return view(row!, user?.id ?? null);
  });
}

// ── Company profile ──────────────────────────────────────────────────────────

export interface CompanyProfile {
  customerId: string;
  accountType: CustomerAccountType;
  name: string;
  legalName: string | null;
  registrationNumber: string | null;
  tin: string | null;
  orderApprovalOver: number | null;
  deliveryAddresses: DeliveryAddressJson[];
  creditLimit: number;
  balanceDue: number;
  creditAvailable: number;
  paymentTermsDays: number;
  contactCount: number;
  ordersThisYear: number;
  lastOrderAt: string | null;
}

export async function readCompanyProfile(customerIdRaw: string): Promise<CompanyProfile> {
  const customerId = idOf(customerIdRaw, "Customer");
  const db = getDb();
  const [row] = await db
    .select({
      customer: customers,
      accountType: customers.accountType,
      legalName: customerCompanyProfiles.legalName,
      registrationNumber: customerCompanyProfiles.registrationNumber,
      orderApprovalOver: customerCompanyProfiles.orderApprovalOver,
      deliveryAddresses: customerCompanyProfiles.deliveryAddresses,
    })
    .from(customers)
    .leftJoin(customerCompanyProfiles, eq(customerCompanyProfiles.customerId, customers._id))
    .where(eq(customers._id, customerId))
    .limit(1);
  if (!row) throw new NotFoundError("Customer");
  const yearStart = new Date(Date.UTC(new Date().getUTCFullYear(), 0, 1));
  const [contacts] = await db.select({ total: count() }).from(customerContacts).where(and(eq(customerContacts.customerId, customerId), eq(customerContacts.isActive, true)));
  const [orders] = await db
    .select({ total: count(), last: sql<Date | null>`max(${salesOrders.createdAt})` })
    .from(salesOrders)
    .where(and(eq(salesOrders.customerId, customerId), ne(salesOrders.status, "cancelled"), gte(salesOrders.createdAt, yearStart)));
  const [latest] = await db.select({ at: sql<Date | null>`max(${salesOrders.createdAt})` }).from(salesOrders).where(and(eq(salesOrders.customerId, customerId), ne(salesOrders.status, "cancelled")));
  const creditLimit = Number(row.customer.creditLimit ?? 0);
  const balanceDue = Number(row.customer.balanceDue ?? 0);
  return {
    customerId,
    accountType: row.accountType,
    name: row.customer.name,
    legalName: row.legalName ?? null,
    registrationNumber: row.registrationNumber ?? null,
    tin: row.customer.taxId ?? null,
    orderApprovalOver: row.orderApprovalOver === null || row.orderApprovalOver === undefined ? null : Number(row.orderApprovalOver),
    deliveryAddresses: row.deliveryAddresses ?? [],
    creditLimit,
    balanceDue,
    creditAvailable: Math.max(0, Math.round((creditLimit - balanceDue) * 10_000) / 10_000),
    paymentTermsDays: row.customer.paymentTermsDays,
    contactCount: Number(contacts?.total ?? 0),
    ordersThisYear: Number(orders?.total ?? 0),
    lastOrderAt: latest?.at ? new Date(latest.at).toISOString() : null,
  };
}

export interface CompanyProfileInput {
  legalName?: string | null;
  registrationNumber?: string | null;
  orderApprovalOver?: number | null;
  deliveryAddresses?: Array<{ id?: string | null; label: string; text: string }>;
}

/** Writes the profile card (a missing field is left as it is; null clears it). */
export async function updateCompanyProfile(customerIdRaw: string, input: CompanyProfileInput, actor: B2bActor): Promise<CompanyProfile> {
  const customerId = idOf(customerIdRaw, "Customer");
  if (input.orderApprovalOver !== undefined && input.orderApprovalOver !== null && !(Number.isFinite(input.orderApprovalOver) && input.orderApprovalOver >= 0)) problem("orderApprovalOver", "An amount of 0 or more");
  if (input.deliveryAddresses && input.deliveryAddresses.length > MAX_DELIVERY_ADDRESSES) problem("deliveryAddresses", `At most ${MAX_DELIVERY_ADDRESSES} addresses`);
  await withTransaction("b2b.profile.update", async (tx) => {
    const company = await companyOf(customerId, tx);
    const [existing] = await tx.select().from(customerCompanyProfiles).where(eq(customerCompanyProfiles.customerId, customerId)).limit(1).for("update");
    const addresses = input.deliveryAddresses
      ? input.deliveryAddresses.map((address, index) => {
          const label = text(address.label, 80);
          const body = text(address.text, 500);
          if (!label || !body) problem(`deliveryAddresses.${index}`, "Give each address a name and its text");
          return { id: address.id && isValidId(address.id) ? address.id.toLowerCase() : "", label, text: body };
        })
      : null;
    const patch = {
      ...(input.legalName !== undefined ? { legalName: text(input.legalName, 200) } : {}),
      ...(input.registrationNumber !== undefined ? { registrationNumber: text(input.registrationNumber, 80) } : {}),
      ...(input.orderApprovalOver !== undefined ? { orderApprovalOver: input.orderApprovalOver } : {}),
      updatedAt: new Date(),
    };
    if (existing) {
      const kept = new Set((existing.deliveryAddresses ?? []).map((address) => address.id));
      const next = addresses ? addresses.map((address) => ({ ...address, id: address.id && kept.has(address.id) ? address.id : newAddressId() })) : undefined;
      await tx.update(customerCompanyProfiles).set({ ...patch, ...(next ? { deliveryAddresses: next } : {}) }).where(eq(customerCompanyProfiles._id, existing._id));
    } else {
      await tx.insert(customerCompanyProfiles).values({
        customerId,
        legalName: input.legalName !== undefined ? text(input.legalName, 200) : null,
        registrationNumber: input.registrationNumber !== undefined ? text(input.registrationNumber, 80) : null,
        orderApprovalOver: input.orderApprovalOver ?? null,
        deliveryAddresses: (addresses ?? []).map((address) => ({ ...address, id: newAddressId() })),
      });
    }
    await audit(actor.audit, { action: "UPDATE", resource: "customer", resourceId: customerId, resourceName: company.name, changes: { summary: `Company details of ${company.name} changed` } }, { tx });
  });
  return readCompanyProfile(customerId);
}

function newAddressId(): string {
  let id = "";
  while (id.length < 24) id += Math.floor(Math.random() * 16).toString(16);
  return id;
}

/**
 * Makes a customer a company (or back a person). The New customer form calls it right after creating the customer, with
 * the company fields; a person with contacts cannot go back to a person while any contact is active.
 */
export async function setAccountType(customerIdRaw: string, accountType: CustomerAccountType, input: CompanyProfileInput, actor: B2bActor): Promise<CompanyProfile> {
  const customerId = idOf(customerIdRaw, "Customer");
  if (accountType !== "person" && accountType !== "company") problem("accountType", "Person or company");
  await withTransaction("b2b.accountType", async (tx) => {
    const [customer] = await tx.select({ name: customers.name, accountType: customers.accountType }).from(customers).where(eq(customers._id, customerId)).limit(1).for("update");
    if (!customer) throw new NotFoundError("Customer");
    if (customer.accountType === accountType) return;
    if (accountType === "person") {
      const [{ total }] = await tx.select({ total: count() }).from(customerContacts).where(and(eq(customerContacts.customerId, customerId), eq(customerContacts.isActive, true)));
      if (Number(total) > 0) throw new ConflictError("Turn off the company's contacts before making it a person again");
    }
    await tx.update(customers).set({ accountType, updatedAt: new Date() }).where(eq(customers._id, customerId));
    await audit(actor.audit, { action: "UPDATE", resource: "customer", resourceId: customerId, resourceName: customer.name, changes: { before: { accountType: customer.accountType }, after: { accountType }, summary: `${customer.name} is now a ${accountType} account` } }, { tx });
  });
  if (accountType === "company") return updateCompanyProfile(customerId, input, actor);
  return readCompanyProfile(customerId);
}
