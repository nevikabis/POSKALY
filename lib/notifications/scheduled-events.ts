import "server-only";

import { and, asc, eq, gt, inArray, lt } from "drizzle-orm";
import { addDays, businessDay, businessMinuteOfDay, dayStart, resolveTimeZone } from "@/lib/dates/business-time";
import { emailRowsHtml } from "@/lib/email/email-layout";
import { formatCurrency } from "@/lib/intl/money";
import { withinExpiryAlert } from "@/lib/inventory/batch-alerts";
import { shownBatchNumber } from "@/lib/inventory/batch-number";
import { listLowStock, type LowStockRow } from "@/lib/inventory/low-stock-list";
import {
  dispatchEvent,
  dispatchEventByScope,
  dispatchNotification,
  eventRecipients,
  type DispatchResult,
  type NotificationRecipient,
} from "@/lib/notifications/dispatch";
import { notificationTranslator, type NotificationTranslator } from "@/lib/notifications/notification-text";
import { customersNotChased, daysBetween, dueLargeEnough, dueReminderKey, dueStepReached, makeDueFollowUpTask } from "@/lib/receivables/due-steps";
import { receivablesAging } from "@/lib/receivables/statements";
import { runMarketingAutomations } from "@/lib/marketing/automations";
import { commonTemplateValues, customerNoticeContent, loadAutomaticTemplate, renderTemplateWith } from "@/lib/marketing/templates";
import { expireDuePoints, pointsExpiringSoon } from "@/lib/loyalty/points-expiry";
import { customerTaskDueNotices } from "@/lib/customers/customer-task-due";
import { sendFeedbackRequests } from "@/lib/customers/feedback";
import { portalLinkValue } from "@/lib/customers/portal-link";
import { normalizeLoyaltySettings } from "@/lib/settings/sections/loyalty";
import { normalizeNotificationSettings, type NotificationSettings } from "@/lib/settings/sections/notifications";
import { db } from "@/lib/pg/client";
import { locations, productVariants, products, registers } from "@/lib/pg/schema/catalog";
import { users } from "@/lib/pg/schema/identity";
import { customers, storeCreditTransactions, suppliers } from "@/lib/pg/schema/parties";
import { registerSessions } from "@/lib/pg/schema/sales";
import { purchaseOrders, stockBatches, supplierBills } from "@/lib/pg/schema/stock";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { membersAbsentDigest, membershipsEndingDigest } from "@/lib/gym/reports/gym-notices";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * The notification checks that run on a schedule (N1), each through
 * `dispatchNotification`. Two cron routes call them:
 *
 * - `notification-digests` (hourly; does its work once the business's clock
 *   passes Settings → Notifications `digestHour`): the low-stock digest per
 *   branch, purchase orders past their expected date, supplier bills falling
 *   due, customers' dues (the staff's digest and each customer's reminder),
 *   and store credit about to expire (the staff's digest and each customer's
 *   notice).
 * - `register-watch` (hourly): registers still open past `registerCloseTime`.
 *
 * The automatic marketing messages (birthday, win-back, first purchase, and
 * the tier rises that waited out the quiet hours; lib/marketing/automations.ts)
 * run on every `notification-digests` call, before the `digestHour` gate:
 * each keeps its own hour and waits out the quiet hours by itself.
 *
 * Every event carries a dedupe key naming its subject and its day or cycle,
 * so the hourly runs, a retried run and two schedulers calling at once all
 * send each notice once. Nothing here writes a business document, but for
 * the loyalty points that expire (CRM 2 P30, lib/loyalty/points-expiry.ts),
 * before their notice (P33).
 *
 * The documents are read from PostgreSQL; ties in an order fall to the id, as
 * MongoDB's natural order put them. The low-stock list and the receivables
 * aging are their own modules' reads.
 */

export interface ScheduledContext {
  now: Date;
  settings: ISettingsData;
  config: NotificationSettings;
  timezone: string;
  today: string;
  currency: string;
}

export async function scheduledContext(now = new Date()): Promise<ScheduledContext> {
  const settings = await getSettingsLean();
  const timezone = resolveTimeZone(settings.general?.timezone);
  return {
    now,
    settings,
    config: normalizeNotificationSettings((settings as { notifications?: unknown }).notifications),
    timezone,
    today: businessDay(now, timezone),
    currency: String(settings.general?.defaultCurrency || "USD").toUpperCase(),
  };
}

type Summary = Record<string, number>;

function add(summary: Summary, key: string, result: DispatchResult): void {
  summary[key] = (summary[key] ?? 0) + result.created + result.emails + result.texts;
}

