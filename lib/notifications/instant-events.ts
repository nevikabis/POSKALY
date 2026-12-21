import "server-only";

import { formatCurrency } from "@/lib/intl/money";
import type { NotificationTranslator } from "@/lib/notifications/notification-text";
import {
  dispatchEvent,
  dispatchEventByScope,
  dispatchNotification,
  staffRecipients,
  type DispatchResult,
} from "@/lib/notifications/dispatch";

/**
 * The events raised the moment something happens (N1), each through
 * `dispatchNotification`. Callers run them after their own commit and never
 * wait on them failing: every function here returns a result, never throws.
 */

/** Units sold that a branch did not have (I1's ledger reports the line; once per item, branch and day). */
export function notifyOversold(params: {
  itemName: string;
  locationId: string;
  locationName: string;
  onHand: number;
  productId: string;
  variantId?: string | null;
  day: string;
}): Promise<DispatchResult> {
  return dispatchEvent({
    event: "oversold",
    locationId: params.locationId,
    // The item's own movements at the branch; Reports → Oversold items has them all (reports.inventory).
    link: `/inventory/movements?${new URLSearchParams({
      oversold: "1",
      productId: params.productId,
      ...(params.variantId ? { variantId: params.variantId } : {}),
      location: params.locationId,
    }).toString()}`,
    data: { productId: params.productId, variantId: params.variantId ?? null, locationId: params.locationId, onHand: params.onHand },
    dedupeKey: `oversold:${params.productId}:${params.variantId ?? ""}:${params.locationId}:${params.day}`,
    render: (t) => ({
      title: t("notifications.events.oversold.title", "Sold below zero"),
      message: t(
        "notifications.events.oversold.message",
        "{item} at {branch} went to {onHand}. Count it or receive the stock to correct the level.",
        { item: params.itemName, branch: params.locationName, onHand: params.onHand },
      ),
      actionLabel: t("notifications.events.oversold.action", "See the movements"),
    }),
  });
}

/** An item a movement took to zero or below at a branch (once per item, branch and day; off by default). */
export function notifyOutOfStock(params: {
  itemName: string;
  locationId: string;
  locationName: string;
  onHand: number;
  productId: string;
  variantId?: string | null;
  day: string;
}): Promise<DispatchResult> {
  return dispatchEvent({
    event: "outOfStock",
    locationId: params.locationId,
    link: `/inventory/low-stock?location=${params.locationId}`,
    data: { productId: params.productId, variantId: params.variantId ?? null, locationId: params.locationId, onHand: params.onHand },
    dedupeKey: `out_of_stock:${params.productId}:${params.variantId ?? ""}:${params.locationId}:${params.day}`,
    render: (t) => ({
      title: t("notifications.events.outOfStock.title", "{item} is out of stock", { item: params.itemName }),
      message: t("notifications.events.outOfStock.message", "{item} at {branch} has run out ({onHand} on hand).", {
        item: params.itemName,
        branch: params.locationName,
        onHand: params.onHand,
      }),
      actionLabel: t("notifications.events.outOfStock.action", "See low stock"),
    }),
  });
}

/**
 * A sale queued offline that the server refused on replay: the till keeps it
 * on its review list, and the people who can sort it out are told (once per
 * queued sale).
 */
export function notifySyncNeedsReview(params: {
  clientRequestId: string;
  locationId: string;
  registerName: string;
  receiptNumber?: string | null;
  reason: string;
}): Promise<DispatchResult> {
  return dispatchEvent({
    event: "syncNeedsReview",
    locationId: params.locationId,
    link: "/pos",
    data: { clientRequestId: params.clientRequestId, receiptNumber: params.receiptNumber ?? null, reason: params.reason },
    dedupeKey: `sync_needs_review:${params.clientRequestId}`,
    render: (t) => ({
      title: t("notifications.events.syncNeedsReview.title", "An offline sale needs review"),
      message: t(
        "notifications.events.syncNeedsReview.message",
        "Sale {receipt} taken offline at {register} was refused when it synced: {reason}. Open the POS's review list to fix and resend it.",
        { receipt: params.receiptNumber || params.clientRequestId.slice(-8), register: params.registerName, reason: params.reason },
      ),
      actionLabel: t("notifications.events.syncNeedsReview.action", "Open the POS"),
    }),
  });
}

