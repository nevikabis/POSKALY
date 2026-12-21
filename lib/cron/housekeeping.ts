import "server-only";

import { and, eq, inArray, isNotNull, lt, lte, or, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  auditLogs,
  emailDeliveries,
  idempotencyRecords,
  loginAttempts,
  notifications,
  passwordResets,
  phoneOtps,
  rateLimitCounters,
  smsDeliveries,
} from "@/lib/pg/schema/identity";
import { customerMessages } from "@/lib/pg/schema/marketing";
import { kioskOrderLines, kioskOrders } from "@/lib/pg/schema/sales";
import { normalizeMarketingSettings } from "@/lib/settings/sections/marketing";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The daily clean-up (N1, cron `housekeeping`): what the app keeps only for a
 * while, deleted once its time is up.
 *
 * On MongoDB a TTL index on each of these collections did most of this inside
 * the database, and this sweep was the backstop. PostgreSQL deletes nothing by
 * itself (docs/POSTGRESQL_MIGRATION.md §4.3), so this job is now the only
 * thing that does: it deletes what the nine TTL indexes deleted, at the same
 * lifetimes, and applies Settings → Email / SMS "keep the log for" to rows
 * sent before a shorter choice was made. Code that must not see a row past
 * its time between two runs checks the time itself (an idempotency key, a
 * password link, a texted code).
 *
 * It touches ONLY the tables listed in `HOUSEKEEPING_TABLES`, and only rows
 * past their time. Journals, stock movements, sales and every other business
 * document are never in it.
 */
