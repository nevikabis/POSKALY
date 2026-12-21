import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
const getEnv = (name: string): string | undefined => process.env[name];
import { getDb } from "@/lib/pg/client";
import { customerPortalCodes, portalUsers } from "@/lib/pg/schema";
import { requireTenantId } from "@/lib/port-shims/tenancy";
import { ApiError, RateLimitError, ValidationError } from "../api/errors";
import { audit, createSystemAuditContext, type AuditContext } from "../audit";
import { normalizeTypedCode } from "../auth/phone-otp";
import { brandedEmailHtml } from "../email/email-layout";
import { sendEmail } from "../email/email";
import { notificationTranslator } from "../notifications/notification-text";
import { checkRateLimit } from "../rate-limit";
import { getSettingsLean } from "../settings/settings-store";
import type { ISettingsData } from "../settings/settings-types";
import { SMS_AUTH_CODE_CATEGORY, sendSms } from "../sms/sms";
import { smsDestinationProblem, takeAuthSmsAllowance } from "../sms/sms-guard";
import { PORTAL_CODE_LIFETIME_MS, PORTAL_CODE_MAX_ATTEMPTS, PORTAL_CODE_RESEND_AFTER_MS, PORTAL_CODES_PER_HOUR, PORTAL_SIGN_IN_LIMITS, PortalCodeInvalidError, portalAddressOf, type PortalAddress, type PortalCodeAnswer } from "@/lib/port-shims/portal-sign-in";
import { accountsOfAddress, openedSession, type B2bAccountChoice, type B2bKey } from "./b2b-session";
import { B2B_SESSION_HOURS, createB2bSessionToken } from "./b2b-token";

/**
 * CG3 W3-T10 (COM-B3): a B2B buyer signs in with a one-time code sent to the contact's email or phone, the same way a
 * customer signs in to their page (customers/portal-sign-in.ts: same limits, same answer for anyone, a code of six digits
 * for ten minutes, five tries, kept only as an HMAC), but:
 *
 * - the address is looked up among the company contacts that have a portal user (not among customers);
 * - the codes live in the same table with their own HMAC namespace (`b2b-address`, `b2b-code`), so a code asked for here
 *   never opens a customer page and the reverse;
 * - a person who is a contact of two companies signs in once and then chooses an account (`chooseB2bAccount`; the
 *   session names the person by the address, the account in use by the portal user).
 */

const HOUR_MS = 60 * 60_000;

function secret(): string {
  const key = getEnv("BETTER_AUTH_SECRET");
  if (!key) throw new ApiError("Sign-in is not set up on this server", 503, "PORTAL_LINKS_UNAVAILABLE");
  return key;
}

export function b2bAddressHash(tenantId: number, address: PortalAddress): string {
  return createHmac("sha256", secret()).update(`b2b-address:${tenantId}:${address.channel}:${address.value}`).digest("hex");
}

function codeHash(tenantId: number, addressHash: string, code: string): string {
  return createHmac("sha256", secret()).update(`b2b-code:${tenantId}:${addressHash}:${code}`).digest("hex");
}

async function limited(identifier: string, limit: { windowMs: number; max: number }): Promise<void> {
  const result = await checkRateLimit(identifier, limit);
  if (!result.allowed) throw new RateLimitError("Too many tries. Please wait and try again.", result.resetIn);
}

// ── Delivery (after the answer, so a known address answers as fast as an unknown one) ─────────────────────────────

export interface B2bCodeDelivery {
  channel: PortalAddress["channel"];
  to: string;
  code: string;
}

type CodeSink = (delivery: B2bCodeDelivery) => void;
let codeSink: CodeSink | null = null;

/** Tests: the codes go to the sink instead of the business's senders. */
export function captureB2bCodes(sink: CodeSink | null): void {
  codeSink = sink;
}

const pending = new Set<Promise<void>>();

export async function b2bCodeDeliveriesSettled(): Promise<void> {
  await Promise.all([...pending]);
}

function deliverLater(run: () => Promise<void>): void {
  const task: Promise<void> = new Promise<void>((resolve) => setImmediate(resolve))
    .then(run)
    .catch((error: unknown) => console.error("A B2B sign-in code could not be sent:", error instanceof Error ? error.message : error))
    .finally(() => pending.delete(task));
  pending.add(task);
}