/** The copies a repeating expense wrote on a run (G2's `runRecurringExpenses`). */
export function notifyRecurringExpenses(params: {
  created: Array<{
    id: string;
    number: string;
    amount: number;
    currency: string;
    description: string;
    locationId: string | null;
    /** Money review gap 2: paid automatically, or left a bill owed (`cash_short`: the cash could not cover it). */
    paid?: boolean;
    unpaidReason?: string | null;
  }>;
  day: string;
}): Promise<DispatchResult> | null {
  if (params.created.length === 0) return null;
  const currency = params.created[0]!.currency;
  const anyUnpaid = params.created.some((copy) => copy.paid === false);
  // Each person hears of the copies at the branches they work at, as the
  // expense list shows them; a copy with no branch, only whoever works at
  // every branch (RV-REL-E).
  return dispatchEventByScope({
    event: "recurringExpense",
    // Gap 2: copies owed wait in the "Not paid yet" tab.
    link: anyUnpaid ? "/accounting/expenses?view=unpaid" : "/accounting/expenses",
    build: async (scope) => {
      const copies =
        scope.locationIds === null
          ? params.created
          : params.created.filter((copy) => copy.locationId !== null && scope.locationIds!.includes(copy.locationId));
      if (copies.length === 0) return null;
      const total = copies.reduce((sum, copy) => sum + copy.amount, 0);
      const unpaid = copies.filter((copy) => copy.paid === false).length;
      const cashShort = copies.filter((copy) => copy.unpaidReason === "cash_short").length;
      return {
        data: { expenseIds: copies.map((copy) => copy.id), day: params.day, unpaid, cashShort },
        dedupeKey: `recurring_expense:${copies.map((copy) => copy.id).sort().join(",").slice(0, 150)}`,
        render: (t) => ({
          title: t("notifications.events.recurringExpense.title", "Repeating expenses recorded"),
          message: [
            t(
              "notifications.events.recurringExpense.message",
              "{count, plural, one {# repeating expense was} other {# repeating expenses were}} recorded for {total}: {list}.",
              {
                count: copies.length,
                total: formatCurrency(total, currency),
                list: copies
                  .slice(0, 3)
                  .map((copy) => `${copy.number} ${copy.description}`.trim())
                  .join(", "),
              },
            ),
            unpaid > 0
              ? t(
                  "notifications.events.recurringExpense.unpaid",
                  "{count, plural, one {# is} other {# are}} not paid yet: mark {count, plural, one {it} other {them}} paid when the money leaves.",
                  { count: unpaid },
                )
              : "",
            cashShort > 0
              ? t(
                  "notifications.events.recurringExpense.cashShort",
                  "{count, plural, one {# was} other {# were}} set to be paid automatically, but the books say the cash could not cover {count, plural, one {it} other {them}}.",
                  { count: cashShort },
                )
              : "",
          ]
            .filter(Boolean)
            .join(" "),
          actionLabel: t("notifications.events.recurringExpense.action", "Open expenses"),
        }),
      };
    },
  });
}

/** I1: an adjustment waiting for someone who can approve it (in-app, as before). */
export async function notifyAdjustmentPending(params: { id: string; number: string; locationId: string; locationName: string }) {
  return dispatchNotification({
    type: "system",
    recipients: await staffRecipients({ permission: "inventory.approve", locationId: params.locationId }).catch(() => []),
    link: `/inventory/adjustments/${params.id}`,
    dedupeKey: `adjustment_pending:${params.id}`,
    render: (t) => ({
      title: t("notifications.system.adjustmentPending.title", "Stock adjustment waiting"),
      message: t("notifications.system.adjustmentPending.message", "{number} at {branch} needs your approval.", {
        number: params.number,
        branch: params.locationName,
      }),
    }),
  });
}

/** F1's cron health: the jobs that stopped or fail every time, to whoever holds Settings → Maintenance. */
export async function notifyStaleJobs(params: { stale: string[]; failing: string[] }) {
  // A job can be both stale and failing: it still counts once in the set of broken jobs.
  const all = [...new Set([...params.stale, ...params.failing])].sort();
  // Gym & Club fixes (D18): each job by what it does, in plain words, never its raw name.
  const { CRON_JOBS } = await import("@/config/cron.config");
  const described = new Map<string, string>(CRON_JOBS.map((job) => [job.job, job.description]));
  const wordsOf = (t: NotificationTranslator, jobs: readonly string[]) =>
    jobs.map((job) => t(`cronHealth.jobs.${job}`, described.get(job) ?? job).replace(/\.+$/, "")).join("; ");
  return dispatchNotification({
    type: "cron_stale",
    recipients: await staffRecipients({ permission: "settings.maintenance" }).catch(() => []),
    link: "/settings/maintenance",
    data: { stale: params.stale, failing: params.failing },
    // Once per set of jobs; a key past the 200-character limit is shortened where every notification is sent (fitDedupeKey).
    dedupeKey: `cron-stale:${all.join("|")}`,
    render: (t) => {
      const parts: string[] = [];
      if (params.stale.length > 0) {
        parts.push(
          t(
            "notifications.system.cronStale.notRunning",
            "Not running: {jobs}. The scheduler is not calling their URLs on time.",
            { jobs: wordsOf(t, params.stale) },
          ),
        );
      }
      if (params.failing.length > 0) {
        parts.push(t("notifications.system.cronStale.failing", "Running but failing every time: {jobs}.", { jobs: wordsOf(t, params.failing) }));
      }
      return {
        title: t("notifications.system.cronStale.title", "Background jobs have stopped"),
        message: `${t("notifications.system.cronStale.intro", "Queued email and SMS, reminders and digests depend on scheduled jobs.")} ${parts.join(" ")}`,
      };
    },
  });
}
