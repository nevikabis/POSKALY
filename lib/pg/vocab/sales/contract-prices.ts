/**
 * CG-43 (D-496): customer contract prices, the column vocabulary (packages/db/src/schema/contract-prices.ts), here so
 * the schema types its columns without importing core; core's `customers/contracts/*` reads the same lists.
 *
 * - A contract is written as a `draft`, made `active` (its lines price the sales of the customers it is assigned to),
 *   `expired` by hand when the agreement ends (kept, no longer used), and `archived` to leave the lists (never deleted).
 * - A line prices one product, one variant or one pack of the item: at a `price` (per pack for a pack's line) or at a
 *   `percent_off` the item's list price at the branch, from an optional minimum quantity, between two business days.
 */
export const CONTRACT_STATUSES = ["draft", "active", "expired", "archived"] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

/** The most lines one contract holds: the till carries a customer's active lines with them (D-496). */
export const MAX_CONTRACT_LINES = 500;

/** The most lines a customer's active contracts hold together (the till's customer row carries them, D-496). */
export const MAX_CUSTOMER_CONTRACT_LINES = 1000;

export const CONTRACT_NAME_MAX = 120;
export const CONTRACT_NOTES_MAX = 1000;
