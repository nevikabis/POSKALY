import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { currentTenantId } from "@/lib/port-shims/tenancy";
import { customerCompanyProfiles, customerContacts, customers, portalUsers, type PortalUserRole } from "@/lib/pg/schema";
import { ApiError, AuthenticationError } from "../api/errors";
import { roleCan, type B2bRight } from "./b2b-rules";
import { readB2bSessionToken, type B2bSessionToken } from "./b2b-token";

/**
 * CG3 W3-T10 (COM-B3): whom a B2B portal request is for. `B2bKey` is the business's B2B session cookie as the API read
 * it (null: none). The session names a person by the address they signed in with and, once they chose an account, one
 * portal user; every request checks the seal again and the rows it names, so turning a user off, archiving the
 * company or changing the contact's address ends the session at the next call.
 */

export type B2bKey = { session: string | null };

export interface B2bAccountChoice {
  portalUserId: string;
  customerId: string;
  companyName: string;
  contactName: string;
  role: PortalUserRole;
}

export interface B2bSession {
  portalUserId: string;
  customerId: string;
  companyName: string;
  contactId: string;
  contactName: string;
  role: PortalUserRole;
  /** The buyer's own limit; null: the company default. */
  approvalOver: number | null;
  companyApprovalOver: number | null;
  address: B2bSessionToken["address"];
  expiresAt: Date;
}

export class B2bSessionError extends AuthenticationError {
  constructor() {
    super("Sign in to continue");
    this.name = "B2bSessionError";
  }
}

const sameAddress = (contact: { email: string | null; phone: string | null }, address: B2bSessionToken["address"]): boolean =>
  address.channel === "email" ? contact.email !== null && contact.email === address.value : contact.phone !== null && contact.phone === address.value;

/** The accounts a typed address may sign in to: active contacts of active company accounts, users not turned off. */
export async function accountsOfAddress(address: B2bSessionToken["address"]): Promise<B2bAccountChoice[]> {
  const rows = await getDb()
    .select({
      portalUserId: portalUsers._id,
      customerId: customers._id,
      company: customers.name,
      contactName: customerContacts.name,
      role: portalUsers.role,
    })
    .from(portalUsers)
    .innerJoin(customerContacts, and(eq(customerContacts._id, portalUsers.contactId)))
    .innerJoin(customers, eq(customers._id, portalUsers.customerId))
    .where(
      and(
        address.channel === "email" ? eq(customerContacts.email, address.value) : eq(customerContacts.phone, address.value),
        ne(portalUsers.status, "off"),
        eq(customerContacts.isActive, true),
        eq(customers.isActive, true),
      ),
    )
    .orderBy(asc(customers.name), asc(portalUsers._id))
    .limit(20);
  return rows.map((row) => ({ portalUserId: row.portalUserId, customerId: row.customerId, companyName: row.company, contactName: row.contactName, role: row.role }));
}

/** The opened token, for this business only; null when the cookie is none, forged, expired or another business's. */
export function openedSession(key: B2bKey, now: Date): B2bSessionToken | null {
  const opened = key.session ? readB2bSessionToken(key.session, now) : null;
  return opened && opened.tenantId === currentTenantId() ? opened : null;
}

/** The signed-in portal user with the company and contact checked again; null when anything no longer holds. */
export async function resolveB2bSession(key: B2bKey, now = new Date()): Promise<B2bSession | null> {
  const opened = openedSession(key, now);
  if (!opened?.portalUserId) return null;
  const [row] = await getDb()
    .select({
      portalUserId: portalUsers._id,
      customerId: portalUsers.customerId,
      role: portalUsers.role,
      status: portalUsers.status,
      version: portalUsers.tokenVersion,
      approvalOver: portalUsers.approvalOver,
      contactId: customerContacts._id,
      contactName: customerContacts.name,
      email: customerContacts.email,
      phone: customerContacts.phone,
      contactActive: customerContacts.isActive,
      company: customers.name,
      customerActive: customers.isActive,
      companyApprovalOver: customerCompanyProfiles.orderApprovalOver,
    })
    .from(portalUsers)
    .innerJoin(customerContacts, eq(customerContacts._id, portalUsers.contactId))
    .innerJoin(customers, eq(customers._id, portalUsers.customerId))
    .leftJoin(customerCompanyProfiles, eq(customerCompanyProfiles.customerId, portalUsers.customerId))
    .where(eq(portalUsers._id, opened.portalUserId))
    .limit(1);
  if (!row || row.status === "off" || row.version !== opened.version || !row.contactActive || !row.customerActive) return null;
  if (!sameAddress({ email: row.email, phone: row.phone }, opened.address)) return null;
  return {
    portalUserId: row.portalUserId,
    customerId: row.customerId,
    companyName: row.company,
    contactId: row.contactId,
    contactName: row.contactName,
    role: row.role,
    approvalOver: row.approvalOver === null || row.approvalOver === undefined ? null : Number(row.approvalOver),
    companyApprovalOver: row.companyApprovalOver === null || row.companyApprovalOver === undefined ? null : Number(row.companyApprovalOver),
    address: opened.address,
    expiresAt: opened.expiresAt,
  };
}

/** The session, or 401; with a right, 403 `B2B_ROLE_REFUSED` when the role lacks it (a viewer cannot order). */
export async function requireB2bSession(key: B2bKey, right?: B2bRight, now = new Date()): Promise<B2bSession> {
  const session = await resolveB2bSession(key, now);
  if (!session) throw new B2bSessionError();
  if (right && !roleCan(session.role, right)) {
    const words = right === "order" ? "Your access to this business is for viewing only: ask an approver for ordering access" : right === "approve" ? "Only approvers can do this" : "You cannot see this";
    throw new B2bRoleRefusedError(words);
  }
  return session;
}

/** A refusal the pages word themselves: the role, as a code. */
export class B2bRoleRefusedError extends ApiError {
  constructor(message: string) {
    super(message, 403, "B2B_ROLE_REFUSED");
    this.name = "B2bRoleRefusedError";
  }
}