async function deliverCode(delivery: B2bCodeDelivery, settings: ISettingsData): Promise<void> {
  if (codeSink) {
    codeSink(delivery);
    return;
  }
  const t = notificationTranslator(settings.general?.defaultLanguage ?? null);
  const store = String(settings.general?.storeName || "").trim() || "the shop";
  const minutes = PORTAL_CODE_LIFETIME_MS / 60_000;
  if (delivery.channel === "sms") {
    if (smsDestinationProblem(delivery.to, settings)) return;
    if (!(await takeAuthSmsAllowance(settings))) return;
    const result = await sendSms({
      to: delivery.to,
      body: t("cg3B2b.signIn.codeSms", "{code} is your code for ordering from {store}. It works for {minutes} minutes. Do not share it.", { code: delivery.code, store, minutes }),
      category: SMS_AUTH_CODE_CATEGORY,
      maxAttempts: 1,
      redactBodyAs: "B2B portal sign-in code (hidden)",
      settings,
    });
    if (result.status === "failed") console.warn(`A B2B sign-in code could not be texted: ${result.error ?? "unknown"}`);
    return;
  }
  const subject = t("cg3B2b.signIn.codeEmailSubject", "Your code for {store}", { store });
  const lines = [
    t("cg3B2b.signIn.codeEmailBody", "Your code to sign in and order from {store} is {code}. It works for {minutes} minutes.", { store, code: delivery.code, minutes }),
    t("cg3B2b.signIn.codeEmailIgnore", "If you did not ask for it, ignore this email: nobody can sign in without the code."),
  ];
  await sendEmail({
    to: delivery.to,
    subject,
    html: brandedEmailHtml({ settings: settings as Parameters<typeof brandedEmailHtml>[0]["settings"], t, title: subject, paragraphs: lines }),
    text: lines.join("\n\n"),
    category: "b2b-sign-in",
    maxAttempts: 1,
    settings,
  });
}

// ── Asking for a code ────────────────────────────────────────────────────────

/** A code for the number or address typed. The same answer whoever's it is; only a contact with a portal user gets it. */
export async function requestB2bCode(input: { address: unknown; ip?: string | null; now?: Date }): Promise<PortalCodeAnswer> {
  const now = input.now ?? new Date();
  const settings = await getSettingsLean();
  const address = portalAddressOf(input.address, settings);
  if (!address) throw new ValidationError({ address: ["Type your mobile number or your email address"] });
  if (input.ip) await limited(`b2b-code:ip:${input.ip}`, PORTAL_SIGN_IN_LIMITS.codesPerIp);

  const tenantId = requireTenantId();
  const hash = b2bAddressHash(tenantId, address);
  const db = getDb();
  const recent = await db
    .select({ createdAt: customerPortalCodes.createdAt })
    .from(customerPortalCodes)
    .where(and(eq(customerPortalCodes.addressHash, hash), gt(customerPortalCodes.createdAt, new Date(now.getTime() - HOUR_MS))))
    .orderBy(desc(customerPortalCodes.createdAt))
    .limit(PORTAL_CODES_PER_HOUR);
  if (recent.length >= PORTAL_CODES_PER_HOUR) {
    const oldest = recent[recent.length - 1]!.createdAt.getTime();
    throw new RateLimitError("Too many codes for this number or address. Please wait and try again.", Math.max(1, Math.ceil((oldest + HOUR_MS - now.getTime()) / 1000)));
  }
  const last = recent[0];
  if (last && now.getTime() - last.createdAt.getTime() < PORTAL_CODE_RESEND_AFTER_MS) {
    throw new RateLimitError("A code is on its way. Wait a minute before asking for another.", Math.max(1, Math.ceil((PORTAL_CODE_RESEND_AFTER_MS - (now.getTime() - last.createdAt.getTime())) / 1000)));
  }

  await db.update(customerPortalCodes).set({ consumedAt: now, updatedAt: now }).where(and(eq(customerPortalCodes.addressHash, hash), isNull(customerPortalCodes.consumedAt)));
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await db.insert(customerPortalCodes).values({
    channel: address.channel,
    addressHash: hash,
    codeHash: codeHash(tenantId, hash, code),
    maxAttempts: PORTAL_CODE_MAX_ATTEMPTS,
    expiresAt: new Date(now.getTime() + PORTAL_CODE_LIFETIME_MS),
    createdAt: now,
    updatedAt: now,
  });

  if ((await accountsOfAddress(address)).length > 0) deliverLater(() => deliverCode({ channel: address.channel, to: address.value, code }, settings));
  return { channel: address.channel, resendAfterSeconds: PORTAL_CODE_RESEND_AFTER_MS / 1000, expiresInSeconds: PORTAL_CODE_LIFETIME_MS / 1000 };
}

// ── Signing in ───────────────────────────────────────────────────────────────

export interface B2bSignInResult {
  token: string;
  expiresAt: Date;
  /** The account in use; null when the person has to choose among `accounts`. */
  portalUserId: string | null;
  accounts: B2bAccountChoice[];
}

async function tokenFor(address: PortalAddress, accounts: B2bAccountChoice[], chosenId: string | null, now: Date): Promise<{ token: string; expiresAt: Date; portalUserId: string | null }> {
  const portalUserId = chosenId ?? (accounts.length === 1 ? accounts[0]!.portalUserId : null);
  let version = 0;
  if (portalUserId) {
    const [row] = await getDb().select({ version: portalUsers.tokenVersion }).from(portalUsers).where(eq(portalUsers._id, portalUserId)).limit(1);
    version = row?.version ?? 0;
  }
  const token = createB2bSessionToken({ tenantId: requireTenantId(), address, portalUserId, version }, now);
  if (!token) throw new ApiError("Sign-in is not set up on this server", 503, "PORTAL_LINKS_UNAVAILABLE");
  return { token, expiresAt: new Date(now.getTime() + B2B_SESSION_HOURS * 3600_000), portalUserId };
}