export const HOUSEKEEPING_TABLES = [
  "email_deliveries",
  "sms_deliveries",
  "idempotency_records",
  "rate_limit_counters",
  "notifications",
  "audit_logs",
  "login_attempts",
  "password_resets",
  "phone_otps",
  // CRM P19: a customer's message history, kept Settings → Marketing `historyMonths`.
  "customer_messages",
  "kiosk_orders",
  "kiosk_order_lines",
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
/** As the idempotency model's TTL: a key answers replays for a day. */
const IDEMPOTENCY_LIFETIME_MS = DAY_MS;
/** A failed gift card email keeps the card's code to be retried; past this it is cleared (the manager's "Show code" remains). */
const GIFT_CARD_EMAIL_CONTENT_MS = 7 * DAY_MS;
/** Failed and cancelled deliveries stay this long to be read and retried from the log. */
const FAILED_DELIVERY_MS = 90 * DAY_MS;
/** The delivery logs' TTL: no outbox row outlives 90 days, whatever its state. */
const DELIVERY_LOG_LIFETIME_MS = 90 * DAY_MS;
/** NOTIFICATION_RETENTION_DAYS (models/notification.model.ts): the bell is an inbox, not an archive. */
const NOTIFICATION_RETENTION_MS = 90 * DAY_MS;
/**
 * AUDIT_LOG_RETENTION_DAYS (models/audit-log.model.ts). The append-only
 * trigger on `audit_logs` lets a row be deleted only past exactly this age,
 * by the database's clock (lib/pg/migrations, the append-only migration).
 */
const AUDIT_LOG_RETENTION_DAYS = 730;
/** A failed sign-in count lives a day after its last change. */
const LOGIN_ATTEMPT_LIFETIME_MS = DAY_MS;
/** A password link, and a texted code, stay a day past their expiry, then go. */
const EXPIRED_TOKEN_GRACE_MS = DAY_MS;
const KIOSK_RETENTION_MS = 90 * DAY_MS;

export interface HousekeepingResult {
  emailDeliveries: number;
  smsDeliveries: number;
  giftCardEmailsCleared: number;
  idempotencyRecords: number;
  rateLimitCounters: number;
  notifications: number;
  auditLogs: number;
  loginAttempts: number;
  passwordResets: number;
  phoneOtps: number;
  customerMessages: number;
  kioskOrdersExpired: number;
  kioskNamesScrubbed: number;
  kioskOrderLinesPurged: number;
}

function retentionDays(value: unknown): number {
  return value === 7 || value === 30 || value === 90 ? value : 30;
}

export async function runHousekeeping(now = new Date()): Promise<HousekeepingResult> {
  const settings = await getSettingsLean();
  const at = now.getTime();
  const before = (ms: number) => new Date(at - ms);
  const emailKeep = retentionDays(settings.email?.logRetentionDays) * DAY_MS;
  const smsKeep = retentionDays(settings.sms?.logRetentionDays) * DAY_MS;
  // Calendar months back from now: 24 months on the 31st reaches the 31st (or the month's last day).
  const historyStart = new Date(now);
  historyStart.setUTCMonth(historyStart.getUTCMonth() - normalizeMarketingSettings(settings.marketing).historyMonths);

  const [email, sms, giftCards, idempotency, rateLimits, notificationRows, audit, logins, resets, codes, history, expiredKioskOrders, scrubbedKioskNames] =
    await Promise.all([
      db
        .delete(emailDeliveries)
        .where(
          or(
            lte(emailDeliveries.expiresAt, now),
            and(eq(emailDeliveries.status, "sent"), lt(emailDeliveries.sentAt, before(emailKeep))),
            and(
              inArray(emailDeliveries.status, ["failed", "cancelled"]),
              lt(emailDeliveries.updatedAt, before(FAILED_DELIVERY_MS)),
            ),
            lt(emailDeliveries.createdAt, before(DELIVERY_LOG_LIFETIME_MS)),
          ),
        ),
      db
        .delete(smsDeliveries)
        .where(
          or(
            lte(smsDeliveries.expiresAt, now),
            and(inArray(smsDeliveries.status, ["sent", "delivered"]), lt(smsDeliveries.sentAt, before(smsKeep))),
            and(
              inArray(smsDeliveries.status, ["failed", "undelivered"]),
              lt(smsDeliveries.updatedAt, before(FAILED_DELIVERY_MS)),
            ),
            lt(smsDeliveries.createdAt, before(DELIVERY_LOG_LIFETIME_MS)),
          ),
        ),
      // L1's note: the outbox holds a gift card's code until the email is sent
      // (a sent email keeps no content). One that never went out keeps it a
      // week for a retry, no longer.
      db
        .update(emailDeliveries)
        .set({ html: null, text: null, attachments: null })
        .where(
          and(
            eq(emailDeliveries.category, "gift_card"),
            inArray(emailDeliveries.status, ["failed", "cancelled"]),
            lt(emailDeliveries.updatedAt, before(GIFT_CARD_EMAIL_CONTENT_MS)),
            or(isNotNull(emailDeliveries.html), isNotNull(emailDeliveries.text)),
          ),
        ),
      db.delete(idempotencyRecords).where(lt(idempotencyRecords.createdAt, before(IDEMPOTENCY_LIFETIME_MS))),
      db.delete(rateLimitCounters).where(lt(rateLimitCounters.resetAt, now)),
      db.delete(notifications).where(lt(notifications.createdAt, before(NOTIFICATION_RETENTION_MS))),
      // By the trigger's own rule, so it never refuses the statement; an
      // earlier `now` (a test's) only narrows it.
      db
        .delete(auditLogs)
        .where(
          lt(
            auditLogs.createdAt,
            sql`least(${before(AUDIT_LOG_RETENTION_DAYS * DAY_MS)}::timestamptz, now() - make_interval(days => ${AUDIT_LOG_RETENTION_DAYS}))`,
          ),
        ),
      db.delete(loginAttempts).where(lt(loginAttempts.updatedAt, before(LOGIN_ATTEMPT_LIFETIME_MS))),
      db.delete(passwordResets).where(lt(passwordResets.expiresAt, before(EXPIRED_TOKEN_GRACE_MS))),
      db.delete(phoneOtps).where(lt(phoneOtps.expiresAt, before(EXPIRED_TOKEN_GRACE_MS))),
      db.delete(customerMessages).where(lt(customerMessages.createdAt, historyStart)),
      // This conditional update takes the kiosk row lock; checkout and cancel
      // re-read the same row under their transaction lock before changing it.
      db.update(kioskOrders).set({ status: "expired", updatedAt: now }).where(and(eq(kioskOrders.status, "placed"), lte(kioskOrders.expiresAt, now))),
      db.update(kioskOrders).set({ customerName: null, updatedAt: now }).where(and(isNotNull(kioskOrders.customerName), lt(kioskOrders.placedAt, before(KIOSK_RETENTION_MS)))),
    ]);

  // Run this after the conditional expiry update.  Running both statements in
  // Promise.all makes a newly expired, old unpaid order race the purge query,
  // leaving its snapshot behind until the next cron invocation.
  const purgedKioskLines = await db.delete(kioskOrderLines).where(inArray(
    kioskOrderLines.orderId,
    db.select({ id: kioskOrders._id }).from(kioskOrders).where(and(
      inArray(kioskOrders.status, ["cancelled", "expired"]),
      sql`${kioskOrders.saleId} is null`,
      lt(kioskOrders.placedAt, before(KIOSK_RETENTION_MS)),
    )),
  ));

  return {
    emailDeliveries: email.rowCount ?? 0,
    smsDeliveries: sms.rowCount ?? 0,
    giftCardEmailsCleared: giftCards.rowCount ?? 0,
    idempotencyRecords: idempotency.rowCount ?? 0,
    rateLimitCounters: rateLimits.rowCount ?? 0,
    notifications: notificationRows.rowCount ?? 0,
    auditLogs: audit.rowCount ?? 0,
    loginAttempts: logins.rowCount ?? 0,
    passwordResets: resets.rowCount ?? 0,
    phoneOtps: codes.rowCount ?? 0,
    customerMessages: history.rowCount ?? 0,
    kioskOrdersExpired: expiredKioskOrders.rowCount ?? 0,
    kioskNamesScrubbed: scrubbedKioskNames.rowCount ?? 0,
    kioskOrderLinesPurged: purgedKioskLines.rowCount ?? 0,
  };
}
