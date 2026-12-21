import { DASHBOARD_PERIODS } from "@/lib/dates/dashboard-period";
import { parseDayRange } from "@/lib/dates/date-filter";

/**
 * The email and SMS delivery logs (Settings → Email, Settings → SMS) show an
 * outbox in four tabs: every row, what went out, what did not, and what is
 * still on its way. Both logs filter and count by these groups.
 *
 * Client-safe: no model or database import.
 */
export const DELIVERY_LOG_GROUPS = ["sent", "failed", "waiting"] as const;
export type DeliveryLogGroup = (typeof DELIVERY_LOG_GROUPS)[number];

/** Each status's tab; null for one shown under All only. */
const GROUP_OF_STATUS: Readonly<Record<string, DeliveryLogGroup | null>> = {
  sent: "sent",
  // A text the carrier confirmed.
  delivered: "sent",
  failed: "failed",
  // A text Twilio accepted and the carrier then could not deliver.
  undelivered: "failed",
  queued: "waiting",
  sending: "waiting",
  retrying: "waiting",
  // An email someone called off (Settings → Email, the stuck emails). Not
  // "failed": the Failed tab is what can be resent, and its "Resend all" count
  // must not promise these — their content was dropped when they were cancelled.
  cancelled: null,
};

export function isDeliveryLogGroup(value: unknown): value is DeliveryLogGroup {
  return (
    typeof value === "string" &&
    (DELIVERY_LOG_GROUPS as readonly string[]).includes(value)
  );
}

/** The statuses of an outbox that make up one group. */
export function statusesInGroup<Status extends string>(
  group: DeliveryLogGroup,
  statuses: readonly Status[],
): Status[] {
  return statuses.filter((status) => GROUP_OF_STATUS[status] === group);
}

/**
 * The log's date range: the lists' Date filter value — "all" (the whole log),
 * a named period (`today`, `week`, …) or two picked days
 * (`2026-10-01_2026-10-03`). Anything else reads as the whole log.
 */
export function deliveryLogRange(value: unknown): string {
  if (typeof value !== "string") return "all";
  return (DASHBOARD_PERIODS as readonly string[]).includes(value) || parseDayRange(value) ? value : "all";
}

/** What a log's rows are narrowed by, before a tab narrows them further. */
export interface DeliveryLogFilter {
  /** Created from `from` up to, not including, `to`; null for the whole log. */
  window: { from: Date; to: Date } | null;
  /** Literal text, matched case-insensitively anywhere in one of `searchFields`; null for none. */
  search: string | null;
  searchFields: readonly string[];
}

/**
 * The rows a log shows before a tab narrows them: created inside `window`
 * (the date range's business days as instants, the end excluded), and
 * matching the search in one of `searchFields`. The tab counts are taken over
 * exactly these rows, so the numbers agree with the table under them.
 * lib/notifications/delivery-logs.ts turns it into the query.
 */
export function deliveryLogFilter(params: {
  window?: { from: Date; to: Date } | null;
  search?: string | null;
  searchFields: readonly string[];
}): DeliveryLogFilter {
  const search = params.search?.trim().slice(0, 200);
  return {
    window: params.window ?? null,
    search: search || null,
    searchFields: params.searchFields,
  };
}

export type DeliveryLogCounts = {
  total: number;
  sent: number;
  failed: number;
  waiting: number;
};

/** Rows counted by status (an aggregate's `$group`), as the log's tab counts. */
export function countDeliveryLogGroups(
  rows: ReadonlyArray<{ _id: unknown; count: number }>,
): DeliveryLogCounts {
  const counts: DeliveryLogCounts = { total: 0, sent: 0, failed: 0, waiting: 0 };
  for (const row of rows) {
    const status = String(row._id);
    if (!Object.hasOwn(GROUP_OF_STATUS, status)) continue;
    counts.total += row.count;
    const group = GROUP_OF_STATUS[status];
    if (group) counts[group] += row.count;
  }
  return counts;
}

/**
 * Whether a row can be sent again from the log. A sent email keeps no content
 * (its body and attachments are dropped on send) and a cancelled one lost them
 * when it was cancelled, so only a failed message — or one still waiting for
 * its next try — can be resent. `hasContent` is the email's: whether its body
 * is still stored.
 */
export function canResendDelivery(
  kind: "email" | "sms",
  status: string,
  hasContent = true,
): boolean {
  if (kind === "email") return (status === "failed" || status === "retrying") && hasContent;
  return status === "failed" || status === "undelivered" || status === "retrying";
}
