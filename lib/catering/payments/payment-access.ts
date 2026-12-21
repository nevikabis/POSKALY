import { eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { isValidId } from "@/lib/ids";
import { ctrEvents } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { canAccessLocation } from "@/lib/access/scope";
import { hasPermission } from "@/lib/access/permissions";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { ADVANCE_REFUND_PERMISSIONS, type ReceiptActor } from "@/lib/receivables/customer-receipts";
import { businessDay } from "@/lib/dates/business-time";
import { tenantHasFeature, tenantHasModule } from "@/lib/port-shims/entitlements";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { CateringActor } from "../catering-actor";

/**
 * Catering C2 (D-806): what every money step of an event shares: who may do it, the event read in the person's scope, the
 * receipts' actor, money rounded to the shop's currency, the shop's business day.
 *
 * Keys (C1's permissions, §9.3): `catering.view` reads the money tab; `catering.payments` takes a payment, makes or sends a
 * link, waives an instalment, changes the plan and pays a refund back; `catering.cancel` changes what a cancellation keeps;
 * `catering.confirm_override` confirms without the advance; `catering.close` makes the final bill. An owner holds every key.
 *
 * The receipts are the receivables' own (`recordCustomerReceipt`, `refundCustomerAdvance`): they ask `sales.receipt` (and
 * `accounting.transfers` for a refund). The catering key governs the event's money, so the person who holds it acts with
 * those keys for this event's receipts only (decision C2-1, as a job's hand over sells its labour under the job's rights).
 */

export const CATERING_MONEY_KEYS = {
  view: "catering.view",
  payments: "catering.payments",
  cancel: "catering.cancel",
  confirmOverride: "catering.confirm_override",
  close: "catering.close",
} as const;

export const CATERING_MODULE = "catering";

/** The statuses an event takes money in (posmic kept it with the pay links, which Posify does not port). */
const LIVE_STATUSES = ["quoted", "confirmed", "in_production", "served"] as const;
export function isLiveEventStatus(status: string): boolean {
  return (LIVE_STATUSES as readonly string[]).includes(status);
}
export const CATERING_EVENTS_FEATURE = "catering.events";

export function holdsKey(actor: Pick<CateringActor, "operator">, key: string): boolean {
  return actor.operator.isOwner || hasPermission(actor.operator.permissions, key);
}

export function requireKey(actor: Pick<CateringActor, "operator">, key: string, message: string): void {
  if (!holdsKey(actor, key)) throw new AuthorizationError(message);
}

/** The module and its feature, both: a shop without a plan answers the feature true before the module is asked (§৩ C-এর 2). */
export async function cateringMoneyOn(tenantId?: number | null): Promise<boolean> {
  return (await tenantHasModule(CATERING_MODULE, tenantId)) && (await tenantHasFeature(CATERING_EVENTS_FEATURE, tenantId));
}

export type CateringEventRecord = typeof ctrEvents.$inferSelect;

/** The event, in the person's branches (another branch's is 404, as another business's). */
export async function eventInScope(eventId: string, actor: Pick<CateringActor, "scope">, executor: Executor = db): Promise<CateringEventRecord> {
  if (!isValidId(eventId)) throw new NotFoundError("Event");
  const [row] = await executor.select().from(ctrEvents).where(eq(ctrEvents._id, eventId)).limit(1);
  if (!row || !canAccessLocation({ locationIds: actor.scope.locationIds, registerIds: null }, row.locationId)) throw new NotFoundError("Event");
  return row;
}

/** The receivables' actor for this event's receipts (see the file's comment). */
export function receiptActorOf(actor: CateringActor, options: { refund?: boolean; drawer?: boolean } = {}): ReceiptActor {
  const base = options.refund ? [...ADVANCE_REFUND_PERMISSIONS, "sales.receipt_any_branch"] : ["sales.receipt", "sales.receipt_any_branch"];
  // Posmic D-817 (C6): money into a drawer goes through the receipt's till path, which asks `pos.access`; the catering key governs it.
  const extra = options.drawer ? [...base, "pos.access"] : base;
  return {
    userId: actor.operator.id,
    name: actor.operator.name,
    scope: { locationIds: actor.scope.locationIds, registerIds: null },
    permissions: [...new Set([...actor.operator.permissions, ...extra])],
    audit: actor.audit,
  };
}

export interface ShopClock {
  currency: string;
  timezone: string;
  today: string;
  q: (value: number) => number;
}

export async function shopClock(now: Date = new Date()): Promise<ShopClock> {
  const ctx = await accountingContext();
  return { currency: ctx.currency, timezone: ctx.timezone, today: businessDay(now, ctx.timezone), q: (value: number) => quantizeToCurrency(value, ctx.currency) };
}

/** Whole days from `from` to `to` (YYYY-MM-DD), negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, Number(from.slice(8, 10)));
  const b = Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)));
  return Math.round((b - a) / 86_400_000);
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function textOrNull(value: unknown, max: number): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text.slice(0, max) : null;
}

export function positiveMoney(value: unknown, field: string): number {
  const amount = typeof value === "string" ? Number(value) : value;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) throw new ValidationError({ [field]: ["An amount above 0"] });
  return amount;
}

const REQUEST_KEY = /^[A-Za-z0-9_:-]{8,64}$/;

export function requestKeyOf(value: unknown): string {
  const key = typeof value === "string" ? value.trim() : "";
  if (!REQUEST_KEY.test(key)) throw new ValidationError({ clientRequestId: ["Send the request's key"] });
  return key;
}