const dateFormat = (t: NotificationTranslator, date: Date | string, timezone: string) =>
  new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeZone: timezone }).format(new Date(date));

const money = (t: NotificationTranslator, amount: number, currency: string) => formatCurrency(amount, currency);

/** Days since the epoch on the business calendar: the reminder cycles count from it. */
function dayNumber(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
}

/** The daily digests, once the business's clock reaches `digestHour`; the marketing automations on every call. */
export async function runNotificationDigests(now = new Date()): Promise<{ ran: boolean; sent: Summary }> {
  const automatic: Summary = {};
  try {
    for (const [key, result] of Object.entries(await runMarketingAutomations(now))) {
      if (result && result.sent > 0) automatic[`automation:${key}`] = result.sent;
    }
  } catch (error) {
    console.error("the marketing automations failed:", error);
  }
  const ctx = await scheduledContext(now);
  if (businessMinuteOfDay(now, ctx.timezone) < ctx.config.digestHour * 60) return { ran: false, sent: automatic };
  const sent: Summary = { ...automatic };
  // One after another: each reads its own documents, and a failing one must
  // not stop the rest (each catches its own).
  for (const [name, run] of [
    ["lowStock", lowStockDigest],
    ["purchaseOverdue", overduePurchaseOrders],
    ["billDue", supplierBillsDue],
    ["customerDue", customerDues],
    ["storeCreditExpiring", storeCreditExpiring],
    ["batchExpiring", batchExpiringDigest],
    // CRM 2 P30–P33: the expiry first, so a notice never goes to points already gone.
    ["pointsExpiry", pointsExpiry],
    ["pointsExpiring", pointsExpiringNotices],
    // CRM 2 P48: follow-up tasks due today, to the one each is given to.
    ["customerTaskDue", customerTaskDueNotices],
    // CRM 2 P46: "how was it?" for yesterday's sales (lib/customers/feedback.ts).
    ["feedbackRequests", feedbackRequests],
    // Gym & Club fixes (D20): a gym's memberships ending this week and its members not coming (lib/gym/reports/gym-notices.ts).
    ["membershipsEnding", membershipsEndingDigest],
    ["membersAbsent", membersAbsentDigest],
  ] as const) {
    try {
      Object.assign(sent, await run(ctx));
    } catch (error) {
      console.error(`notification digest ${name} failed:`, error);
    }
  }
  return { ran: true, sent };
}

// ---------------------------------------------------------------------------
// Low stock: one digest per branch per day
// ---------------------------------------------------------------------------

const DIGEST_ROWS = 50;

export async function lowStockDigest(ctx: ScheduledContext): Promise<Summary> {
  const summary: Summary = {};
  if (!hasStaffChannel(ctx.config, "lowStock")) return summary;
  const branches = await db
    .select({ _id: locations._id, name: locations.name })
    .from(locations)
    .where(eq(locations.isActive, true))
    .orderBy(asc(locations._id));
  const viewer = { userId: "system", name: "System", scope: { locationIds: null, registerIds: null }, permissions: [], canViewCost: false };
  for (const branch of branches) {
    const list = await listLowStock({ page: 1, limit: DIGEST_ROWS, location: String(branch._id) }, viewer);
    if (list.total === 0) continue;
    const rows = list.items as LowStockRow[];
    const itemName = (row: LowStockRow) => (row.variantName ? `${row.productName} / ${row.variantName}` : row.productName);
    const result = await dispatchEvent({
      event: "lowStock",
      locationId: String(branch._id),
      settings: ctx.settings,
      link: `/inventory/low-stock?location=${branch._id}`,
      data: { locationId: String(branch._id), count: list.total, day: ctx.today },
      dedupeKey: `low_stock_digest:${branch._id}:${ctx.today}`,
      render: (t) => {
        const names = rows.slice(0, 3).map(itemName).join(", ");
        const message = t(
          "notifications.events.lowStock.message",
          "{count, plural, one {# item is} other {# items are}} at or below the reorder point at {branch}: {items}.",
          { count: list.total, branch: branch.name, items: names },
        );
        return {
          title: t("notifications.events.lowStock.title", "Low stock at {branch}", { branch: branch.name }),
          message,
          bodyHtml: emailRowsHtml(
            rows.map((row) => [
              itemName(row),
              t("notifications.events.lowStock.row", "{onHand} on hand, reorder at {point}", { onHand: row.onHand, point: row.reorderPoint }),
            ] as const),
          ),
          actionLabel: t("notifications.events.lowStock.action", "See low stock"),
        };
      },
    });
    add(summary, "lowStock", result);
  }
  return summary;
}

