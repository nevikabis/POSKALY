import "server-only";

import { ApiError, RateLimitError } from "@/lib/api/errors";
import type { AuditContext } from "@/lib/audit";
import { checkRateLimit } from "@/lib/rate-limit";
import { featureRefusal } from "./port-deps";
import { QR_RATE_LIMITS } from "./qr-values";
import { restaurantOn } from "./restaurant-switch";
import { tableOfQrToken, type QrTable } from "./table-qr";

/**
 * CG-34 (D-468): what every guest's write from a table's code shares: the table the code opens (one refusal for every
 * code that opens nothing), the restaurant on (posify: the shop's type and Settings → Restaurant's switch), and the
 * abuse allowances of the table and the guest's address.
 */

/** The guest's facts a public write keeps: the address (rate limits), the audit context (the system's). */
export interface GuestContext {
  ip: string | null;
  audit?: AuditContext;
  now?: Date;
}

/** Every code that opens nothing (unknown, replaced, a table switched off): one answer for all. */
export function invalidTableCode(): ApiError {
  return new ApiError("This table's code does not open a menu. Ask a member of staff.", 404, "TABLE_QR_INVALID");
}

/** The table a guest's code opens, with the restaurant on; else refused. */
export async function requireQrTable(token: unknown): Promise<QrTable> {
  const table = await tableOfQrToken(token);
  if (!table) throw invalidTableCode();
  if (!(await restaurantOn())) throw featureRefusal("restaurant.qr_ordering");
  return table;
}

/** Counts a guest's order or call against the table's and the address's allowances; 429 when either is spent. */
export async function spendGuestAllowance(kind: "orders" | "calls", table: Pick<QrTable, "id">, ip: string | null): Promise<void> {
  const windowMs = QR_RATE_LIMITS.windowMs;
  const perTable = kind === "orders" ? QR_RATE_LIMITS.ordersPerTable : QR_RATE_LIMITS.callsPerTable;
  const perAddress = kind === "orders" ? QR_RATE_LIMITS.ordersPerAddress : QR_RATE_LIMITS.callsPerAddress;
  const byTable = await checkRateLimit(`qr:${kind}:table:${table.id}`, { windowMs, max: perTable });
  if (!byTable.allowed) throw new RateLimitError("Too many requests from this table: please wait a little", byTable.resetIn);
  if (ip && ip !== "unknown") {
    const byAddress = await checkRateLimit(`qr:${kind}:ip:${ip}`, { windowMs, max: perAddress });
    if (!byAddress.allowed) throw new RateLimitError("Too many requests: please wait a little", byAddress.resetIn);
  }
}
