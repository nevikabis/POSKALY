import "server-only";

import { accountingContext } from "@/lib/accounting/accounting-context";
import { reconcileBalanceCaches } from "@/lib/accounting/balance-caches";
import { postDueDepreciation } from "@/lib/accounting/fixed-assets";
import { reconcileAccounting, reconcileKinds } from "@/lib/accounting/reconcile";
import { closedPeriodChecks, controlRows } from "@/lib/accounting/reliability";
import { runSerialCheck } from "@/lib/inventory/stock-ledger-reconcile";
import { dispatchNotification, staffRecipients } from "@/lib/notifications/dispatch";

/**
 * `pnpm accounting:reconcile` in its default mode, from the scheduler
 * (cron `accounting-reconcile`). Inside a request's time: it stops on a
 * budget, and the next night starts again from each kind's oldest document
 * (every posting is keyed by its document, so nothing posts twice). So the
 * kinds a long sales history would starve go first (`nightlyReconcileKinds`).
 *
 * What a person must look at — a document that failed to post, a journal
 * that differs from the rules, an unbalanced trial balance, and what no
 * reconcile repairs: a closed month that no longer reads what its close
 * recorded, an account off the records it stands for — goes to the people
 * who keep the books, once a day, pointing at the books check.
 */
const BUDGET_MS = 45_000;

/**
 * Gift card audit R12 (G16): the gift-card kinds first. A card voided by
 * hand, issued from the back office or emptied by breakage, and an import
 * batch, post their journal only after the commit (`after()`); when the
 * process dies before that runs, this run is the only net. Scanned after the
 * sales, a history of more sales than the budget reads in a night meant they
 * were never reached. They are few rows, so first they cost the budget little.
 */
export const RECONCILE_FIRST_KINDS = ["gift_card", "gift_card_import"] as const;

export function nightlyReconcileKinds(all: readonly string[]): string[] {
  const first = RECONCILE_FIRST_KINDS.filter((kind) => all.includes(kind));
  return [...first, ...all.filter((kind) => !(first as readonly string[]).includes(kind))];
}

export async function runScheduledReconcile(now = new Date()) {
  // The month that just ended is written off first: it never waits on the reconcile's budget.
  const depreciation = await postDueDepreciation();
  const report = await reconcileAccounting({ budgetMs: BUDGET_MS, kinds: nightlyReconcileKinds(reconcileKinds()) });
  const caches = await reconcileBalanceCaches({ dryRun: false });
  const { currency } = await accountingContext();
  const [closedMonths, controls] = await Promise.all([closedPeriodChecks(currency), controlRows(currency)]);
  // CRM 2 P37: units with serial numbers against the stock levels; its own notice, to the people who adjust stock.
  const serials = await runSerialCheck(now).catch(() => ({ itemsOff: 0 }));
  const kinds = Object.values(report.kinds);
  const summary = {
    posted: kinds.reduce((sum, kind) => sum + kind.posted, 0),
    failed: kinds.reduce((sum, kind) => sum + kind.failed.length, 0) + (report.recoveries?.failed.length ?? 0) + depreciation.failed,
    different: kinds.reduce((sum, kind) => sum + kind.mismatched.length + kind.unwanted.length, 0),
    cachesFixed: caches.customers.fixed + caches.suppliers.fixed + caches.loyalty.fixed + caches.lifetime.fixed + caches.customerStats.fixed,
    balanced: report.trialBalance.balanced,
    closedMonthsOff: closedMonths.filter((month) => !month.matches).length,
    controlsOff: controls.filter((control) => !control.matches).length,
    stoppedEarly: report.stoppedEarly,
    serialItemsOff: serials.itemsOff,
  };

  if (summary.failed > 0 || summary.different > 0 || !summary.balanced || summary.closedMonthsOff > 0 || summary.controlsOff > 0) {
    const day = now.toISOString().slice(0, 10);
    await dispatchNotification({
      type: "system",
      recipients: await staffRecipients({ permission: "accounting.journal" }).catch(() => []),
      link: "/accounting/reliability",
      data: summary,
      dedupeKey: `books_check:${day}`,
      render: (t) => ({
        title: t("notifications.system.booksCheck.title", "The books need a look"),
        message: t(
          "notifications.system.booksCheck.message",
          "Last night's check found {failed} documents that could not post and {different} journals that differ from their documents{unbalanced}. Open the books check.",
          {
            failed: summary.failed,
            different: summary.different,
            // The rest of the list rides in the message's last argument, each part only when it applies.
            unbalanced: [
              summary.closedMonthsOff > 0
                ? t("notifications.system.booksCheck.closedMonths", ", {count} closed months that no longer read what their close recorded", { count: summary.closedMonthsOff })
                : "",
              summary.controlsOff > 0
                ? t("notifications.system.booksCheck.controls", ", {count} control accounts that differ from their records", { count: summary.controlsOff })
                : "",
              summary.balanced ? "" : t("notifications.system.booksCheck.unbalanced", ", and the trial balance does not balance"),
            ].join(""),
          },
        ),
      }),
    });
  }
  return summary;
}
