/**
 * The values the serial number columns take (docs/CRM_PLAN.md §13.5 D, P34–P37,
 * S2), in one place: the schema's CHECK constraints are checked against these
 * types (lib/pg/schema/stock.ts), and the services and screens read the same
 * lists.
 *
 * Client-safe and import-free.
 */

/**
 * Where one serial-numbered item stands: on a branch's shelf, on its way to
 * another branch, sold, sent back to its supplier, or written off (returned
 * damaged, lost at a count).
 */
// BT port wave 4: `faulty`, a unit taken back on a warranty claim, held until it goes back to the supplier, is written off or restocked.
export const SERIAL_STATUSES = ["in_stock", "in_transit", "sold", "returned_to_supplier", "written_off", "faulty"] as const;
export type SerialStatus = (typeof SERIAL_STATUSES)[number];

/**
 * What one event did to a serial: the status it moved to, or a mark that left
 * its status alone (a replayed offline sale's conflict, `flagged`, and its
 * clearing; a mistyped number put right, `edited`).
 */
export const SERIAL_EVENT_KINDS = [...SERIAL_STATUSES, "flagged", "unflagged", "edited"] as const;
export type SerialEventKind = (typeof SERIAL_EVENT_KINDS)[number];

/**
 * The document an event belongs to (S2): with `ref_id` and `ref_line_id` it is
 * the one link between a serial and a line, so "which serials did this receipt
 * sell" and "where has this serial been" read the same rows.
 */
export const SERIAL_REF_TYPES = [
  "receipt",
  "sale",
  "sale_return",
  "void",
  "transfer_out",
  "transfer_in",
  "supplier_return",
  "adjustment",
  "count",
  "trade_in",
  "warranty_claim",
  "manual",
] as const;
export type SerialRefType = (typeof SERIAL_REF_TYPES)[number];
