import { hasPermission } from "@/lib/access/permissions";
import { addDays } from "@/lib/dates/business-time";
import type { QuotationListStatus, QuotationStatus } from "./quotation-types";

/**
 * A quotation's workflow as plain rules (docs/QUOTATION_PLAN.md §3 P6, P9,
 * P10, P16), shared by the services and the screens so both agree on what a
 * quotation may do next and who may do it (the shape of po-rules.ts):
 *
 * - **draft**: edited freely, sent, cancelled.
 * - **send**: the customer has it (printed, emailed or handed over).
 * - **accept** / **decline**: what the customer said, written down by staff.
 * - **edit** a sent or accepted one: it goes back to draft, keeps its number
 *   and its `revision` goes up by one (P9), so the paper the customer holds
 *   can be told from the new one. A draft's edit keeps its revision.
 * - **extend**: a new last day, nothing else (the prices stay).
 * - **convert**: one sale made from a sent or accepted one (P10, P11), with
 *   `quotations.convert` and `sales.create`. Past its last day it still
 *   converts, at today's prices (P1, quotation-convert.ts).
 * - **cancel**: at any point before it is converted.
 * - A converted quotation whose sale is voided is accepted again (P12):
 *   `REOPENED_STATUS`, not an action anyone takes.
 *
 * "Expired" is never stored (P6): a draft, sent or accepted quotation whose
 * last day is before today's business day reads as expired. It can still be
 * edited, extended, converted or cancelled, but not sent or accepted until it
 * is extended. Days are YYYY-MM-DD in the business's time zone.
 *
 * Client-safe.
 */

export const QUOTATION_ACTIONS = ["edit", "send", "accept", "decline", "extend", "convert", "cancel"] as const;
export type QuotationAction = (typeof QUOTATION_ACTIONS)[number];

/** What each action asks of the caller (P16). */
export const QUOTATION_ACTION_PERMISSIONS: Record<QuotationAction, readonly string[]> = {
  edit: ["quotations.create"],
  send: ["quotations.create"],
  accept: ["quotations.create"],
  decline: ["quotations.create"],
  extend: ["quotations.create"],
  convert: ["quotations.convert", "sales.create"],
  cancel: ["quotations.cancel"],
};

/** The statuses a quotation can still move from (and so expire in). */
export const OPEN_QUOTATION_STATUSES: readonly QuotationStatus[] = ["draft", "sent", "accepted"];

/** What a converted quotation goes back to when its sale is voided (P12). */
export const REOPENED_STATUS: QuotationStatus = "accepted";

/** The most days a quotation may run for, from the day it is issued or extended. */
export const MAX_QUOTATION_VALIDITY_DAYS = 365;

export interface QuotationRuleSubject {
  status: QuotationStatus;
  /** YYYY-MM-DD. */
  validUntil: string;
}

/** Thrown when a rule says no; the services answer it as a 409 with `message`. */
export class QuotationRuleError extends Error {
  constructor(
    message: string,
    readonly code: "QUOTATION_STATUS" | "QUOTATION_EXPIRED" | "QUOTATION_DATE" = "QUOTATION_STATUS",
  ) {
    super(message);
    this.name = "QuotationRuleError";
  }
}

export function isOpenQuotation(status: QuotationStatus): boolean {
  return OPEN_QUOTATION_STATUSES.includes(status);
}

/** Past its last day and still open: read as expired (P6). */
export function isQuotationExpired(quotation: QuotationRuleSubject, today: string): boolean {
  return isOpenQuotation(quotation.status) && quotation.validUntil < today;
}

/** The status a list shows: the stored one, or `expired`. */
export function quotationListStatus(quotation: QuotationRuleSubject, today: string): QuotationListStatus {
  return isQuotationExpired(quotation, today) ? "expired" : quotation.status;
}

/** What a quotation's status (and its last day) lets anyone do with it, before permissions. */
export function quotationActions(quotation: QuotationRuleSubject, today: string): Set<QuotationAction> {
  const expired = isQuotationExpired(quotation, today);
  const actions = new Set<QuotationAction>();
  switch (quotation.status) {
    case "draft":
      for (const action of ["edit", "send", "extend", "cancel"] as const) actions.add(action);
      break;
    case "sent":
      for (const action of ["edit", "accept", "decline", "extend", "convert", "cancel"] as const) actions.add(action);
      break;
    case "accepted":
      for (const action of ["edit", "decline", "extend", "convert", "cancel"] as const) actions.add(action);
      break;
    default:
      break;
  }
  if (expired) {
    actions.delete("send");
    actions.delete("accept");
  }
  return actions;
}

