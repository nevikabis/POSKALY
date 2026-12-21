import "server-only";

import { sql, type SQL } from "drizzle-orm";
import { stockBatches } from "@/lib/pg/schema";

/**
 * A batch inside its expiry alert: expired, or expiring within its product's
 * own alert days (`products.expiry_alert_days`), else within `defaultDays`
 * (Settings → Notifications "Batches expiring within"). A condition on
 * `stock_batches`, for the morning digest and the batch report's "Within
 * alert days"; a batch without an expiry is never inside it.
 */
export function withinExpiryAlert(today: string, defaultDays: number): SQL {
  return sql`(${stockBatches.expiry} is not null and ${stockBatches.expiry} <= (${today}::date + coalesce((select p.expiry_alert_days from products p where p.id = ${stockBatches.productId}), ${defaultDays}::integer)))`;
}
