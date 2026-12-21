import "server-only";

import * as z from "zod";
import { BUSINESS_STATUSES, registerJobHandler, registerTenantFanOut } from "@/lib/port-shims/jobs";
import { fireDelivery, fireDueDeliveries } from "./deliveries";

/**
 * rst-t4 (posmic CG-35, D-469): the worker's side of orders for later, run by GET /api/cron/port-jobs (every five
 * minutes, config/cron.config.ts):
 *
 *   restaurant.delivery-fire         one order, at its time
 *   restaurant.delivery-fire-sweep   every run: any order whose time came and that did not go
 */
export const DELIVERY_FIRE = { name: "restaurant.delivery-fire", schema: z.object({ v: z.literal(1).default(1), draftId: z.string().regex(/^[0-9a-f]{24}$/) }) } as const;
export const DELIVERY_FIRE_SWEEP = { name: "restaurant.delivery-fire-sweep", schema: z.object({ v: z.literal(1).default(1), at: z.string(), timezone: z.string().optional() }) } as const;

registerJobHandler(DELIVERY_FIRE, DELIVERY_FIRE.schema, async ({ draftId }) => fireDelivery(draftId));
registerJobHandler(DELIVERY_FIRE_SWEEP, DELIVERY_FIRE_SWEEP.schema, async ({ at }) => fireDueDeliveries({ now: new Date(at) }));
registerTenantFanOut({ key: "restaurant-delivery-fire", job: DELIVERY_FIRE_SWEEP, cron: "*/5 * * * *", slotSeconds: 300, statuses: BUSINESS_STATUSES });