async function markSignedIn(portalUserId: string, accounts: B2bAccountChoice[], address: PortalAddress, now: Date, context?: AuditContext): Promise<void> {
  await getDb()
    .update(portalUsers)
    .set({ status: "active", lastSignInAt: now, updatedAt: now })
    .where(eq(portalUsers._id, portalUserId));
  const account = accounts.find((item) => item.portalUserId === portalUserId);
  if (!account) return;
  await audit(context ?? createSystemAuditContext(), {
    action: "LOGIN",
    resource: "customer",
    resourceId: account.customerId,
    resourceName: account.companyName,
    changes: { summary: `${account.contactName} signed in to the B2B portal of ${account.companyName} with a code by ${address.channel === "sms" ? "text" : "email"}` },
    metadata: { via: "b2b_portal", channel: address.channel, role: account.role },
  });
}

/**
 * Spends the address's live code when `code` is it and opens the session. Every try counts, right or wrong; every refusal
 * is the one PORTAL_CODE_INVALID, including an address that no contact holds.
 */
export async function verifyB2bCode(input: { address: unknown; code: unknown; ip?: string | null; now?: Date; audit?: AuditContext }): Promise<B2bSignInResult> {
  const now = input.now ?? new Date();
  const settings = await getSettingsLean();
  if (input.ip) await limited(`b2b-sign-in:ip:${input.ip}`, PORTAL_SIGN_IN_LIMITS.triesPerIp);
  const address = portalAddressOf(input.address, settings);
  const typed = normalizeTypedCode(typeof input.code === "string" ? input.code : "");
  if (!address || !/^\d{6}$/.test(typed)) throw new PortalCodeInvalidError();

  const tenantId = requireTenantId();
  const hash = b2bAddressHash(tenantId, address);
  const db = getDb();
  const live = and(
    eq(customerPortalCodes.addressHash, hash),
    isNull(customerPortalCodes.consumedAt),
    gt(customerPortalCodes.expiresAt, now),
    lt(customerPortalCodes.attempts, customerPortalCodes.maxAttempts),
  );
  const [counted] = await db
    .update(customerPortalCodes)
    .set({ attempts: sql`${customerPortalCodes.attempts} + 1`, updatedAt: now })
    .where(and(eq(customerPortalCodes._id, sql`(${db.select({ id: customerPortalCodes._id }).from(customerPortalCodes).where(live).orderBy(desc(customerPortalCodes.createdAt)).limit(1)})`), live))
    .returning({ id: customerPortalCodes._id, codeHash: customerPortalCodes.codeHash });
  if (!counted) throw new PortalCodeInvalidError();
  const expected = Buffer.from(counted.codeHash, "hex");
  const given = Buffer.from(codeHash(tenantId, hash, typed), "hex");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw new PortalCodeInvalidError();
  const spent = await db
    .update(customerPortalCodes)
    .set({ consumedAt: now, updatedAt: now })
    .where(and(eq(customerPortalCodes._id, counted.id), isNull(customerPortalCodes.consumedAt)))
    .returning({ id: customerPortalCodes._id });
  if (spent.length !== 1) throw new PortalCodeInvalidError();

  const accounts = await accountsOfAddress(address);
  if (accounts.length === 0) throw new PortalCodeInvalidError();
  const opened = await tokenFor(address, accounts, null, now);
  if (opened.portalUserId) await markSignedIn(opened.portalUserId, accounts, address, now, input.audit);
  return { ...opened, accounts };
}

/** The accounts the signed-in person may use (for "Choose an account" and "Switch account"). */
export async function b2bAccounts(key: B2bKey, now = new Date()): Promise<{ accounts: B2bAccountChoice[]; current: string | null } | null> {
  const opened = openedSession(key, now);
  if (!opened) return null;
  const accounts = await accountsOfAddress(opened.address);
  if (accounts.length === 0) return null;
  const current = opened.portalUserId && accounts.some((item) => item.portalUserId === opened.portalUserId) ? opened.portalUserId : null;
  return { accounts, current };
}

/** Picks the account in use among the person's own; a new session names it. */
export async function chooseB2bAccount(key: B2bKey, portalUserId: string, options: { now?: Date; audit?: AuditContext } = {}): Promise<B2bSignInResult> {
  const now = options.now ?? new Date();
  const opened = openedSession(key, now);
  if (!opened) throw new PortalCodeInvalidError();
  const accounts = await accountsOfAddress(opened.address);
  if (!accounts.some((item) => item.portalUserId === portalUserId)) throw new PortalCodeInvalidError();
  const next = await tokenFor(opened.address, accounts, portalUserId, now);
  await markSignedIn(portalUserId, accounts, opened.address, now, options.audit);
  return { ...next, accounts };
}
