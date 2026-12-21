import * as z from "zod";
import { ValidationError } from "@/lib/api/errors";
import { REFIRE_REASONS, TICKET_PRIORITIES, TICKET_STATUSES } from "./restaurant-values";

/**
 * The kitchen routes' inputs (app/api/restaurant/kitchen/**), from Posmic's contracts
 * (packages/contracts/src/routes/restaurant.ts: `restaurantKitchenTickets*`, `restaurantSoldOut*`,
 * `restaurantKitchenScreens*`) for one business. The services check every value again; these hold the shape at the
 * boundary.
 *
 * W3-T2: lib/restaurant/contracts.ts (W3-T3) is the restaurant's one contract source; the kitchen's schemas live
 * here until the two cards merge, and move there then.
 */

const id = z.string().trim().toLowerCase().regex(/^[0-9a-f]{24}$/, "Not a valid id");
const requestKey = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "The request key is malformed");

/** An ISO 8601 timestamp with its offset, as PostgreSQL writes one (`2026-11-28 08:30:00.123456+00`) or JSON does (`…T08:30:00.123Z`). */
const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-](\d{2})(?::?(\d{2}))?)$/;

/** The text is a real moment (no month 13, no 30 February), so the database's cast of it cannot fail. */
function isTimestamp(text: string): boolean {
  const parts = TIMESTAMP.exec(text);
  if (!parts) return false;
  const [year, month, day, hour, minute, second] = parts.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const [offsetHour, offsetMinute] = [Number(parts[7] ?? 0), Number(parts[8] ?? 0)];
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day && hour < 24 && minute < 60 && second < 60 && offsetHour <= 15 && offsetMinute < 60;
}

/** A page's keyset cursor: the last row's time (PostgreSQL's text, kept to the microsecond) and id, base64url JSON. */
const PageKey = z.object({ t: z.string().max(64).refine(isTimestamp, "Not a timestamp"), id });

export function encodePageKey(key: { t: string; id: string } | null): string | null {
  return key ? Buffer.from(JSON.stringify(key)).toString("base64url") : null;
}

export function decodePageKey(cursor: string | undefined): { t: string; id: string } | null {
  if (!cursor) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new ValidationError({ cursor: ["The cursor is malformed"] });
  }
  const result = PageKey.safeParse(parsed);
  if (!result.success) throw new ValidationError({ cursor: ["The cursor is malformed"] });
  return result.data;
}

const limit = z.coerce.number().int().min(1).max(200).optional();

export const KitchenTicketsQuery = z.object({
  locationId: id,
  stationId: id.optional(),
  tabId: id.optional(),
  saleId: id.optional(),
  status: z.enum(["active", "all", ...TICKET_STATUSES] as const).optional(),
  limit,
  cursor: z.string().max(400).optional(),
});

export const KitchenRecallQuery = z.object({ locationId: id, stationId: id.optional(), limit, cursor: z.string().max(400).optional() });

export const KitchenBranchQuery = z.object({ locationId: id, stationId: id.optional() });

export const KitchenMoveBody = z.object({ status: z.enum(TICKET_STATUSES) }).strict();

export const KitchenItemMoveBody = z.object({ status: z.enum(["ready", "new"]) }).strict();

export const KitchenPriorityBody = z.object({ priority: z.enum(TICKET_PRIORITIES) }).strict();

export const KitchenRefireBody = z
  .object({
    itemIds: z.array(id).max(200).optional(),
    reason: z.enum(REFIRE_REASONS),
    note: z.string().max(200).optional(),
    priority: z.enum(TICKET_PRIORITIES).optional(),
    clientRequestId: requestKey.optional(),
  })
  .strict();

export const PrintClaimBody = z
  .object({ registerId: id, ticketIds: z.array(id).min(1).max(50).optional(), saleId: id.optional() })
  .strict()
  .refine((body) => (body.ticketIds === undefined) !== (body.saleId === undefined), { message: "Name the tickets, or the sale", path: ["ticketIds"] });

export const PrintResultBody = z
  .object({ registerId: id, printed: z.array(id).max(50).optional(), failed: z.array(id).max(50).optional() })
  .strict();

export const SoldOutMarkBody = z.object({ productId: id, variantId: id.nullish() }).strict();

export const SoldOutMarkAtBody = z.object({ locationId: id, productId: id, variantId: id.nullish() }).strict();

export const SoldOutListQuery = z.object({ locationId: id, limit, cursor: z.string().max(400).optional() });

export const KitchenScreensQuery = z.object({ locationId: id });

export const KitchenScreenCreateBody = z.object({ locationId: id, name: z.string().trim().min(1).max(60) }).strict();

export const KitchenScreenPairBody = z.object({ code: z.string().trim().min(1).max(32) }).strict();

export const KitchenSetupQuery = z.object({ locationId: id });

export const SoldOutSearchQuery = z.object({ locationId: id, search: z.string().trim().max(100).optional(), limit: z.coerce.number().int().min(1).max(50).optional() });