/** Whether this caller may take this action on this quotation now. */
export function canActOnQuotation(action: QuotationAction, quotation: QuotationRuleSubject, permissions: readonly string[], today: string): boolean {
  if (!quotationActions(quotation, today).has(action)) return false;
  return QUOTATION_ACTION_PERMISSIONS[action].every((key) => hasPermission(permissions, key));
}

/** Every action this caller may take, for the detail screen's buttons. */
export function allowedQuotationActions(quotation: QuotationRuleSubject, permissions: readonly string[], today: string): QuotationAction[] {
  return QUOTATION_ACTIONS.filter((action) => canActOnQuotation(action, quotation, permissions, today));
}

/** Refuses an action the status (or the last day) does not allow; permissions are the route's. */
export function assertQuotationAction(action: QuotationAction, quotation: QuotationRuleSubject, today: string): void {
  if (quotationActions(quotation, today).has(action)) return;
  if (isQuotationExpired(quotation, today) && (action === "send" || action === "accept")) {
    throw new QuotationRuleError("This quotation has expired: extend it first", "QUOTATION_EXPIRED");
  }
  throw new QuotationRuleError(`A ${quotation.status} quotation cannot be ${ACTION_PAST[action]}`);
}

const ACTION_PAST: Record<QuotationAction, string> = {
  edit: "edited",
  send: "sent",
  accept: "accepted",
  decline: "declined",
  extend: "extended",
  convert: "converted",
  cancel: "cancelled",
};

/** The status an action leaves a quotation in. */
export function statusAfter(action: QuotationAction, quotation: QuotationRuleSubject): QuotationStatus {
  switch (action) {
    case "edit":
      return "draft";
    case "send":
      return "sent";
    case "accept":
      return "accepted";
    case "decline":
      return "declined";
    case "convert":
      return "converted";
    case "cancel":
      return "cancelled";
    case "extend":
      return quotation.status;
  }
}

/** P9: editing a sent or accepted quotation raises its revision; a draft's edit keeps it. */
export function revisionAfterEdit(quotation: { status: QuotationStatus; revision: number }): number {
  const revision = Math.max(1, Math.trunc(Number(quotation.revision) || 1));
  return quotation.status === "draft" ? revision : revision + 1;
}

/** "QT-000012", or "QT-000012 · Rev 2" from the second revision on. */
export function quotationLabel(quotation: { number: string; revision: number }, revisionWord = "Rev"): string {
  return quotation.revision > 1 ? `${quotation.number} · ${revisionWord} ${quotation.revision}` : quotation.number;
}

/** The default last day: `days` after the day it is issued (Settings → Quotations). */
export function defaultValidUntil(issuedOn: string, days: number): string {
  return addDays(issuedOn, Math.max(0, Math.trunc(days)));
}

/**
 * A last day typed for a quotation (a new one, an edit, an extension):
 * a real day, not before it was issued, at most a year after `from` (the
 * issue day, or today for an extension). An extension must move it on.
 */
export function checkValidUntil(validUntil: string, bounds: { issuedOn: string; from: string; current?: string }): string {
  const day = String(validUntil ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`)) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) {
    throw new QuotationRuleError("Enter a valid date", "QUOTATION_DATE");
  }
  if (day < bounds.issuedOn) throw new QuotationRuleError("A quotation cannot end before the day it was issued", "QUOTATION_DATE");
  if (day > addDays(bounds.from, MAX_QUOTATION_VALIDITY_DAYS)) {
    throw new QuotationRuleError(`A quotation runs for at most ${MAX_QUOTATION_VALIDITY_DAYS} days`, "QUOTATION_DATE");
  }
  if (bounds.current !== undefined && day <= bounds.current) {
    throw new QuotationRuleError("Choose a day after the current last day", "QUOTATION_DATE");
  }
  return day;
}