// ---------------------------------------------------------------------------
// G11: batches expiring soon, or expired, still on a shelf: one digest per branch per day
// ---------------------------------------------------------------------------

/**
 * How far ahead it looks: the item's own expiry alert days
 * (`products.expiryAlertDays`), else Settings → Notifications `batchExpiryNoticeDays`.
 */
export async function batchExpiringDigest(ctx: ScheduledContext): Promise<Summary> {
  const summary: Summary = {};
  if (!hasStaffChannel(ctx.config, "batchExpiring")) return summary;
  const days = ctx.config.batchExpiryNoticeDays;
  const batches = (
    await db
      .select({
        productId: stockBatches.productId,
        variantId: stockBatches.variantId,
        locationId: stockBatches.locationId,
        number: stockBatches.number,
        expiry: stockBatches.expiry,
        onHand: stockBatches.onHand,
      })
      .from(stockBatches)
      .where(and(gt(stockBatches.onHand, 0), withinExpiryAlert(ctx.today, days)))
      .orderBy(asc(stockBatches.expiry), asc(stockBatches._id))
      .limit(2000)
  ).map((row) => ({ ...row, expiry: row.expiry! }));
  if (batches.length === 0) return summary;
  const productIds = [...new Set(batches.map((row) => row.productId))];
  const [productRows, variantRows, branches] = await Promise.all([
    db.select({ _id: products._id, name: products.name, expiryAlertDays: products.expiryAlertDays }).from(products).where(inArray(products._id, productIds)),
    db
      .select({ _id: productVariants._id, name: productVariants.name })
      .from(productVariants)
      .where(inArray(productVariants.productId, productIds)),
    namesOf(locations, batches.map((row) => row.locationId)),
  ]);
  const productNames = new Map(productRows.map((row) => [row._id, row.name]));
  // An item with its own alert days: the message cannot name one number of days for the branch.
  const ownDays = new Set(productRows.filter((row) => row.expiryAlertDays !== null).map((row) => row._id));
  const variantNames = new Map(variantRows.map((row) => [row._id, row.name]));
  const itemName = (row: (typeof batches)[number]) => {
    const variant = row.variantId ? variantNames.get(row.variantId) : undefined;
    return [productNames.get(row.productId) ?? "", variant].filter(Boolean).join(" / ");
  };
  const byBranch = new Map<string, typeof batches>();
  for (const row of batches) byBranch.set(row.locationId, [...(byBranch.get(row.locationId) ?? []), row]);
  for (const [branchId, rows] of byBranch) {
    const branch = branches.get(branchId) ?? "";
    const expired = rows.filter((row) => row.expiry < ctx.today).length;
    const result = await dispatchEvent({
      event: "batchExpiring",
      locationId: branchId,
      settings: ctx.settings,
      link: `/reports/inventory?report=stock-batches&status=alert&location=${branchId}`,
      data: { locationId: branchId, count: rows.length, expired, day: ctx.today },
      dedupeKey: `batch_expiring_digest:${branchId}:${ctx.today}`,
      render: (t) => ({
        title: t("notifications.events.batchExpiring.title", "Batches expiring at {branch}", { branch }),
        message: rows.some((row) => ownDays.has(row.productId))
          ? t(
              "notifications.events.batchExpiring.messageOwnDays",
              "{count, plural, one {# batch} other {# batches}} at {branch} are within their expiry alert or have expired ({expired} expired): {items}.",
              { count: rows.length, branch, expired, items: [...new Set(rows.slice(0, 5).map(itemName))].join(", ") },
            )
          : t(
              "notifications.events.batchExpiring.message",
              "{count, plural, one {# batch} other {# batches}} at {branch} expire within {days} days or have expired ({expired} expired): {items}.",
              { count: rows.length, branch, days, expired, items: [...new Set(rows.slice(0, 5).map(itemName))].join(", ") },
            ),
        bodyHtml: emailRowsHtml(
          rows.slice(0, DIGEST_ROWS).map((row) => [
            // A batch known only by its expiry: the row's own text has the day.
            shownBatchNumber(row.number, row.expiry) ? `${itemName(row)} · ${row.number}` : itemName(row),
            t("notifications.events.batchExpiring.row", "{onHand} on hand, expires {expiry}", { onHand: row.onHand, expiry: row.expiry }),
          ] as const),
        ),
        actionLabel: t("notifications.events.batchExpiring.action", "See batches"),
      }),
    });
    add(summary, "batchExpiring", result);
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Purchase orders past their expected date
// ---------------------------------------------------------------------------

export async function overduePurchaseOrders(ctx: ScheduledContext): Promise<Summary> {
  const summary: Summary = {};
  if (!hasStaffChannel(ctx.config, "purchaseOverdue")) return summary;
  const orders = (
    await db
      .select({
        _id: purchaseOrders._id,
        number: purchaseOrders.number,
        supplierId: purchaseOrders.supplierId,
        locationId: purchaseOrders.locationId,
        expectedDate: purchaseOrders.expectedDate,
      })
      .from(purchaseOrders)
      .where(
        and(
          inArray(purchaseOrders.status, ["sent", "partially_received"]),
          lt(purchaseOrders.expectedDate, dayStart(ctx.today, ctx.timezone)),
        ),
      )
      .orderBy(asc(purchaseOrders.expectedDate), asc(purchaseOrders._id))
      .limit(500)
  ).map((order) => ({ ...order, expectedDate: order.expectedDate! }));
  const supplierNames = await namesOf(suppliers, orders.map((order) => order.supplierId));
  for (const order of orders) {
    const expectedDay = businessDay(order.expectedDate, ctx.timezone);
    const supplier = supplierNames.get(order.supplierId) ?? "";
    const result = await dispatchEvent({
      event: "purchaseOverdue",
      locationId: String(order.locationId),
      settings: ctx.settings,
      link: `/purchases/orders/${order._id}`,
      data: { purchaseOrderId: String(order._id), number: order.number, expectedDay },
      dedupeKey: `purchase_overdue:${order._id}:${expectedDay}`,
      render: (t) => ({
        title: t("notifications.events.purchaseOverdue.title", "{number} is late", { number: order.number }),
        message: t(
          "notifications.events.purchaseOverdue.message",
          "{number} from {supplier} was expected on {date} and has goods still to come.",
          { number: order.number, supplier, date: dateFormat(t, order.expectedDate, ctx.timezone) },
        ),
        actionLabel: t("notifications.events.purchaseOverdue.action", "Open the order"),
      }),
    });
    add(summary, "purchaseOverdue", result);
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Supplier bills falling due, and past due
// ---------------------------------------------------------------------------

export async function supplierBillsDue(ctx: ScheduledContext): Promise<Summary> {
  const summary: Summary = {};
  if (!hasStaffChannel(ctx.config, "billDue")) return summary;
  const horizon = dayStart(addDays(ctx.today, ctx.config.billDueDays + 1), ctx.timezone);
  const bills = await db
    .select({
      _id: supplierBills._id,
      number: supplierBills.number,
      supplierId: supplierBills.supplierId,
      locationId: supplierBills.locationId,
      dueDate: supplierBills.dueDate,
      dueAmount: supplierBills.dueAmount,
      currency: supplierBills.currency,
    })
    .from(supplierBills)
    .where(
      and(
        inArray(supplierBills.status, ["unpaid", "partially_paid"]),
        gt(supplierBills.dueAmount, 0),
        lt(supplierBills.dueDate, horizon),
      ),
    )
    .orderBy(asc(supplierBills.dueDate), asc(supplierBills._id))
    .limit(500);
  const supplierNames = await namesOf(suppliers, bills.map((bill) => bill.supplierId));
  const todayStart = dayStart(ctx.today, ctx.timezone);
  for (const bill of bills) {
    const overdue = bill.dueDate < todayStart;
    const supplier = supplierNames.get(bill.supplierId) ?? "";
    const currency = bill.currency || ctx.currency;
    const result = await dispatchEvent({
      event: "billDue",
      locationId: String(bill.locationId),
      settings: ctx.settings,
      link: `/purchases/bills/${bill._id}`,
      data: { billId: String(bill._id), number: bill.number, overdue },
      // Twice at most: when it comes within the window, and once it is past due.
      dedupeKey: `bill_due:${bill._id}:${overdue ? "overdue" : "soon"}`,
      render: (t) => {
        const values = {
          number: bill.number,
          supplier,
          amount: money(t, bill.dueAmount, currency),
          date: dateFormat(t, bill.dueDate, ctx.timezone),
        };
        return overdue
          ? {
              title: t("notifications.events.billDue.overdueTitle", "{number} is past due", values),
              message: t("notifications.events.billDue.overdueMessage", "{amount} to {supplier} was due on {date}.", values),
              actionLabel: t("notifications.events.billDue.action", "Open the bill"),
            }
          : {
              title: t("notifications.events.billDue.title", "{number} falls due on {date}", values),
              message: t("notifications.events.billDue.message", "{amount} to {supplier} is due on {date}.", values),
              actionLabel: t("notifications.events.billDue.action", "Open the bill"),
            };
      },
    });
    add(summary, "billDue", result);
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Customers' dues: the staff's digest and each customer's reminder
// ---------------------------------------------------------------------------

const SYSTEM_VIEWER = { userId: "system", name: "System", scope: { locationIds: null, registerIds: null }, permissions: [] as string[] };

export async function customerDues(ctx: ScheduledContext): Promise<Summary> {
  const summary: Summary = {};
  const staffOn = hasStaffChannel(ctx.config, "customerDue");
  const customerChannels = ctx.config.customers.dueReminder;
  const followUp = ctx.config.customerDueFollowUpTask;
  if (!staffOn && !customerChannels.email && !customerChannels.sms && !followUp) return summary;

  // Money review, C2 item 3: counted from the due day of the oldest overdue
  // due (the sale's day plus the customer's payment terms), not from the
  // sale, so a customer within their terms is never reminded before they
  // owe. The staff's digest reads the same customers.
  const cutoff = addDays(ctx.today, -ctx.config.customerDueAfterDays);
  const lateIn = (aging: Awaited<ReturnType<typeof receivablesAging>>, day = cutoff) =>
    aging.rows.filter((row) => row.net > 0 && row.oldestDueDay !== null && row.oldestDueDay <= day);
  const aging = await receivablesAging(SYSTEM_VIEWER);
  const late = lateIn(aging);
  // CRM 2 P24–P26 (lib/receivables/due-steps.ts): the customers chased, from
  // the first step's day (the same as the staff's unless the steps say
  // otherwise), less those ticked off and those owing less than the smallest due.
  const steps = ctx.config.customerDueSteps;
  let chased: typeof late = [];
  if (customerChannels.email || customerChannels.sms || followUp) {
    const owing = lateIn(aging, addDays(ctx.today, -steps[0]!.afterDays)).filter((row) => dueLargeEnough(ctx.config, row.net));
    const notChased = await customersNotChased(owing.map((row) => row.customer.id));
    chased = owing.filter((row) => !notChased.has(row.customer.id));
  }
  if (late.length === 0 && chased.length === 0) return summary;
  // A cycle of `customerDueRepeatDays`: the same debt is mentioned again once per cycle.
  const cycle = Math.floor(dayNumber(ctx.today) / ctx.config.customerDueRepeatDays);
  const currency = aging.currency || ctx.currency;

  if (staffOn && late.length > 0) {
    // Each person reads the dues of the branches they work at, as the
    // receivables screen shows them (RV-REL-E).
    const result = await dispatchEventByScope({
      event: "customerDue",
      settings: ctx.settings,
      link: "/accounting/receivables",
      build: async (scope) => {
        const rows = scope.locationIds === null ? late : lateIn(await receivablesAging({ ...SYSTEM_VIEWER, scope }));
        if (rows.length === 0) return null;
        const total = rows.reduce((sum, row) => sum + row.net, 0);
        return {
          data: { customers: rows.length, total, cycle },
          dedupeKey: `customer_due:${cycle}`,
          render: (t) => ({
            title: t("notifications.events.customerDue.title", "Customers with old dues"),
            message: t(
              "notifications.events.customerDue.message",
              "{count, plural, one {# customer owes} other {# customers owe}} {total} for longer than {days} days.",
              { count: rows.length, total: money(t, total, currency), days: ctx.config.customerDueAfterDays },
            ),
            bodyHtml: emailRowsHtml(rows.slice(0, DIGEST_ROWS).map((row) => [row.customer.name, money(t, row.net, currency)] as const)),
            actionLabel: t("notifications.events.customerDue.action", "Open receivables"),
          }),
        };
      },
    });
    add(summary, "customerDue", result);
  }

  if (customerChannels.email || customerChannels.sms) {
    const byId = await activeContacts(chased.map((row) => row.customer.id));
    // The owner's words for each step's message, if they changed any (Marketing → Templates); read once for the run.
    const events = [...new Set(steps.map((step) => step.templateEvent))];
    const templates = new Map(await Promise.all(events.map(async (event) => [event, await loadAutomaticTemplate(event)] as const)));
    for (const row of chased) {
      const contact = byId.get(row.customer.id);
      if (!contact || (!contact.email && !contact.phone)) continue;
      const reached = dueStepReached(steps, daysBetween(row.oldestDueDay!, ctx.today));
      if (!reached) continue;
      const event = reached.step.templateEvent;
      const portal = await portalLinkValue(templates.get(event), row.customer.id, ctx.settings);
      const result = await dispatchNotification({
        type: "customer_due",
        customerNotice: "dueReminder",
        settings: ctx.settings,
        recipients: [{ customerId: row.customer.id, name: contact.name, email: contact.email, phone: contact.phone, locale: contact.language }],
        data: { customerId: row.customer.id, amount: row.net, cycle, ...(reached.index > 0 ? { step: reached.index + 1 } : {}) },
        dedupeKey: dueReminderKey(row.customer.id, cycle, reached.index),
        customerMessage: { kind: "automatic", event },
        // Step 1: the same words as a reminder sent by hand from Receivables (C2 item 4).
        render: (t) =>
          customerNoticeContent(
            t,
            renderTemplateWith({
              event,
              t,
              defaultLocale: ctx.settings.general?.defaultLanguage,
              values: { ...commonTemplateValues({ settings: ctx.settings, customerName: contact.name }), amount: money(t, row.net, currency), ...portal },
              template: templates.get(event) ?? null,
            }),
            contact.name,
          ),
      });
      add(summary, "customerDueReminders", result);
    }
  }

  if (followUp) {
    // P26: past the last step, a task for the branch's manager, in the business's language.
    const last = steps[steps.length - 1]!;
    const t = notificationTranslator(ctx.settings.general?.defaultLanguage);
    for (const row of chased) {
      const daysLate = daysBetween(row.oldestDueDay!, ctx.today);
      if (daysLate < last.afterDays) continue;
      try {
        const made = await makeDueFollowUpTask({
          customerId: row.customer.id,
          name: row.customer.name,
          amount: money(t, row.net, currency),
          daysLate,
          oldestDueDay: row.oldestDueDay!,
          today: ctx.today,
          timezone: ctx.timezone,
          t,
        });
        if (made) summary.customerDueTasks = (summary.customerDueTasks ?? 0) + 1;
      } catch (error) {
        console.error(`the follow-up task for customer ${row.customer.id}'s due failed:`, error);
      }
    }
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Store credit about to expire
// ---------------------------------------------------------------------------

export async function storeCreditExpiring(ctx: ScheduledContext): Promise<Summary> {
  const summary: Summary = {};
  const staffOn = hasStaffChannel(ctx.config, "storeCreditExpiring");
  const customerChannels = ctx.config.customers.storeCreditExpiring;
  if (!staffOn && !customerChannels.email && !customerChannels.sms) return summary;

  const horizon = dayStart(addDays(ctx.today, ctx.config.storeCreditNoticeDays + 1), ctx.timezone);
  const lots = (
    await db
      .select({
        _id: storeCreditTransactions._id,
        customerId: storeCreditTransactions.customerId,
        currency: storeCreditTransactions.currency,
        remaining: storeCreditTransactions.remaining,
        expiresAt: storeCreditTransactions.expiresAt,
      })
      .from(storeCreditTransactions)
      .where(
        and(
          eq(storeCreditTransactions.type, "issue"),
          gt(storeCreditTransactions.remaining, 0),
          gt(storeCreditTransactions.expiresAt, ctx.now),
          lt(storeCreditTransactions.expiresAt, horizon),
        ),
      )
      .orderBy(asc(storeCreditTransactions.expiresAt), asc(storeCreditTransactions._id))
      .limit(1000)
  ).map((lot) => ({ ...lot, remaining: lot.remaining!, expiresAt: lot.expiresAt! }));
  if (lots.length === 0) return summary;

  if (staffOn) {
    const total = lots.reduce((sum, lot) => sum + lot.remaining, 0);
    const customers = new Set(lots.map((lot) => lot.customerId)).size;
    const result = await dispatchEvent({
      event: "storeCreditExpiring",
      settings: ctx.settings,
      link: "/customers",
      data: { lots: lots.length, customers, total, day: ctx.today },
      dedupeKey: `store_credit_expiring:${ctx.today}`,
      render: (t) => ({
        title: t("notifications.events.storeCreditExpiring.title", "Store credit expiring soon"),
        message: t(
          "notifications.events.storeCreditExpiring.message",
          "{total} of store credit held by {count, plural, one {# customer} other {# customers}} expires within {days} days.",
          { total: money(t, total, ctx.currency), count: customers, days: ctx.config.storeCreditNoticeDays },
        ),
        actionLabel: t("notifications.events.storeCreditExpiring.action", "Open customers"),
      }),
    });
    add(summary, "storeCreditExpiring", result);
  }

  if (customerChannels.email || customerChannels.sms) {
    const byId = await activeContacts(lots.map((lot) => lot.customerId));
    const template = await loadAutomaticTemplate("storeCreditExpiring");
    for (const lot of lots) {
      const contact = byId.get(lot.customerId);
      if (!contact || (!contact.email && !contact.phone)) continue;
      const result = await dispatchNotification({
        type: "store_credit_expiring",
        customerNotice: "storeCreditExpiring",
        settings: ctx.settings,
        recipients: [{ customerId: String(lot.customerId), name: contact.name, email: contact.email, phone: contact.phone, locale: contact.language }],
        data: { customerId: String(lot.customerId), lotId: String(lot._id) },
        // Once per lot: a lot's date never moves.
        dedupeKey: `store_credit_expiring_notice:${lot._id}`,
        customerMessage: { kind: "automatic", event: "storeCreditExpiring" },
        render: (t) =>
          customerNoticeContent(
            t,
            renderTemplateWith({
              event: "storeCreditExpiring",
              t,
              defaultLocale: ctx.settings.general?.defaultLanguage,
              values: {
                ...commonTemplateValues({ settings: ctx.settings, customerName: contact.name }),
                amount: money(t, lot.remaining, lot.currency || ctx.currency),
                date: dateFormat(t, lot.expiresAt, ctx.timezone),
              },
              template,
            }),
            contact.name,
          ),
      });
      add(summary, "storeCreditNotices", result);
    }
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Loyalty points expiry (CRM 2 P30–P33)
// ---------------------------------------------------------------------------

/** Expires the points whose months have run out: an `expire` row and its journal each. */
export async function pointsExpiry(ctx: ScheduledContext): Promise<Summary> {
  const { customers: expired } = await expireDuePoints({ now: ctx.now, settings: ctx.settings });
  return expired > 0 ? { pointsExpired: expired } : {};
}

/** Tells each customer, once per expiry date, that their points expire within Settings → Loyalty's notice days. */
export async function pointsExpiringNotices(ctx: ScheduledContext): Promise<Summary> {
  const summary: Summary = {};
  const channels = ctx.config.customers.pointsExpiring;
  if (!channels.email && !channels.sms) return summary;
  const { pointsExpiryNoticeDays } = normalizeLoyaltySettings((ctx.settings as { loyalty?: unknown }).loyalty);
  const until = dayStart(addDays(ctx.today, pointsExpiryNoticeDays + 1), ctx.timezone);
  const soon = await pointsExpiringSoon({ now: ctx.now, until, settings: ctx.settings });
  if (soon.length === 0) return summary;
  const byId = await activeContacts(soon.map((row) => row.customerId));
  const template = await loadAutomaticTemplate("pointsExpiring");
  for (const row of soon) {
    const contact = byId.get(row.customerId);
    if (!contact || (!contact.email && !contact.phone)) continue;
    const expiresOn = businessDay(row.expiresAt, ctx.timezone);
    const portal = await portalLinkValue(template, row.customerId, ctx.settings);
    const result = await dispatchNotification({
      type: "points_expiring",
      customerNotice: "pointsExpiring",
      settings: ctx.settings,
      recipients: [{ customerId: row.customerId, name: contact.name, email: contact.email, phone: contact.phone, locale: contact.language }],
      data: { customerId: row.customerId, points: row.points, expiresOn },
      // Once per expiry date: an earn or a redeem moves the date, and the next one is told again.
      dedupeKey: `points_expiring:${row.customerId}:${expiresOn}`,
      customerMessage: { kind: "automatic", event: "pointsExpiring" },
      render: (t) =>
        customerNoticeContent(
          t,
          renderTemplateWith({
            event: "pointsExpiring",
            t,
            defaultLocale: ctx.settings.general?.defaultLanguage,
            values: {
              ...commonTemplateValues({ settings: ctx.settings, customerName: contact.name }),
              points: new Intl.NumberFormat(t.locale).format(row.points),
              date: dateFormat(t, row.expiresAt, ctx.timezone),
              ...portal,
            },
            template,
          }),
          contact.name,
        ),
    });
    add(summary, "pointsExpiringNotices", result);
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Feedback requests (CRM 2 P46)
// ---------------------------------------------------------------------------

/** Asks yesterday's customers how it was, while Settings → Marketing → Feedback is on. */
export async function feedbackRequests(ctx: ScheduledContext): Promise<Summary> {
  const { sent } = await sendFeedbackRequests({ now: ctx.now, settings: ctx.settings, timezone: ctx.timezone, today: ctx.today });
  return sent > 0 ? { feedbackRequests: sent } : {};
}

// ---------------------------------------------------------------------------
// Registers left open past closing time (hourly)
// ---------------------------------------------------------------------------

/** The latest closing time at or before `now` (today's once it has passed, else yesterday's). */
export function lastClosingTime(now: Date, timezone: string, closeTime: string): { day: string; at: Date } {
  const [hours, minutes] = closeTime.split(":").map(Number);
  const offset = (hours! * 60 + minutes!) * 60_000;
  const today = businessDay(now, timezone);
  const todayClose = new Date(dayStart(today, timezone).getTime() + offset);
  if (todayClose <= now) return { day: today, at: todayClose };
  const yesterday = addDays(today, -1);
  return { day: yesterday, at: new Date(dayStart(yesterday, timezone).getTime() + offset) };
}

export async function registersLeftOpen(now = new Date()): Promise<Summary> {
  const summary: Summary = {};
  const ctx = await scheduledContext(now);
  if (!hasStaffChannel(ctx.config, "registerLeftOpen")) return summary;
  const closing = lastClosingTime(now, ctx.timezone, ctx.config.registerCloseTime);
  // Open since before the last closing time: whoever closes up has left it.
  const sessions = await db
    .select({
      _id: registerSessions._id,
      number: registerSessions.number,
      registerId: registerSessions.registerId,
      locationId: registerSessions.locationId,
      openedBy: registerSessions.openedBy,
      openedAt: registerSessions.openedAt,
    })
    .from(registerSessions)
    .where(and(eq(registerSessions.status, "open"), lt(registerSessions.openedAt, closing.at)))
    .orderBy(asc(registerSessions._id))
    .limit(500);
  if (sessions.length === 0) return summary;
  const [registerNames, branches] = await Promise.all([
    namesOf(registers, sessions.map((session) => session.registerId)),
    namesOf(locations, sessions.map((session) => session.locationId)),
  ]);
  for (const session of sessions) {
    const register = registerNames.get(session.registerId) ?? "";
    const branch = branches.get(session.locationId) ?? "";
    const staff = await eventRecipients("registerLeftOpen", session.locationId);
    // The cashier who opened it hears too, whatever their role.
    const opener: NotificationRecipient[] = staff.some((person) => person.userId === session.openedBy)
      ? []
      : await openerRecipient(session.openedBy);
    const result = await dispatchNotification({
      type: "register_left_open",
      event: "registerLeftOpen",
      settings: ctx.settings,
      recipients: [...staff, ...opener],
      link: `/sales/register-sessions/${session._id}`,
      data: { sessionId: session._id, registerId: session.registerId, locationId: session.locationId, closingDay: closing.day },
      dedupeKey: `register_left_open:${session._id}:${closing.day}`,
      render: (t) => ({
        title: t("notifications.events.registerLeftOpen.title", "{register} is still open", { register }),
        message: t(
          "notifications.events.registerLeftOpen.message",
          "{register} at {branch} has been open since {opened}, past the closing time of {time}. Count the drawer and close it.",
          {
            register,
            branch,
            time: ctx.config.registerCloseTime,
            opened: new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.timezone }).format(session.openedAt),
          },
        ),
        actionLabel: t("notifications.events.registerLeftOpen.action", "Open the session"),
      }),
    });
    add(summary, "registerLeftOpen", result);
  }
  return summary;
}

async function openerRecipient(userId: string): Promise<NotificationRecipient[]> {
  const [user] = await db
    .select({ id: users.id, name: users.name, email: users.email, phone: users.phone, preferences: users.preferences })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.status, "active")))
    .limit(1);
  return user
    ? [{ userId: user.id, name: user.name, email: user.email, phone: user.phone ?? undefined, locale: user.preferences?.language }]
    : [];
}

/** A customer's name, where to reach them and their language (P5), for the active ones among `ids`. */
async function activeContacts(
  ids: readonly string[],
): Promise<Map<string, { name: string; email?: string; phone?: string; language?: string }>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ _id: customers._id, name: customers.name, email: customers.email, phone: customers.phone, language: customers.language })
    .from(customers)
    .where(and(inArray(customers._id, unique), eq(customers.isActive, true)));
  return new Map(
    rows.map((row) => [
      row._id,
      { name: row.name, email: row.email ?? undefined, phone: row.phone ?? undefined, language: row.language ?? undefined },
    ]),
  );
}

// ---------------------------------------------------------------------------

function hasStaffChannel(config: NotificationSettings, event: keyof NotificationSettings["events"]): boolean {
  const channels = config.events[event];
  return channels.inApp || channels.email || channels.sms;
}

/** The names of the rows among `ids`, by id: branches, registers, suppliers. */
async function namesOf(
  table: typeof locations | typeof registers | typeof suppliers,
  ids: ReadonlyArray<string | null | undefined>,
): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Map();
  const rows: Array<{ _id: string; name: string }> = await db
    .select({ _id: table._id, name: table.name })
    .from(table as typeof locations)
    .where(inArray(table._id, unique));
  return new Map(rows.map((row) => [row._id, row.name]));
}
