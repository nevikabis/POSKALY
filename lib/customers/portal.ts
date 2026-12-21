import "server-only";

import { and, desc, eq, gt, isNull, ne, or, sql } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { isValidLocale, type Locale } from "@/config/i18n.config";
import { NotFoundError, ServiceUnavailableError, ValidationError } from "@/lib/api/errors";
import { audit, createSystemAuditContext, type AuditContext } from "@/lib/audit";
import { customerStatementDocument } from "@/lib/accounting/statements/party-documents";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { documentContext } from "@/lib/accounting/statements/statement-request";
import type { PortalAnswer, PortalSale } from "@/lib/customers/feedback-values";
import { setMarketingConsent } from "@/lib/customers/marketing-consent";
import { readPortalToken } from "@/lib/customers/portal-token";
import { printHtmlToPdf, PdfUnavailableError } from "@/lib/exports/chrome-pdf";
import { reportHtml } from "@/lib/exports/report-html";
import { safeFilename } from "@/lib/exports/report-document";
import { resolveLocaleRouting } from "@/lib/i18n/locale-prefix";
import { isValidId } from "@/lib/ids";
import { loyaltySummary } from "@/lib/loyalty/loyalty";
import type { ConsentChannel } from "@/lib/marketing/marketing-values";
import { notificationTranslator } from "@/lib/notifications/notification-text";
import { getDb } from "@/lib/pg/client";
import { customers, sales, storeCreditTransactions } from "@/lib/pg/schema";
import { runTransaction } from "@/lib/pg/transaction";
import { receiptPdf, receiptTemplateOf, receiptTenderLabel } from "@/lib/pos/pos-receipt-delivery";
import { customerStatement, receivablesAging } from "@/lib/receivables/statements";
import { saleDetail } from "@/lib/sales/sale-read";
import { readSale } from "@/lib/sales/sale-record";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The customer's own page (docs/CRM_PLAN.md D8, P45), opened signed out from
 * the link a receipt or a message carries (`/c/<token>`,
 * lib/customers/portal-token.ts):
 *
 * - **What it shows:** their name, tier, points and the day they expire,
 *   what they owe and the sales still owing, the statement as a PDF, their
 *   last 20 receipts (each a PDF), and their store credit with each lot's
 *   last day. **No gift card:** a card is its holder's, not the customer's.
 * - **What it changes:** only whether they get offers, on each channel, and
 *   the language their messages come in. Consent is written through
 *   `setMarketingConsent`, as the customer's own word: until a source of its
 *   own is added (CRM_PLAN §13.13 X2-C, owner's choice 2026-11-07) it is
 *   recorded as `unsubscribe_link`, and the activity log says it came from
 *   their page.
 * - **When it opens:** for a link no older than 90 days, of the customer's
 *   current `portal_token_version`, for a customer not archived. "Revoke old
 *   links" (`revokePortalLinks`) raises the version: every link sent before
 *   opens as nothing.
 *
 * What a page shows is the whole business's, as a statement emailed to them
 * is: the customer's own figures are not a branch's.
 */

/** Receipts on the page (P45). */
export const PORTAL_RECEIPTS = 20;

const EVERYWHERE = { locationIds: null, registerIds: null };
const SYSTEM_VIEWER = { userId: "system", name: "System", scope: EVERYWHERE, permissions: [] as string[] };

/** The customer a link opens, or null: no link, out of date, revoked, or the customer archived. */
async function customerOf(token: string, now: Date) {
  const target = readPortalToken(token, now);
  if (!target) return null;
  const [row] = await getDb()
    .select({
      id: customers._id,
      name: customers.name,
      phone: customers.phone,
      email: customers.email,
      language: customers.language,
      isActive: customers.isActive,
      version: customers.portalTokenVersion,
      smsConsent: customers.smsConsent,
      emailConsent: customers.emailConsent,
      storeCredit: customers.balanceStoreCredit,
    })
    .from(customers)
    .where(eq(customers._id, target.customerId))
    .limit(1);
  if (!row || !row.isActive || row.version !== target.version) return null;
  return { ...row, expiresAt: target.expiresAt };
}

function saleView(row: { id: string; number: string; soldAt: Date; total: unknown; due: unknown; currency: string; status: string }): PortalSale {
  return {
    id: row.id,
    number: row.number,
    soldAt: row.soldAt.toISOString(),
    total: Number(row.total ?? 0),
    due: Number(row.due ?? 0),
    currency: row.currency,
    status: row.status,
  };
}

const SALE_COLUMNS = {
  id: sales._id,
  number: sales.number,
  soldAt: sales.soldAt,
  total: sales.total,
  due: sales.due,
  currency: sales.currency,
  status: sales.status,
};

/** Everything the page shows for a link, changing nothing. */
export async function portalView(token: string, now = new Date()): Promise<PortalAnswer> {
  const customer = await customerOf(token, now);
  if (!customer) return { valid: false };
  const settings = await getSettingsLean();
  const currency = String(settings.general?.defaultCurrency || "USD").toUpperCase();
  const mine = and(eq(sales.customerId, customer.id), ne(sales.status, "voided"));
  const [loyalty, aging, owing, receipts, lots] = await Promise.all([
    loyaltySummary(customer.id, { settings }),
    receivablesAging(SYSTEM_VIEWER, { customerId: customer.id }),
    getDb()
      .select(SALE_COLUMNS)
      .from(sales)
      .where(and(mine, gt(sales.due, sql`0`)))
      .orderBy(sales.soldAt, sales._id)
      .limit(100),
    getDb().select(SALE_COLUMNS).from(sales).where(mine).orderBy(desc(sales.soldAt), desc(sales._id)).limit(PORTAL_RECEIPTS),
    getDb()
      .select({ remaining: storeCreditTransactions.remaining, currency: storeCreditTransactions.currency, expiresAt: storeCreditTransactions.expiresAt })
      .from(storeCreditTransactions)
      .where(
        and(
          eq(storeCreditTransactions.customerId, customer.id),
          eq(storeCreditTransactions.type, "issue"),
          gt(storeCreditTransactions.remaining, 0),
          or(isNull(storeCreditTransactions.expiresAt), gt(storeCreditTransactions.expiresAt, now)),
        ),
      )
      .orderBy(storeCreditTransactions.expiresAt, storeCreditTransactions._id),
  ]);
  return {
    valid: true,
    expiresAt: customer.expiresAt.toISOString(),
    customer: { name: customer.name, language: customer.language ?? null },
    currency,
    loyalty: loyalty.enabled ? { balance: loyalty.balance, value: loyalty.value, tier: loyalty.tier?.name ?? null, expiresAt: loyalty.expiresAt } : null,
    due: { amount: Math.max(0, aging.rows[0]?.net ?? 0), sales: owing.map(saleView) },
    storeCredit: {
      balance: Number(customer.storeCredit ?? 0),
      lots: lots.map((lot) => ({ remaining: Number(lot.remaining ?? 0), currency: lot.currency, expiresAt: lot.expiresAt ? lot.expiresAt.toISOString() : null })),
    },
    receipts: receipts.map(saleView),
    consent: {
      sms: { state: customer.smsConsent, hasAddress: Boolean(customer.phone) },
      email: { state: customer.emailConsent, hasAddress: Boolean(customer.email) },
    },
    languages: resolveLocaleRouting(settings.general).enabled,
  };
}

function viaPortal(request?: NextRequest): AuditContext {
  return { ...createSystemAuditContext(), ...(request ? { request } : {}) };
}

/** "Send me offers" or "No more offers" on one channel, from the customer's own page. */
export async function portalSetConsent(
  token: string,
  input: { channel: ConsentChannel; to: "subscribed" | "unsubscribed" },
  request?: NextRequest,
  now = new Date(),
): Promise<PortalAnswer> {
  const customer = await customerOf(token, now);
  if (!customer) return { valid: false };
  if (input.channel !== "sms" && input.channel !== "email") throw new ValidationError({ channel: ["SMS or email"] });
  if (input.to !== "subscribed" && input.to !== "unsubscribed") throw new ValidationError({ to: ["Subscribed or unsubscribed"] });
  let result;
  try {
    result = await runTransaction("customers.portal.consent", (tx) =>
      setMarketingConsent(tx, { customerId: customer.id, channel: input.channel, to: input.to, source: "unsubscribe_link" }),
    );
  } catch (error) {
    // A number or address marked not working, or none on file: the page shows where they stand.
    if (error instanceof ValidationError) return portalView(token, now);
    throw error;
  }
  if (result.changed) {
    const label = input.channel === "sms" ? "SMS" : "email";
    await audit(viaPortal(request), {
      action: "UPDATE",
      resource: "customer",
      resourceId: customer.id,
      resourceName: customer.name,
      changes: {
        summary:
          input.to === "unsubscribed"
            ? `${customer.name} stopped offers by ${label} on their own page`
            : `${customer.name} agreed to offers by ${label} on their own page`,
        before: { [`${input.channel}Consent`]: result.from },
        after: { [`${input.channel}Consent`]: result.to },
      },
      metadata: { kind: "marketing_consent", channel: input.channel, source: "unsubscribe_link", via: "portal" },
    });
  }
  return portalView(token, now);
}

/** The language the customer's messages come in, from their own page: one the business serves. */
export async function portalSetLanguage(token: string, language: string, request?: NextRequest, now = new Date()): Promise<PortalAnswer> {
  const customer = await customerOf(token, now);
  if (!customer) return { valid: false };
  const settings = await getSettingsLean();
  if (!isValidLocale(language) || !resolveLocaleRouting(settings.general).enabled.includes(language)) {
    throw new ValidationError({ language: ["Choose one of the languages offered"] });
  }
  if (customer.language !== language) {
    await getDb().update(customers).set({ language, updatedAt: now }).where(eq(customers._id, customer.id));
    await audit(viaPortal(request), {
      action: "UPDATE",
      resource: "customer",
      resourceId: customer.id,
      resourceName: customer.name,
      changes: {
        summary: `${customer.name} chose ${language} for their messages on their own page`,
        before: { language: customer.language ?? null },
        after: { language },
      },
      metadata: { kind: "customer_language", via: "portal" },
    });
  }
  return portalView(token, now);
}

/** A file the page offers: its name and bytes. */
export interface PortalFile {
  filename: string;
  pdf: Buffer;
}

function readerLocale(language: string | null, fallback: unknown): Locale {
  if (language && isValidLocale(language)) return language;
  const business = String(fallback ?? "");
  return isValidLocale(business) ? business : "en";
}

/** The customer's statement, from their first document to today, as a PDF; null for a link that opens nothing. */
export async function portalStatementPdf(token: string, now = new Date()): Promise<PortalFile | null> {
  const customer = await customerOf(token, now);
  if (!customer) return null;
  const settings = await getSettingsLean();
  const statement = await customerStatement(customer.id, SYSTEM_VIEWER, {});
  const doc = customerStatementDocument(
    statement,
    await documentContext(readerLocale(customer.language, settings.general?.defaultLanguage), EVERYWHERE, null, await statementContext(now), now),
  );
  try {
    const pdf = await printHtmlToPdf(reportHtml(doc), { direction: doc.direction, footerText: [doc.business, doc.title].filter(Boolean).join(" · ") });
    return { filename: `${safeFilename(doc.filename)}.pdf`, pdf };
  } catch (error) {
    if (error instanceof PdfUnavailableError) throw new ServiceUnavailableError(error.message, undefined, "PDF_UNAVAILABLE");
    throw error;
  }
}

/** One of the customer's receipts as a PDF; null when the link opens nothing or the sale is not theirs. */
export async function portalReceiptPdf(token: string, saleId: string, now = new Date()): Promise<PortalFile | null> {
  const customer = await customerOf(token, now);
  if (!customer || !isValidId(saleId)) return null;
  const record = await readSale(saleId.toLowerCase());
  if (!record || String(record.customerId ?? "") !== customer.id || record.status === "voided") return null;
  const settings = await getSettingsLean();
  const sale = await saleDetail(record);
  const t = notificationTranslator(readerLocale(customer.language, settings.general?.defaultLanguage));
  const pdf = await receiptPdf({ sale, template: await receiptTemplateOf(sale, settings), t, tenderLabel: receiptTenderLabel(t) });
  if (!pdf) throw new ServiceUnavailableError("PDF files cannot be made on this server", undefined, "PDF_UNAVAILABLE");
  return { filename: `${safeFilename(sale.number)}.pdf`, pdf };
}

/**
 * "Revoke old links" on the customer's page: every link to their page sent
 * so far stops working; the next receipt or message carries a new one.
 */
export async function revokePortalLinks(customerId: string, actor: { audit: AuditContext }): Promise<{ version: number }> {
  if (!isValidId(customerId)) throw new NotFoundError("Customer");
  const [row] = await getDb()
    .update(customers)
    .set({ portalTokenVersion: sql`${customers.portalTokenVersion} + 1`, updatedAt: new Date() })
    .where(eq(customers._id, customerId.toLowerCase()))
    .returning({ name: customers.name, version: customers.portalTokenVersion });
  if (!row) throw new NotFoundError("Customer");
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "customer",
    resourceId: customerId.toLowerCase(),
    resourceName: row.name,
    changes: {
      summary: `Revoked every link to ${row.name}'s own page sent so far`,
      before: { portalTokenVersion: row.version - 1 },
      after: { portalTokenVersion: row.version },
    },
    metadata: { kind: "portal_revoke" },
  });
  return { version: row.version };
}
