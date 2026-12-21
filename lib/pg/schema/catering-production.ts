import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, cost, idPk, idRef, money, qty, rate, timestamps , table } from "../columns";
import { locations, products, productVariants } from "./catalog";
import { ctrEventSessions, ctrEvents } from "./catering";

/**
 * BT Catering C3 (D-807; docs/business-types/19-catering.md §২ rows 9–11, §৪, §৫ "কাঁচামাল"): a session's cooking.
 *
 * - `ctr_production_runs`: one session's issue of ingredients from one stock location (a branch). At most one run that is
 *   not void per session. `planned`: made from the plan (menu lines × guests × portion + the buffer), the lines' planned
 *   quantities may still change; `issued`: the ingredients left stock once, as one applied stock adjustment (`internal_use`,
 *   its source this run), under the run's own idempotency key (`issue_key`), so a retry takes nothing twice; `closed`: what
 *   came back unused went back in as one gain adjustment against the run (or nothing came back), and the run's net material
 *   cost was written to the event's project once (project_costs `source_kind = 'catering_production'`); `void`: a run not
 *   issued whose session was cancelled or moved (release.ts), or cancelled by hand. An issued run is never voided: its
 *   stock left. Rows are never deleted.
 * - `ctr_production_lines`: an ingredient of a run, in its stock unit: planned, issued and returned quantities, the unit
 *   cost the stock writer took it at, the two adjustments (issue, return) it rode on.
 *
 * Catering port: one shop, no tenant columns, RLS or policies.
 */

export const CATERING_PRODUCTION_RUN_STATUSES = ["planned", "issued", "closed", "void"] as const;
export type CateringProductionRunStatus = (typeof CATERING_PRODUCTION_RUN_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const ctrProductionRuns = table(
  "ctr_production_runs",
  {
    _id: idPk(),
    eventId: idRef().notNull(),
    sessionId: idRef().notNull(),
    /** The stock location (branch) the ingredients leave and come back to. */
    locationId: idRef().notNull(),
    status: text().$type<CateringProductionRunStatus>().notNull().default("planned"),
    /** The run's idempotency key: the caller's key on creating it (one run per key). */
    requestKey: varchar({ length: 200 }),
    /** The issue's idempotency key: a second issue with it answers the first. */
    issueKey: varchar({ length: 200 }),
    /** The buffer the plan was made with, in percent. */
    bufferPercent: rate().notNull().default(0),
    /** The guests the plan was made for. */
    guests: integer().notNull().default(0),
    /** What the issued ingredients cost when they left (known costs only). */
    issuedCost: money().notNull().default(0),
    /** What the unused ingredients were worth when they came back. */
    returnedCost: money().notNull().default(0),
    issueAdjustmentId: idRef(),
    returnAdjustmentId: idRef(),
    note: varchar({ length: 500 }),
    issuedAt: at(),
    issuedBy: idRef(),
    closedAt: at(),
    closedBy: idRef(),
    voidedAt: at(),
    voidReason: varchar({ length: 300 }),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("ctr_production_runs_status_check", oneOf(t.status, CATERING_PRODUCTION_RUN_STATUSES)),
    check("ctr_production_runs_buffer_check", sql`${t.bufferPercent} >= 0 and ${t.bufferPercent} <= 500`),
    check("ctr_production_runs_guests_check", sql`${t.guests} >= 0`),
    check("ctr_production_runs_issued_check", sql`${t.status} in ('planned', 'void') or ${t.issuedAt} is not null`),
    uniqueIndex("ctr_production_runs_session_key").on(t.sessionId).where(sql`${t.status} <> 'void'`),
    uniqueIndex("ctr_production_runs_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    uniqueIndex("ctr_production_runs_issue_key_key").on(t.issueKey).where(sql`${t.issueKey} is not null`),
    index("ctr_production_runs_event_idx").on(t.eventId),
    index("ctr_production_runs_location_idx").on(t.locationId, t.status),
    foreignKey({ name: "ctr_production_runs_event_id_fkey", columns: [t.eventId], foreignColumns: [ctrEvents._id] }),
    foreignKey({ name: "ctr_production_runs_session_id_fkey", columns: [t.sessionId], foreignColumns: [ctrEventSessions._id] }),
    foreignKey({ name: "ctr_production_runs_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

export const ctrProductionLines = table(
  "ctr_production_lines",
  {
    _id: idPk(),
    runId: idRef().notNull(),
    position: integer().notNull().default(0),
    productId: idRef().notNull(),
    variantId: idRef(),
    /** The ingredient's name and stock unit when planned (for the sheet). */
    name: varchar({ length: 200 }).notNull(),
    unitSymbol: varchar({ length: 20 }).notNull().default(""),
    plannedQty: qty().notNull().default(0),
    issuedQty: qty().notNull().default(0),
    returnedQty: qty().notNull().default(0),
    /** The unit cost the stock writer took it at (null: not known). */
    unitCost: cost(),
    issueAdjustmentId: idRef(),
    returnAdjustmentId: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("ctr_production_lines_qty_check", sql`${t.plannedQty} >= 0 and ${t.issuedQty} >= 0 and ${t.returnedQty} >= 0 and ${t.returnedQty} <= ${t.issuedQty}`),
    uniqueIndex("ctr_production_lines_item_key").on(t.runId, t.productId, sql`coalesce(${t.variantId}, '')`),
    index("ctr_production_lines_product_idx").on(t.productId),
    foreignKey({ name: "ctr_production_lines_run_id_fkey", columns: [t.runId], foreignColumns: [ctrProductionRuns._id] }),
    foreignKey({ name: "ctr_production_lines_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "ctr_production_lines_variant_id_fkey", columns: [t.variantId], foreignColumns: [productVariants._id] }),
  ],
);
