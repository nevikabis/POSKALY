import type { NotificationEventKey } from "@/lib/settings/sections/notifications";
import type { NotificationType } from "@/lib/notifications/notification-types";

/**
 * Who hears of each staff event: anyone active holding one of `permissions`
 * (the Owner holds every one), and for an event that belongs to a branch only
 * the people whose branches include it. The dispatch and the settings tab's
 * "who receives this" line both read this table, so the page never names a
 * person the dispatch would skip.
 *
 * Client-safe (types only from the model).
 */
export interface NotificationEventSpec {
  /** The drawer's icon and label (`notifications.types.<type>`). */
  type: NotificationType;
  permissions: readonly string[];
  /** When the event is raised (for the settings tab). */
  cadence: "instant" | "daily" | "hourly";
  /**
   * HRM (P31): the person the event is about hears, not a holder of a key
   * (`permissions` is empty); lib/hr/hr-notices.ts names them itself.
   * CRM 2 (P48) `assignee`: the person a follow-up task is given to hears,
   * not a holder of a key (`permissions` is empty); whoever sends it names them.
   */
  audience?: "employee" | "assignee";
}

export const NOTIFICATION_EVENTS: Readonly<Record<NotificationEventKey, NotificationEventSpec>> = {
  // A daily digest per branch: the items at or below their reorder point.
  lowStock: { type: "low_stock", permissions: ["inventory.view"], cadence: "daily" },
  // An item a sale or a movement took to zero (or below) at a branch, at once; off by default.
  outOfStock: { type: "out_of_stock", permissions: ["inventory.view"], cadence: "instant" },
  // A sent purchase order whose expected date has passed with goods still to come.
  purchaseOverdue: { type: "purchase_due", permissions: ["purchasing.receive", "purchasing.approve"], cadence: "daily" },
  // A supplier bill due within Settings → Notifications `billDueDays`, or past due.
  billDue: { type: "bill_due", permissions: ["purchasing.pay"], cadence: "daily" },
  // The customers whose credit sales are older than `customerDueAfterDays`.
  customerDue: { type: "customer_due", permissions: ["customers.manage_credit", "accounting.view"], cadence: "daily" },
  // A register session still open past `registerCloseTime`.
  registerLeftOpen: { type: "register_left_open", permissions: ["settings.registers"], cadence: "hourly" },
  // Units sold that a branch did not have (a till allowed to oversell, or an offline sale replayed).
  oversold: { type: "oversold", permissions: ["inventory.view"], cadence: "instant" },
  // A sale queued offline that the server refused: it waits on the till's review list.
  syncNeedsReview: { type: "sync_needs_review", permissions: ["sales.edit"], cadence: "instant" },
  // Store credit lots that expire within `storeCreditNoticeDays`.
  storeCreditExpiring: { type: "store_credit_expiring", permissions: ["customers.manage_credit"], cadence: "daily" },
  // The copies a repeating expense wrote for the days it fell due.
  recurringExpense: { type: "recurring_expense", permissions: ["accounting.expenses"], cadence: "instant" },
  // G11: a daily digest per branch: batches with stock that expire within 30 days, or have expired.
  batchExpiring: { type: "batch_expiring", permissions: ["inventory.view"], cadence: "daily" },
  // HRM (docs/HRM_PLAN.md §4.11), to the people of the employee's branch who hold the key.
  hrLeaveRequested: { type: "hr_leave_requested", permissions: ["hr.manage_leave"], cadence: "instant" },
  hrMissingClockOut: { type: "hr_missing_clock_out", permissions: ["hr.manage_attendance"], cadence: "hourly" },
  hrOfflinePunches: { type: "hr_offline_punches", permissions: ["hr.manage_attendance"], cadence: "daily" },
  hrDocumentExpiring: { type: "hr_document_expiring", permissions: ["hr.manage_employees"], cadence: "daily" },
  // HRM W2-C: to the employee themselves, when they have a login.
  hrRosterPublished: { type: "hr_roster_published", permissions: [], cadence: "instant", audience: "employee" },
  hrShiftChanged: { type: "hr_shift_changed", permissions: [], cadence: "instant", audience: "employee" },
  hrLeaveDecided: { type: "hr_leave_decided", permissions: [], cadence: "instant", audience: "employee" },
  // CRM 2 (docs/CRM_PLAN.md S4), off by default. A rating of 2 or less, to the managers of the branch
  // the sale was made at (P47): Marketing is theirs, not a cashier's.
  lowFeedback: { type: "low_feedback", permissions: ["marketing.view"], cadence: "instant" },
  // A follow-up task due today, on the digest's hour, to the one it is given to (P48).
  customerTaskDue: { type: "customer_task_due", permissions: [], cadence: "daily", audience: "assignee" },
  // An offline sale replayed with a serial already sold elsewhere (P36): whoever puts stock right.
  serialConflict: { type: "serial_conflict", permissions: ["inventory.adjust"], cadence: "instant" },
  // Gym & Club fixes (D20): a gym's morning digests per branch, to whoever runs its memberships and members.
  membershipsEnding: { type: "membership_ending", permissions: ["memberships.manage", "gym.members"], cadence: "daily" },
  membersAbsent: { type: "members_absent", permissions: ["gym.members", "gym.fitness"], cadence: "daily" },
};
