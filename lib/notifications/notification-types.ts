/**
 * What the app tells its people about, in the bell at the top of every page.
 * Append-only: a session adding an event adds its type here and a label for
 * it under `notifications.types.<type>` in the 18 locale files (the drawer
 * falls back to "System" for a type it does not know).
 *
 * Client-safe (no mongoose): the notifications page filters by these.
 * `models/notification.model.ts` re-exports them.
 */
export const NOTIFICATION_TYPES = [
  "low_stock",
  "purchase_due",
  "bill_due",
  "customer_due",
  "register_left_open",
  "oversold",
  "sync_needs_review",
  "cron_stale",
  "system",
  // N1: store credit about to expire; the copies a repeating expense wrote.
  "store_credit_expiring",
  "recurring_expense",
  // An item at a branch ran out (Settings → Notifications "Out of stock"; off by default).
  "out_of_stock",
  // G11: batches with stock that expire soon, or have expired.
  "batch_expiring",
  // HRM (docs/HRM_PLAN.md §4.11, P31): the roster, leave, the time clock, documents, payslips and shift swaps.
  "hr_roster_published",
  "hr_shift_changed",
  "hr_leave_requested",
  "hr_leave_decided",
  "hr_missing_clock_out",
  "hr_offline_punches",
  "hr_document_expiring",
  "hr_payslip_ready",
  "hr_swap_requested",
  "hr_swap_decided",
  // HRM2 (docs/HRM2_PLAN.md §4.20): approvals, a pay run sent back, probation, training, open shifts,
  // availability, appraisals and letters.
  "hr_approval_needed",
  "hr_approval_decided",
  "hr_approval_reminder",
  "hr_approval_escalated",
  "hr_pay_run_returned",
  "hr_probation_ending",
  "hr_training_expiring",
  "hr_open_shift_posted",
  "hr_open_shift_assigned",
  "hr_availability_decided",
  "hr_appraisal_due",
  "hr_appraisal_shared",
  "hr_letter_issued",
  // CRM P14: a customer's "payment received" (their email and text only, never the bell).
  "payment_received",
  // CRM 2 (docs/CRM_PLAN.md S4): a customer's points about to run out and the ask for their feedback
  // (their email and text only); a low rating, a follow-up task due today and a serial an offline
  // sale sold twice, for the staff.
  "points_expiring",
  "feedback_request",
  "low_feedback",
  "customer_task_due",
  "serial_conflict",
  // Gym & Club fixes (D20): a gym's memberships ending this week and its members not coming.
  "membership_ending",
  "members_absent",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export function isNotificationType(value: unknown): value is NotificationType {
  return (NOTIFICATION_TYPES as readonly string[]).includes(value as string);
}
