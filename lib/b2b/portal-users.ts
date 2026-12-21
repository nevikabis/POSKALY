import { and, asc, eq, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { withTransaction } from "@/lib/pg/transaction";
import { customerCompanyProfiles, customerContacts, customers, portalUsers, type PortalUserRole, type PortalUserStatus } from "@/lib/pg/schema";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { audit } from "../audit";
import { appBaseUrl } from "../app-url";
import { brandedEmailHtml } from "../email/email-layout";
import { sendEmail } from "../email/email";
import { buildLocalePath, resolveLocaleRouting } from "../i18n/locale-prefix";
import { isValidId } from "../ids";
import { notificationTranslator } from "../notifications/notification-text";
import { getSettingsLean } from "../settings/settings-store";
import type { ISettingsData } from "../settings/settings-types";
import { SMS_AUTH_CODE_CATEGORY, sendSms } from "../sms/sms";
import { smsDestinationProblem } from "../sms/sms-guard";
import { noApproverWarning } from "./b2b-rules";
import type { B2bActor } from "./contacts";

/**
 * CG3 W3-T10 (COM-B2): who at a company may sign in to the B2B portal, and as what. Staff with `b2b.manage` invite a
 * contact, change a role or the buyer's limit, resend an invitation, turn a user off or on. There is no password: the
 * contact signs in with a code sent to their email or phone (b2b-sign-in.ts). Turning a user off, or changing their
 * role, moves `token_version`, so every session of theirs ends at its next call.
 */

export interface PortalUserView {
  id: string;
  customerId: string;
  contactId: string;
  contactName: string;
  email: string | null;
  phone: string | null;
  role: PortalUserRole;
  status: PortalUserStatus;
  /** The buyer's own limit; null: the company default. */
  approvalOver: number | null;
  lastSignInAt: string | null;
  invitedAt: string;
}

export interface PortalUsersView {
  items: PortalUserView[];
  companyApprovalOver: number | null;
  /** Buyers whose orders could wait and no approver to answer them (the banner). */
  noApprover: boolean;
}

export interface InviteInput {
  contactId: string;
  role: PortalUserRole;
  approvalOver?: number | null;
  /** How the invitation goes; default the contact's email, else their phone. */
  channel?: "email" | "sms";
}

function idOf(value: unknown, what: string): string {
  if (typeof value !== "string" || !isValidId(value)) throw new NotFoundError(what);
  return value.toLowerCase();
}

function cleanRole(role: unknown): PortalUserRole {
  if (role !== "buyer" && role !== "approver" && role !== "viewer") throw new ValidationError({ role: ["Buyer, approver or viewer"] });
  return role;
}

function cleanLimit(role: PortalUserRole, value: unknown): number | null {
  if (value === null || value === undefined || role !== "buyer") return null;
  const limit = Number(value);
  if (!Number.isFinite(limit) || limit < 0) throw new ValidationError({ approvalOver: ["An amount of 0 or more"] });
  return Math.round(limit * 10_000) / 10_000;
}

export async function listPortalUsers(customerIdRaw: string): Promise<PortalUsersView> {
  const customerId = idOf(customerIdRaw, "Customer");
  const db = getDb();
  const rows = await db
    .select({ user: portalUsers, name: customerContacts.name, email: customerContacts.email, phone: customerContacts.phone })
    .from(portalUsers)
    .innerJoin(customerContacts, eq(customerContacts._id, portalUsers.contactId))
    .where(eq(portalUsers.customerId, customerId))
    .orderBy(asc(customerContacts.name), asc(portalUsers._id));
  const [profile] = await db.select({ over: customerCompanyProfiles.orderApprovalOver }).from(customerCompanyProfiles).where(eq(customerCompanyProfiles.customerId, customerId)).limit(1);
  const companyApprovalOver = profile?.over === null || profile?.over === undefined ? null : Number(profile.over);
  const items = rows.map(({ user, name, email, phone }) => ({
    id: user._id,
    customerId: user.customerId,
    contactId: user.contactId,
    contactName: name,
    email,
    phone,
    role: user.role,
    status: user.status,
    approvalOver: user.approvalOver === null || user.approvalOver === undefined ? null : Number(user.approvalOver),
    lastSignInAt: user.lastSignInAt ? user.lastSignInAt.toISOString() : null,
    invitedAt: user.invitedAt.toISOString(),
  }));
  return { items, companyApprovalOver, noApprover: noApproverWarning(items, companyApprovalOver) };
}

async function sendInvitation(input: { contact: { name: string; email: string | null; phone: string | null }; channel: "email" | "sms"; company: string; settings: ISettingsData }): Promise<boolean> {
  const { contact, channel, company, settings } = input;
  const t = notificationTranslator(settings.general?.defaultLanguage ?? null);
  const store = String(settings.general?.storeName || "").trim() || "the shop";
  const routing = resolveLocaleRouting(settings.general);
  const url = `${appBaseUrl()}${buildLocalePath(routing.storeDefault, "/b2b", routing.storeDefault)}`;
  if (channel === "sms") {
    if (!contact.phone || smsDestinationProblem(contact.phone, settings)) return false;
    const result = await sendSms({
      to: contact.phone,
      body: t("cg3B2b.invite.sms", "{store} invited you to order for {company}. Sign in with a code at {url}", { store, company, url }),
      category: SMS_AUTH_CODE_CATEGORY,
      maxAttempts: 1,
      settings,
    });
    return result.status !== "failed";
  }
  if (!contact.email) return false;
  const subject = t("cg3B2b.invite.subject", "{store} invited you to order online", { store });
  const lines = [
    t("cg3B2b.invite.greeting", "Hello {name},", { name: contact.name }),
    t("cg3B2b.invite.body", "{store} has given you access to order for {company}. Open the page below and ask for a sign-in code: there is no password.", { store, company }),
  ];
  await sendEmail({
    to: contact.email,
    subject,
    html: brandedEmailHtml({ settings: settings as Parameters<typeof brandedEmailHtml>[0]["settings"], t, title: subject, paragraphs: lines, action: { label: t("cg3B2b.invite.action", "Open the ordering page"), url } }),
    text: `${lines.join("\n\n")}\n\n${url}`,
    category: "b2b-invite",
    maxAttempts: 1,
    settings,
  });
  return true;
}

export async function invitePortalUser(customerIdRaw: string, input: InviteInput, actor: B2bActor): Promise<PortalUserView> {
  const customerId = idOf(customerIdRaw, "Customer");
  const contactId = idOf(input?.contactId, "Contact");
  const role = cleanRole(input.role);
  const approvalOver = cleanLimit(role, input.approvalOver);
  const settings = await getSettingsLean();
  const made = await withTransaction("b2b.portalUser.invite", async (tx) => {
    const [row] = await tx
      .select({ contact: customerContacts, company: customers.name, accountType: customers.accountType })
      .from(customerContacts)
      .innerJoin(customers, eq(customers._id, customerContacts.customerId))
      .where(and(eq(customerContacts._id, contactId), eq(customerContacts.customerId, customerId)))
      .limit(1);
    if (!row) throw new NotFoundError("Contact");
    if (row.accountType !== "company") throw new ConflictError("Make the customer a company account first");
    if (!row.contact.isActive) throw new ConflictError("Turn the contact on first");
    const channel = input.channel ?? (row.contact.email ? "email" : "sms");
    if ((channel === "email" && !row.contact.email) || (channel === "sms" && !row.contact.phone)) throw new ValidationError({ channel: [channel === "email" ? "This contact has no email address" : "This contact has no mobile number"] });
    const [existing] = await tx.select({ id: portalUsers._id }).from(portalUsers).where(eq(portalUsers.contactId, contactId)).limit(1);
    if (existing) throw new ConflictError("This contact already has portal access: change it from the list");
    const [user] = await tx.insert(portalUsers).values({ customerId, contactId, role, approvalOver, status: "invited", inviteChannel: channel }).returning();
    await audit(actor.audit, { action: "CREATE", resource: "customer", resourceId: customerId, resourceName: row.company, changes: { summary: `${row.contact.name} invited to order for ${row.company} as ${role}` } }, { tx });
    return { user: user!, contact: row.contact, company: row.company, channel };
  });
  // After the commit: a failed email never undoes the access; "Resend invite" tries again.
  await sendInvitation({ contact: made.contact, channel: made.channel, company: made.company, settings }).catch((error: unknown) => console.error("A B2B invitation could not be sent:", error instanceof Error ? error.message : error));
  return viewOf(made.user, made.contact);
}

function viewOf(user: typeof portalUsers.$inferSelect, contact: Pick<typeof customerContacts.$inferSelect, "name" | "email" | "phone">): PortalUserView {
  return {
    id: user._id,
    customerId: user.customerId,
    contactId: user.contactId,
    contactName: contact.name,
    email: contact.email,
    phone: contact.phone,
    role: user.role,
    status: user.status,
    approvalOver: user.approvalOver === null || user.approvalOver === undefined ? null : Number(user.approvalOver),
    lastSignInAt: user.lastSignInAt ? user.lastSignInAt.toISOString() : null,
    invitedAt: user.invitedAt.toISOString(),
  };
}

/** Change the role or the buyer's limit. Ends the user's sessions (their rights changed). */
export async function changePortalUser(userIdRaw: string, input: { role?: PortalUserRole; approvalOver?: number | null }, actor: B2bActor): Promise<PortalUserView> {
  const id = idOf(userIdRaw, "Portal user");
  return withTransaction("b2b.portalUser.change", async (tx) => {
    const [before] = await tx.select().from(portalUsers).where(eq(portalUsers._id, id)).limit(1).for("update");
    if (!before) throw new NotFoundError("Portal user");
    const role = input.role === undefined ? before.role : cleanRole(input.role);
    const approvalOver = role !== "buyer" ? null : input.approvalOver === undefined ? (before.approvalOver === null ? null : Number(before.approvalOver)) : cleanLimit(role, input.approvalOver);
    const [after] = await tx
      .update(portalUsers)
      .set({ role, approvalOver, tokenVersion: sql`${portalUsers.tokenVersion} + 1`, updatedAt: new Date() })
      .where(eq(portalUsers._id, id))
      .returning();
    const [contact] = await tx.select({ name: customerContacts.name, email: customerContacts.email, phone: customerContacts.phone }).from(customerContacts).where(eq(customerContacts._id, before.contactId)).limit(1);
    await audit(actor.audit, { action: "UPDATE", resource: "customer", resourceId: before.customerId, resourceName: contact?.name ?? "Contact", changes: { before: { role: before.role }, after: { role }, summary: `${contact?.name ?? "A contact"} is now a ${role} in the B2B portal` } }, { tx });
    return viewOf(after!, contact ?? { name: "", email: null, phone: null });
  });
}

/** Turn a user off (sessions end) or on again (back to `invited` until they sign in). */
export async function setPortalUserActive(userIdRaw: string, active: boolean, actor: B2bActor): Promise<PortalUserView> {
  const id = idOf(userIdRaw, "Portal user");
  return withTransaction("b2b.portalUser.active", async (tx) => {
    const [before] = await tx.select().from(portalUsers).where(eq(portalUsers._id, id)).limit(1).for("update");
    if (!before) throw new NotFoundError("Portal user");
    const [contact] = await tx.select().from(customerContacts).where(eq(customerContacts._id, before.contactId)).limit(1);
    if (!contact) throw new NotFoundError("Contact");
    if (active && !contact.isActive) throw new ConflictError("Turn the contact on first");
    const status: PortalUserStatus = active ? (before.lastSignInAt ? "active" : "invited") : "off";
    if (before.status === status) return viewOf(before, contact);
    const [after] = await tx.update(portalUsers).set({ status, tokenVersion: sql`${portalUsers.tokenVersion} + 1`, updatedAt: new Date() }).where(eq(portalUsers._id, id)).returning();
    await audit(actor.audit, { action: "UPDATE", resource: "customer", resourceId: before.customerId, resourceName: contact.name, changes: { summary: `${contact.name}'s B2B portal access turned ${active ? "on" : "off"}` } }, { tx });
    return viewOf(after!, contact);
  });
}

/** Sends the invitation again by the same channel (or another one the contact has). */
export async function resendInvitation(userIdRaw: string, actor: B2bActor, channel?: "email" | "sms"): Promise<{ sent: boolean }> {
  const id = idOf(userIdRaw, "Portal user");
  const [row] = await getDb()
    .select({ user: portalUsers, contact: customerContacts, company: customers.name })
    .from(portalUsers)
    .innerJoin(customerContacts, eq(customerContacts._id, portalUsers.contactId))
    .innerJoin(customers, eq(customers._id, portalUsers.customerId))
    .where(and(eq(portalUsers._id, id), ne(portalUsers.status, "off")))
    .limit(1);
  if (!row) throw new NotFoundError("Portal user");
  const settings = await getSettingsLean();
  const via = channel ?? (row.user.inviteChannel === "sms" ? "sms" : "email");
  const sent = await sendInvitation({ contact: row.contact, channel: via, company: row.company, settings });
  await audit(actor.audit, { action: "UPDATE", resource: "customer", resourceId: row.user.customerId, resourceName: row.company, changes: { summary: `Invitation to ${row.contact.name} sent again` } });
  return { sent };
}
